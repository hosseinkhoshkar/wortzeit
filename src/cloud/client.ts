import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppState, ContentBundle } from '../contracts/index.ts'
import { portableState, readCloudHead } from './model.ts'

// Publishable project identifiers, intentionally shipped to the browser. RLS is mandatory.
export const CLOUD_URL = 'https://ylmlrkmpgjqkbbgtrlby.supabase.co'
export const CLOUD_KEY = 'sb_publishable_BcAyLv_vMBhJsFcQcxB1-Q_rIz3hIhK'
let client: SupabaseClient | undefined
export function cloudClient() {
  return client ??= createClient(CLOUD_URL, CLOUD_KEY, { auth: { persistSession: true,
    autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce' },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }) } })
}
export class CloudConflict extends Error {}
export function cloudError(error: unknown): Error {
  const code = (error as { code?: string })?.code
  if (code === 'P0001') return new CloudConflict('سوابق حساب در دستگاه دیگری تغییر کرده است. دوباره بررسی کن.')
  if (['PGRST202', 'PGRST205', '42P01', '42883'].includes(code ?? '')) return new Error('ذخیرهٔ ابری هنوز در سرور راه‌اندازی نشده است؛ سوابق این دستگاه محفوظ‌اند.')
  if (code === 'otp_expired') return new Error('کد اشتباه است یا منقضی شده؛ کد تازه درخواست کن.')
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') return new Error('تعداد درخواست‌ها زیاد شده است؛ کمی صبر کن و دوباره امتحان کن.')
  if (code === 'unexpected_failure' || code === 'email_address_not_authorized') return new Error('ارسال ایمیل انجام نشد؛ تنظیمات فرستنده باید بررسی شوند.')
  return new Error('ارتباط با حساب انجام نشد. اینترنت را بررسی و دوباره تلاش کن؛ پیشرفت محلی محفوظ است.')
}
export async function fetchHead(client: SupabaseClient, bundle: ContentBundle, userId: string) {
  const { data: auth, error: authError } = await client.auth.getUser()
  if (authError || !auth.user || auth.user.id !== userId) throw new Error('برای همگام‌سازی دوباره وارد حساب شو.')
  const { data, error } = await client.from('wortzeit_heads').select('version,state,updated_at').eq('user_id', userId).maybeSingle()
  if (error) throw cloudError(error)
  return data && data.version > 0 ? readCloudHead(data, bundle) : null
}
export async function pushHead(client: SupabaseClient, state: AppState, version: number, bundle: ContentBundle, userId: string) {
  const { data, error } = await client.rpc('wortzeit_commit', {
    p_owner: userId, p_expected_version: version, p_state: portableState(state), p_operation_id: crypto.randomUUID(),
  })
  if (error) throw cloudError(error)
  return readCloudHead(data, bundle)
}
