import type { AppState, ContentBundle } from '../contracts/index.ts'
import { migrateState } from '../storage/index.ts'

export interface CloudMeta { ownerId: string; version: number; baseline: string; syncedAt: string }
export interface CloudHead { version: number; state: AppState; updatedAt: string }
export interface CloudBackup { id: string; at: string; reason: string; state: AppState }
export interface CloudVault { meta: CloudMeta | null; backups: CloudBackup[] }
export const emptyVault = (): CloudVault => ({ meta: null, backups: [] })

// A revision belongs to one browser. Pausing an open session is not a learning edit.
export function portableState(state: AppState): AppState {
  const copy = structuredClone(state)
  copy.revision = 0
  if (copy.session?.state === 'active') copy.session.state = 'paused'
  if (copy.grammar?.session?.state === 'active') copy.grammar.session.state = 'paused'
  return copy
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`
  return JSON.stringify(value)
}
export function fingerprint(state: AppState): string { return stable(portableState(state)) }
export function readCloudHead(value: unknown, bundle: ContentBundle): CloudHead {
  const row = value as { version?: unknown; state?: unknown; updated_at?: unknown }
  if (!row || !Number.isSafeInteger(row.version) || Number(row.version) < 1
    || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error('نسخهٔ ابری معتبر نیست؛ پیشرفت این دستگاه حفظ شده است.')
  }
  return { version: Number(row.version), state: portableState(migrateState(row.state, bundle)), updatedAt: row.updated_at }
}
export function progressSummary(state: AppState) {
  return { words: Object.keys(state.progress).length, answers: state.attempts.length,
    grammar: state.grammar?.attempts.length ?? 0, days: Object.keys(state.dailyActivity).length }
}
export type SyncDecision = 'link' | 'different-account' | 'push' | 'pull' | 'equal' | 'conflict'
export function decideSync(local: AppState, remote: CloudHead | null, meta: CloudMeta | null, userId: string): SyncDecision {
  if (!meta) return 'link'
  if (meta.ownerId !== userId) return 'different-account'
  if (!remote) return meta.version === 0 ? 'push' : 'conflict'
  const here = fingerprint(local), there = fingerprint(remote.state)
  if (here === there) return 'equal'
  if (remote.version < meta.version) return 'conflict'
  if (here === meta.baseline) return 'pull'
  return remote.version === meta.version ? 'push' : 'conflict'
}
