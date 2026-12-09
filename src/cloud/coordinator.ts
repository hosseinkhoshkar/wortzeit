import type { AppState } from '../contracts/index.ts'
import { decideSync, fingerprint } from './model.ts'
import type { CloudHead, CloudMeta, CloudVault } from './model.ts'
export interface CloudLocal {
  read: () => AppState
  vault: () => Promise<CloudVault>
  commit: (meta: CloudMeta, expected: string, replacement?: AppState) => Promise<void>
}
export interface CloudRemote {
  read: (userId: string) => Promise<CloudHead | null>
  push: (userId: string, state: AppState, version: number) => Promise<CloudHead>
}
export interface SyncView {
  phase: 'signed-out' | 'checking' | 'link' | 'synced' | 'conflict' | 'error' | 'different-account' | 'deferred'
  remote: CloudHead | null
  message: string
  busy: boolean
  syncedAt?: string
}
export class CloudCoordinator {
  private user: string | null = null
  private epoch = 0
  private running = false
  private view: SyncView = { phase: 'signed-out', remote: null, message: '', busy: false }
  private local: CloudLocal
  private remote: CloudRemote
  private changed: (view: SyncView) => void
  constructor(local: CloudLocal, remote: CloudRemote, changed: (view: SyncView) => void) {
    this.local = local; this.remote = remote; this.changed = changed
  }
  setUser(id: string | null) {
    if (this.user === id) return
    this.user = id; this.epoch++
    this.publish({ phase: id ? 'checking' : 'signed-out', remote: null, message: '', busy: false })
  }
  private publish(change: Partial<SyncView>) { this.view = { ...this.view, ...change }; this.changed(this.view) }
  async sync(choice?: 'local' | 'cloud'): Promise<void> {
    if (this.running || !this.user) return
    const user = this.user, epoch = this.epoch
    const alive = () => this.user === user && this.epoch === epoch
    this.running = true
    this.publish({ busy: true })
    try {
      const vault = await this.local.vault()
      if (!alive()) return
      if (vault.meta && vault.meta.ownerId !== user) {
        this.publish({ phase: 'different-account', message: 'سوابق این دستگاه به حساب دیگری متصل است. با همان حساب وارد شو.' }); return
      }
      const remote = await this.remote.read(user)
      if (!alive()) return
      const local = this.local.read(), expected = fingerprint(local)
      const decision = decideSync(local, remote, vault.meta, user)
      this.publish({ remote })
      const meta = (head: CloudHead): CloudMeta => ({ ownerId: user, version: head.version,
        baseline: fingerprint(head.state), syncedAt: new Date().toISOString() })
      if (!choice && (decision === 'link' || decision === 'conflict')) {
        this.publish({ phase: decision, message: decision === 'link' ? 'منبع ادامهٔ یادگیری را انتخاب کن؛ هنوز سوابقی جایگزین نشده است.'
          : 'هر دو دستگاه تغییراتی دارند. برای ادامه یک نسخه را انتخاب کن؛ نسخهٔ دیگر در پشتیبان می‌ماند.' }); return
      }
      if (choice === 'cloud' || !choice && decision === 'pull') {
        if (!remote) throw new Error('هنوز سابقه‌ای در این حساب ذخیره نشده است.')
        if (local.session?.state === 'active' || local.grammar?.session?.state === 'active') {
          this.publish({ phase: 'deferred', message: 'نسخهٔ جدیدی در حساب هست؛ برای دریافت آن ابتدا تمرین را متوقف کن.' }); return
        }
        if (!alive()) return
        await this.local.commit(meta(remote), expected, remote.state)
      } else if (choice === 'local' || decision === 'push') {
        // Persist ownership and the user's explicit choice BEFORE sending the first byte.
        // An empty baseline marks unuploaded local work; it must never be treated as clean.
        if (choice || !vault.meta) await this.local.commit({ ownerId: user, version: remote?.version ?? 0,
          baseline: '', syncedAt: vault.meta?.syncedAt ?? '' }, expected)
        if (!alive()) return
        const receipt = await this.remote.push(user, local, remote?.version ?? 0)
        if (!alive()) return
        // Edits made during the request remain dirty against the uploaded receipt.
        await this.local.commit(meta(receipt), fingerprint(this.local.read()))
      } else if (decision === 'equal' && remote) {
        await this.local.commit(meta(remote), expected)
      }
      if (alive()) this.publish({ phase: 'synced', message: 'آخرین بررسی همگام‌سازی انجام شد.', syncedAt: new Date().toISOString() })
    } catch (error) {
      if (alive()) this.publish({ phase: 'error', message: error instanceof Error ? error.message : 'همگام‌سازی انجام نشد؛ پیشرفت محلی محفوظ است.' })
    } finally {
      this.running = false
      if (alive()) this.publish({ busy: false })
    }
  }
}
