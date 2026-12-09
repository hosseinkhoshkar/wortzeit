import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { AppState, ContentBundle } from '../contracts/index.ts'
import type { CommandWriter } from '../controller/writer.ts'
import { AccountPanel } from '../features/AccountPanel.tsx'
import { cloudClient, cloudError, fetchHead, pushHead } from './client.ts'
import { CloudCoordinator } from './coordinator.ts'
import type { SyncView } from './coordinator.ts'
import { fingerprint, portableState, readCloudHead } from './model.ts'
import type { CloudBackup } from './model.ts'
import { loadCloudVault, commitCloudLocal } from '../storage/cloud.ts'

export function useAccount(state: AppState | null, writer: RefObject<CommandWriter | null>, bundle: ContentBundle) {
  const latest = useRef(state)
  // Reads are refreshed by App's onSaved before React renders, too.
  latest.current = state
  const [user, setUser] = useState<{ id: string; email: string } | null>(null)
  const userRef = useRef<string | null>(null)
  const [view, setView] = useState<SyncView>({ phase: 'signed-out', remote: null, message: '', busy: false })
  const [backups, setBackups] = useState<CloudBackup[]>([])
  const coordinator = useRef<CloudCoordinator | null>(null)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    const client = cloudClient()
    const active = new CloudCoordinator({
      read: () => { if (!latest.current) throw new Error('برنامه هنوز آماده نیست.'); return latest.current },
      vault: loadCloudVault,
      commit: async (meta, expected, replacement) => {
        const currentWriter = writer.current
        if (!currentWriter) throw new Error('برنامه هنوز آماده نیست؛ دوباره تلاش کن.')
        await currentWriter.exclusive(async current => {
          if (userRef.current !== meta.ownerId) throw new Error('حساب تغییر کرده؛ دوباره بررسی کن.')
          if (fingerprint(current) !== expected) throw new Error('هنگام بررسی، پیشرفت تغییر کرد. دوباره همگام‌سازی کن.')
          const next = await commitCloudLocal(current, meta, bundle, replacement)
          latest.current = next
          return next
        })
        if (alive.current) setBackups((await loadCloudVault()).backups)
      },
    }, { read: id => fetchHead(client, bundle, id), push: (id, value, version) => pushHead(client, value, version, bundle, id) },
    next => { if (alive.current) setView(next) })
    coordinator.current = active
    // Keep callbacks synchronous: awaiting another Auth call in this callback can deadlock the SDK.
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      userRef.current = session?.user.id ?? null
      active.setUser(userRef.current)
      if (alive.current) setUser(session?.user.email ? { id: session.user.id, email: session.user.email } : null)
    })
    void loadCloudVault().then(vault => { if (alive.current) setBackups(vault.backups) }).catch(() => {})
    const sync = () => { if (latest.current && navigator.onLine && document.visibilityState === 'visible') void active.sync() }
    const timer = window.setInterval(sync, 30_000)
    window.addEventListener('online', sync); window.addEventListener('focus', sync)
    return () => {
      alive.current = false; userRef.current = null; active.setUser(null)
      subscription.unsubscribe(); window.clearInterval(timer)
      window.removeEventListener('online', sync); window.removeEventListener('focus', sync)
      if (coordinator.current === active) coordinator.current = null
    }
  }, [bundle, writer])
  const ready = state !== null
  useEffect(() => { if (user?.id && ready) void coordinator.current?.sync() }, [user?.id, ready])
  // Avoid the render-time state being behind a just-committed writer when cloud reads it.
  const saved = (value: AppState) => { latest.current = value }
  const panel = state ? <AccountPanel email={user?.email ?? null} local={state} view={view} backups={backups}
    onSendCode={async email => {
      const { error } = await cloudClient().auth.signInWithOtp({ email, options: { shouldCreateUser: true } })
      if (error) throw cloudError(error)
    }} onVerify={async (email, token) => {
      const { error } = await cloudClient().auth.verifyOtp({ email, token, type: 'email' })
      if (error) throw cloudError(error)
    }} onSync={async choice => { await coordinator.current?.sync(choice) }}
    onSignOut={async () => {
      if (view.busy) throw new Error('صبر کن تا بررسی فعلی تمام شود.')
      const { error } = await cloudClient().auth.signOut({ scope: 'local' })
      if (error) throw cloudError(error)
    }} onCloudBackups={async () => {
      const id = userRef.current
      if (!id) throw new Error('ابتدا وارد حساب شو.')
      const { data, error } = await cloudClient().from('wortzeit_snapshots').select('operation_id,version,state,created_at')
        .eq('user_id', id).order('version', { ascending: false }).limit(10)
      if (error) throw cloudError(error)
      if (id !== userRef.current) throw new Error('حساب تغییر کرده است.')
      return (data ?? []).map(row => ({ id: row.operation_id, at: row.created_at, reason: 'cloud-history',
        state: portableState(readCloudHead({ ...row, updated_at: row.created_at }, bundle).state) }))
    }} /> : null
  return { panel, saved }
}
