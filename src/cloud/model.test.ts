import assert from 'node:assert/strict'
import test from 'node:test'
import { courseBundle as bundle } from '../content/catalog.ts'
import { createInitialState, transition } from '../learning/engine.ts'
import { decideSync, fingerprint, portableState, readCloudHead } from './model.ts'
import { CloudCoordinator } from './coordinator.ts'
import type { CloudHead, CloudMeta, CloudVault } from './model.ts'

const now = '2026-12-09T12:00:00.000Z'
const initial = () => createInitialState(bundle, 'Europe/Berlin')
function started() { return transition(initial(), { type: 'start-session', sessionId: 'old-phone', seed: 3 }, bundle, now) }
const head = (state = initial(), version = 1): CloudHead => ({ state: portableState(state), version, updatedAt: now })
const meta = (state = initial(), version = 1): CloudMeta => ({ ownerId: 'user-a', version, baseline: fingerprint(state), syncedAt: now })

test('portable state preserves evidence, queue and draft; only revision and active status are normalized', () => {
  const state = started(); state.session!.draft = 'ge'; state.revision = 42
  const normalized = portableState(state)
  assert.equal(state.session!.state, 'active')
  assert.equal(normalized.session!.state, 'paused')
  assert.equal(normalized.session!.draft, 'ge')
  assert.deepEqual(normalized.session!.queue, state.session!.queue)
  assert.equal(fingerprint(normalized), fingerprint(state))
  assert.equal(fingerprint({ ...state, revision: 90 }), fingerprint(state))
  assert.notEqual(fingerprint(initial()), fingerprint(state))
  assert.deepEqual(readCloudHead({ version: 5, state, updated_at: now }, bundle), head(state,5))
  assert.throws(() => readCloudHead({ version: 5, state: { schemaVersion: 999 }, updated_at: now }, bundle))
})
test('decision refuses silent first upload, cross-account transfer and simultaneous overwrite', () => {
  const a = initial(), b = started()
  assert.equal(decideSync(a,null,null,'user-a'),'link')
  assert.equal(decideSync(a,head(b),meta(),'user-b'),'different-account')
  assert.equal(decideSync(a,head(b,2),meta(),'user-a'),'pull')
  assert.equal(decideSync(b,head(a),meta(),'user-a'),'push')
  assert.equal(decideSync(b,head(a,2),meta(),'user-a'),'conflict')
  assert.equal(decideSync(b,head(b,2),meta(),'user-a'),'equal')
  assert.equal(decideSync(a,null,meta(),'user-a'),'conflict')
})
function harness(local = initial(), remote: CloudHead | null = null, metadata: CloudMeta | null = null) {
  let state = local, cloud = remote
  let vault: CloudVault = { meta: metadata, backups: [] }
  let pushes = 0, installs = 0
  let beforePush: (() => void) | undefined
  let beforeRead: (() => void) | undefined
  let view: { phase: string; message: string } = { phase: '', message: '' }
  const coordinator = new CloudCoordinator({ read: () => state, vault: async () => vault,
    commit: async (nextMeta, expected, replacement) => {
      assert.equal(expected, fingerprint(state))
      if (vault.meta) assert.equal(vault.meta.ownerId, nextMeta.ownerId)
      if (!vault.meta || replacement) vault.backups.push({ id: String(vault.backups.length), at: now, reason: 'test', state: structuredClone(state) })
      vault = { ...vault, meta: nextMeta }
      if (replacement) { installs++; state = { ...structuredClone(replacement), revision: state.revision+1 } }
    },
  }, { read: async () => { beforeRead?.(); return cloud }, push: async (_id, captured, version) => {
    assert.equal(vault.meta?.ownerId, 'user-a') // ownership and backup precede upload
    assert.equal(version, cloud?.version ?? 0)
    pushes++; beforePush?.(); cloud = head(captured,version+1); return cloud
  } }, next => { view = next })
  coordinator.setUser('user-a')
  return { coordinator, get: () => ({ state, cloud, vault, pushes, installs, view }),
    edit: (next: typeof local) => { state = next }, duringPush: (fn: () => void) => { beforePush = fn }, duringRead: (fn: () => void) => { beforeRead = fn } }
}
test('first old-phone transfer is explicit, backed up, and acknowledged only after server receipt', async () => {
  const h = harness(started())
  await h.coordinator.sync()
  assert.equal(h.get().view.phase,'link'); assert.equal(h.get().pushes,0)
  await h.coordinator.sync('local')
  assert.equal(h.get().pushes,1); assert.equal(h.get().vault.backups.length,1)
  assert.equal(h.get().vault.meta!.baseline,fingerprint(h.get().state))
  await h.coordinator.sync(); assert.equal(h.get().pushes,1)
})
test('new phone restores whole snapshot and keeps original local data before replacement', async () => {
  const h = harness(initial(),head(started()))
  await h.coordinator.sync(); assert.equal(h.get().installs,0)
  await h.coordinator.sync('cloud')
  assert.equal(h.get().installs,1)
  assert.deepEqual(h.get().state.session!.queue,started().session!.queue)
  assert.equal(h.get().state.session!.state,'paused')
  assert.equal(h.get().vault.backups[0].state.session,null)
})
test('edits made during upload remain dirty and upload once more without adding duplicate evidence', async () => {
  const h = harness(initial(),head(initial()),meta())
  h.edit(started())
  h.duringPush(() => { const changed=started(); changed.session!.draft='Wasch'; h.edit(changed) })
  await h.coordinator.sync()
  assert.notEqual(h.get().vault.meta!.baseline, fingerprint(h.get().state))
  await h.coordinator.sync()
  assert.equal(h.get().pushes,2)
  assert.equal(h.get().cloud!.state.session!.draft,'Wasch')
})
test('two changed phones stop at conflict; restoring waits for active practice to pause', async () => {
  const local=started(), other=started(); other.session!.draft='elsewhere'
  const h=harness(local,head(other,2),meta())
  await h.coordinator.sync(); assert.equal(h.get().view.phase,'conflict'); assert.equal(h.get().pushes,0)
  await h.coordinator.sync('cloud'); assert.equal(h.get().view.phase,'deferred'); assert.equal(h.get().installs,0)
  h.edit(portableState(local)); await h.coordinator.sync('cloud'); assert.equal(h.get().installs,1)
})
test('sign-out during a delayed read never installs or uploads to another account', async () => {
  const h=harness(initial(),head(started(),2),meta())
  h.duringRead(() => h.coordinator.setUser(null))
  await h.coordinator.sync()
  assert.equal(h.get().installs,0); assert.equal(h.get().pushes,0)
})
test('bound local history is never offered to a different email account', async () => {
  const h=harness(started(),null,{ ...meta(), ownerId:'another-user' })
  await h.coordinator.sync('local')
  assert.equal(h.get().view.phase,'different-account'); assert.equal(h.get().pushes,0)
})

test('failed first upload keeps the pretransfer backup and cannot announce sync success', async () => {
  let vault: CloudVault={meta:null,backups:[]}
  let phase=''
  const state=initial()
  const c=new CloudCoordinator({read:()=>state,vault:async()=>vault,commit:async next=>{
    vault={meta:next,backups:[{id:'safe',at:now,reason:'before-transfer',state}]}
  }},{read:async()=>null,push:async()=>{throw new Error('offline')}},view=>{phase=view.phase})
  c.setUser('user-a');await c.sync('local')
  assert.equal(phase,'error');assert.equal(vault.meta!.baseline,'');assert.equal(vault.backups.length,1)
})
test('stale remote install cannot overwrite a draft accepted while storage was being acquired', async () => {
  const state=initial();let installed=false,phase=''
  const c=new CloudCoordinator({read:()=>state,vault:async()=>({meta:meta(),backups:[]}),commit:async()=>{
    throw new Error('local changed')
  }},{read:async()=>head(started(),2),push:async()=>{installed=true;throw new Error('unexpected')}},view=>{phase=view.phase})
  c.setUser('user-a');await c.sync()
  assert.equal(phase,'error');assert.equal(installed,false)
})
