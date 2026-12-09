import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { courseBundle as bundle } from '../content/catalog.ts'
import { createInitialState, transition } from '../learning/engine.ts'
import { commitCloudLocal, loadCloudVault } from './cloud.ts'
import { loadState, saveState, DATABASE_NAME, STORE_NAME } from './index.ts'
import { fingerprint } from '../cloud/model.ts'
import { CommandWriter } from '../controller/writer.ts'

const now='2026-12-09T12:00:00.000Z'
test('cloud install atomically preserves old phone snapshot and rebase, rejects stale revision and cross-account ownership', async t => {
  const previous = globalThis.indexedDB
  globalThis.indexedDB = new IDBFactory()
  t.after(() => { globalThis.indexedDB = previous })
  const base=createInitialState(bundle,'Europe/Berlin')
  let local=transition(base,{type:'select-lesson',lessonId:'lesson-06'},bundle,now)
  await saveState(local,0)
  const fromOther=transition(createInitialState(bundle,'Europe/Berlin'),{type:'start-session',sessionId:'old-phone',seed:2},bundle,now)
  const meta={ownerId:'user-a',version:1,baseline:fingerprint(fromOther),syncedAt:now}
  local=await commitCloudLocal(local,meta,bundle,fromOther)
  assert.equal(local.revision,2)
  assert.equal(local.session!.state,'paused')
  const vault=await loadCloudVault()
  assert.equal(vault.meta!.ownerId,'user-a')
  assert.equal(vault.backups.length,1)
  assert.equal(vault.backups[0].state.activeLessonId,'lesson-06')
  const before=await loadState(bundle)
  await assert.rejects(commitCloudLocal({...local,revision:1},meta,bundle,fromOther),/تب دیگری/)
  await assert.rejects(commitCloudLocal(local,{...meta,ownerId:'user-b'},bundle,fromOther),/حساب دیگری/)
  await assert.rejects(commitCloudLocal(local,meta,bundle,{...fromOther,schemaVersion:9} as never))
  assert.deepEqual(await loadState(bundle),before)
  assert.deepEqual(await loadCloudVault(),vault)
})
test('aborted IndexedDB install commits neither ownership nor snapshot nor backup', async t => {
  const previous=globalThis.indexedDB; globalThis.indexedDB=new IDBFactory()
  t.after(() => { globalThis.indexedDB=previous })
  const initial=createInitialState(bundle,'Europe/Berlin')
  const invalid=transition(initial,{type:'start-session',sessionId:'s',seed:2},bundle,now)
  // Reproduce a quota failure through the native transaction abort API, after the write was queued.
  const original=globalThis.indexedDB.open.bind(globalThis.indexedDB)
  const proxy=new Proxy(globalThis.indexedDB,{get(target,key) {
    if(key!=='open') { const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value }
    return (...args: Parameters<IDBFactory['open']>) => {
      const request=original(...args)
      request.addEventListener('success',() => {
        const transaction=request.result.transaction.bind(request.result)
        request.result.transaction=(...parameters: Parameters<IDBDatabase['transaction']>) => {
          const tx=transaction(...parameters)
          const objectStore=tx.objectStore.bind(tx)
          tx.objectStore=(name: string) => {
            const store=objectStore(name), put=store.put.bind(store)
            store.put=(...parameters: Parameters<IDBObjectStore['put']>) => {
              const result=put(...parameters); tx.abort(); return result
            }
            return store
          }
          return tx
        }
      })
      return request
    }
  }})
  globalThis.indexedDB=proxy
  await assert.rejects(commitCloudLocal(initial,{ownerId:'user-a',version:1,baseline:fingerprint(invalid),syncedAt:now},bundle,invalid))
  // Read raw keys without using the injecting wrapper.
  const db=await new Promise<IDBDatabase>((resolve,reject) => {const r=original(DATABASE_NAME,1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
  const tx=db.transaction(STORE_NAME,'readonly')
  const values=await Promise.all(['current','cloud-v1'].map(key=>new Promise(resolve=>{const r=tx.objectStore(STORE_NAME).get(key);r.onsuccess=()=>resolve(r.result)})))
  assert.deepEqual(values,[undefined,undefined]);db.close()
})
test('cloud operations serialize behind pending drafts and failures never poison learning retry', async () => {
  let saved=createInitialState(bundle,'Europe/Berlin')
  const writer=new CommandWriter(saved,{bundle,now:()=>now,save:async value=>{saved=value},onSaved:()=>{},onBusy:()=>{},onError:()=>{}})
  const start=writer.submit({type:'start-session',sessionId:'s',seed:3})
  let checked=false
  const cloud=writer.exclusive(async current=>{assert.equal(current.session!.sessionId,'s');checked=true;throw new Error('offline')})
  await start;await assert.rejects(cloud,/offline/);assert.equal(checked,true)
  await writer.submit({type:'pause'})
  assert.equal(saved.session!.state,'paused')
})
