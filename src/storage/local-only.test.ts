import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { courseBundle as bundle } from '../content/catalog.ts'
import { createInitialState, currentTask, transition } from '../learning/engine.ts'
import { STREAK_TARGET_MS, getDailyStreak } from '../learning/streak.ts'
import { DATABASE_NAME, STORE_NAME, loadState, saveState, validateState } from './index.ts'
import { CommandWriter } from '../controller/writer.ts'
import type { LearningCommand } from '../contracts/index.ts'

const now = '2026-12-21T11:00:00.000Z'
test('removing account integration preserves an existing local save and ignores old account metadata while learning keeps saving', async t => {
  const previous = globalThis.indexedDB
  globalThis.indexedDB = new IDBFactory()
  t.after(() => { globalThis.indexedDB = previous })
  let original = createInitialState(bundle, 'Europe/Berlin')
  const step = (command: LearningCommand) => { original = transition(original, command, bundle, now) }
  step({ type: 'start-session', sessionId: 'old-device', seed: 3 })
  while (currentTask(original)?.kind === 'flashcard') {
    const task = currentTask(original)!
    step({ type: 'reveal-card', taskId: task.taskId })
    step({ type: 'next', taskId: task.taskId })
  }
  const meaning = currentTask(original)!
  assert.equal(meaning.kind, 'choose-meaning')
  if (meaning.kind !== 'choose-meaning') throw new Error('Expected initial meaning question')
  step({ type: 'answer', taskId: meaning.taskId, attemptId: 'old-meaning', answer: meaning.entryId })
  step({ type: 'next', taskId: meaning.taskId })
  assert.ok(['write-word','cloze'].includes(currentTask(original)!.kind))
  step({ type: 'draft', taskId: currentTask(original)!.taskId, value: 'Hal' })
  step({ type: 'grammar-start', lessonId: 'a1-lesson-01', sessionId: 'old-grammar', seed: 2 })
  const grammar = original.grammar!.session!, item = grammar.items[0]
  step({ type: 'grammar-answer', sessionId: grammar.sessionId, questionId: item.questionId, attemptId: 'old-grammar-answer', option: item.options[0] })
  original.dailyActivity = { '2026-12-20': STREAK_TARGET_MS, '2026-12-21': STREAK_TARGET_MS }
  validateState(original, bundle)
  const legacyMetadata = { meta: { ownerId: 'previous-account' }, backups: [{ state: original }] }
  const db = await new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open(DATABASE_NAME,1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction(STORE_NAME,'readwrite'), store = tx.objectStore(STORE_NAME)
    store.put(original,'current'); store.put(legacyMetadata,'cloud-v1')
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error)
  })
  const restored = (await loadState(bundle))!
  const expected = structuredClone(original)
  if (expected.grammar?.session?.state === 'active') expected.grammar.session.state = 'paused'
  if (expected.session?.state === 'active') expected.session.state = 'paused'
  assert.deepEqual(restored,expected)
  assert.equal(restored.session!.draft,'Hal')
  assert.equal(getDailyStreak(restored,now).days,2)
  let saved = restored
  const writer = new CommandWriter(restored,{ bundle,now:()=>now,save:saveState,onSaved:state=>{saved=state},onBusy:()=>{},onError:()=>{} })
  await writer.submit({type:'start-session',sessionId:'resume',seed:2})
  await writer.submit({type:'draft',taskId:currentTask(saved)!.taskId,value:'Hallo'})
  const reloaded = (await loadState(bundle))!
  assert.equal(reloaded.session!.draft,'Hallo')
  assert.deepEqual(reloaded.attempts,original.attempts)
  assert.deepEqual(reloaded.grammar!.attempts,original.grammar!.attempts)
  const untouched = await new Promise(resolve => {
    const request = db.transaction(STORE_NAME,'readonly').objectStore(STORE_NAME).get('cloud-v1')
    request.onsuccess = () => resolve(request.result)
  })
  assert.deepEqual(untouched,legacyMetadata)
  db.close()
})
