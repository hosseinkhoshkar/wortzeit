import { useState } from 'react'
import type { AppState } from '../contracts/index.ts'
import type { CloudBackup } from '../cloud/model.ts'
import { progressSummary } from '../cloud/model.ts'
import type { SyncView } from '../cloud/coordinator.ts'

export interface AccountPanelProps {
  email: string | null
  local: AppState
  view: SyncView
  backups: CloudBackup[]
  onSendCode: (email: string) => Promise<void>
  onVerify: (email: string, code: string) => Promise<void>
  onSync: (choice?: 'local' | 'cloud') => Promise<void>
  onSignOut: () => Promise<void>
  onCloudBackups: () => Promise<CloudBackup[]>
}
function download(state: AppState, id: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ format: 'wortzeit-backup-v1', state }, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a'); link.href = url; link.download = `wortzeit-${id.replace(/[^a-zA-Z0-9-]/g, '-').slice(0,60)}.json`; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function Counts({ state }: { state: AppState }) {
  const summary = progressSummary(state)
  return <p>{summary.words.toLocaleString('fa')} واژه · {summary.answers.toLocaleString('fa')} پاسخ واژگان · {summary.grammar.toLocaleString('fa')} پاسخ گرامر · {summary.days.toLocaleString('fa')} روز فعالیت</p>
}
export function AccountPanel(props: AccountPanelProps) {
  const [email, setEmail] = useState(''), [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [pending, setPending] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [nextSendAt, setNextSendAt] = useState(0)
  const [archive, setArchive] = useState<CloudBackup[]>([])
  async function perform(action: () => Promise<void>) {
    if (pending) return
    setPending(true); setError(''); setNotice('')
    try { await action() } catch (failure) { setError(failure instanceof Error ? failure.message : 'عملیات انجام نشد؛ دوباره تلاش کن.') }
    finally { setPending(false) }
  }
  const busy = pending || props.view.busy
  return <section className="account-panel">
    <div className="page-intro"><div><span className="eyebrow">ادامه روی گوشی دیگر</span><h1>حساب و پشتیبان</h1><p>سوابق ابتدا روی این دستگاه ذخیره می‌شوند؛ با ورود، می‌توانی آن‌ها را به حساب خودت منتقل کنی.</p></div></div>
    {!props.email ? <article className="account-card">
      <h2>ورود با کد ایمیلی</h2><p>آدرس ایمیلت را وارد کن؛ نیازی به رمز جیمیل نیست.</p>
      <form onSubmit={event => { event.preventDefault(); void perform(async () => {
        if (Date.now() < nextSendAt) throw new Error('برای درخواست کد تازه یک دقیقه صبر کن.')
        const address = email.trim()
        await props.onSendCode(address); setSentTo(address); setCode(''); setNextSendAt(Date.now() + 60_000)
        setNotice('درخواست کد پذیرفته شد. صندوق ورودی و پوشهٔ Spam را بررسی کن.')
      }) }}><label>آدرس ایمیل<input type="email" autoComplete="email" dir="ltr" required value={email} onChange={event => setEmail(event.target.value)} disabled={busy} /></label>
        <button className="primary-button" disabled={busy} type="submit">{sentTo ? 'ارسال دوبارهٔ کد' : 'ارسال کد ورود'}</button></form>
      {sentTo && <form onSubmit={event => { event.preventDefault(); void perform(() => props.onVerify(sentTo, code.trim())) }}>
        <p>کد ارسال‌شده به <bdi dir="ltr">{sentTo}</bdi> را وارد کن.</p>
        <label>کد یک‌بارمصرف<input type="text" inputMode="numeric" autoComplete="one-time-code" dir="ltr" required pattern="[0-9]{6,10}" value={code} onChange={event => setCode(event.target.value)} disabled={busy} /></label>
        <button className="primary-button" type="submit" disabled={busy}>تأیید و ورود</button></form>}
    </article> : <>
      <article className="account-card"><h2>حساب تو</h2><p><bdi dir="ltr">{props.email}</bdi></p>
        <p role="status">{props.view.busy ? 'در حال بررسی و ذخیرهٔ سوابق…' : props.view.message}</p>
        {props.view.syncedAt && <small>آخرین بررسی: {new Date(props.view.syncedAt).toLocaleString('fa-IR')}</small>}
        <div className="account-actions"><button className="primary-button" disabled={busy} onClick={() => void perform(() => props.onSync())}>همگام‌سازی اکنون</button>
          <button className="text-button" disabled={busy} onClick={() => void perform(props.onSignOut)}>خروج از حساب</button></div>
        <p>خروج، پیشرفت دستگاه را پاک نمی‌کند. این سوابق برای جلوگیری از انتقال اشتباه، به همین حساب متصل می‌مانند.</p>
      </article>
      {(props.view.phase === 'link' || props.view.phase === 'conflict') && <article className="account-card account-choice">
        <h2>{props.view.phase === 'conflict' ? 'کدام نسخه را ادامه می‌دهی؟' : 'اولین اتصال این دستگاه'}</h2>
        <h3>سوابق این دستگاه</h3><Counts state={props.local} />
        <button className="primary-button" disabled={busy} onClick={() => void perform(() => props.onSync('local'))}>{props.view.remote ? 'ادامه با نسخهٔ این دستگاه' : 'انتقال پیشرفت این دستگاه به حساب من'}</button>
        {props.view.remote && <><h3>سوابق حساب</h3><Counts state={props.view.remote.state} />
          <button className="secondary-button" disabled={busy} onClick={() => void perform(() => props.onSync('cloud'))}>دریافت و ادامه با نسخهٔ حساب</button></>}
        <p>پیش از جایگزینی، نسخهٔ محلی پشتیبان می‌شود. نسخه‌های ثبت‌شدهٔ حساب نیز حفظ می‌شوند. پاسخ‌ها و استریک دو نسخه به‌صورت خودکار با هم جمع نمی‌شوند.</p>
      </article>}
    </>}
    {error && <p role="alert" className="account-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <article className="account-card"><h2>نسخهٔ پشتیبان</h2><Counts state={props.local} />
      <button className="secondary-button" onClick={() => download(props.local, new Date().toISOString().slice(0,10))}>دانلود سوابق این دستگاه</button>
      {props.backups.map(item => <button className="text-button backup-row" key={item.id} onClick={() => download(item.state, item.id)}>دانلود نسخهٔ پیش از انتقال · {new Date(item.at).toLocaleString('fa-IR')}</button>)}
      {props.email && <button className="text-button" disabled={busy} onClick={() => void perform(async () => { setArchive(await props.onCloudBackups()) })}>نمایش ۱۰ نسخهٔ اخیر حساب</button>}
      {archive.map(item => <div key={item.id}><Counts state={item.state} /><button className="text-button backup-row" onClick={() => download(item.state, item.id)}>دانلود نسخهٔ حساب · {new Date(item.at).toLocaleString('fa-IR')}</button></div>)}
      <p>برای انتقال گوشی قبلی، همین اپ را از همان مرورگر یا نسخهٔ نصب‌شدهٔ قبلی باز کن و با همان ایمیل وارد شو.</p>
    </article>
  </section>
}
