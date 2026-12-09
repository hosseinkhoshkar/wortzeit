import type { AppState, ContentBundle } from '../contracts/index.ts'
import { DATABASE_NAME, STORE_NAME, validateState } from './index.ts'
import { emptyVault, fingerprint, portableState } from '../cloud/model.ts'
import type { CloudVault, CloudMeta } from '../cloud/model.ts'

const VAULT_KEY = 'cloud-v1'
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME) }
    request.onerror = () => reject(new Error('بازکردن حافظهٔ حساب ممکن نشد.'))
    request.onblocked = () => reject(new Error('تب دیگر اپ را ببند و دوباره تلاش کن.'))
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result) }
  })
}
export async function loadCloudVault(): Promise<CloudVault> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly'), request = tx.objectStore(STORE_NAME).get(VAULT_KEY)
    tx.oncomplete = () => { db.close(); resolve(request.result ?? emptyVault()) }
    tx.onerror = tx.onabort = () => { db.close(); reject(new Error('خواندن اطلاعات حساب ممکن نشد.')) }
  })
}
/** Called only through the single CommandWriter. Snapshot, ownership and backup commit together. */
export async function commitCloudLocal(current: AppState, meta: CloudMeta, bundle: ContentBundle,
  replacement?: AppState): Promise<AppState> {
  const next = replacement ? { ...portableState(replacement), revision: current.revision + 1 } : current
  validateState(next, bundle)
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite'), store = tx.objectStore(STORE_NAME)
    let failure = 'ثبت حساب انجام نشد؛ نسخهٔ قبلی حفظ شده است.'
    const stateRequest = store.get('current')
    stateRequest.onsuccess = () => {
      const persisted = stateRequest.result as AppState | undefined
      if (persisted ? persisted.revision !== current.revision : current.revision !== 0) {
        failure = 'سوابق در تب دیگری تغییر کرده؛ صفحه را تازه کن.'; tx.abort(); return
      }
      const request = store.get(VAULT_KEY)
      request.onsuccess = () => {
        const vault: CloudVault = request.result ?? emptyVault()
        if (vault.meta && vault.meta.ownerId !== meta.ownerId) { failure = 'سوابق این دستگاه به حساب دیگری متصل است.'; tx.abort(); return }
        if ((!vault.meta || replacement) && !vault.backups.some(item => fingerprint(item.state) === fingerprint(current))) {
          vault.backups.push({ id: crypto.randomUUID(), at: new Date().toISOString(), reason: replacement ? 'before-restore' : 'before-first-transfer', state: structuredClone(current) })
        }
        vault.meta = meta
        store.put(vault, VAULT_KEY)
        if (replacement) store.put(next, 'current')
      }
    }
    tx.oncomplete = () => { db.close(); resolve(next) }
    tx.onabort = tx.onerror = () => { db.close(); reject(new Error(failure)) }
  })
}
