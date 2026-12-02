import assert from 'node:assert/strict'
import test from 'node:test'
import { courseBundle as bundle } from '../content/catalog.ts'
import { createInitialState, transition, currentTask } from '../learning/engine.ts'
import { indexedDBModel } from './test-idb.ts'
import { loadState, validateState } from './index.ts'

const now = '2026-12-02T10:00:00.000Z'
function checked() {
  let state = transition(createInitialState(bundle, 'Europe/Berlin'), { type: 'select-lesson', lessonId: 'lesson-06' }, bundle, now)
  state = transition(state, { type: 'set-lesson-six-fast', enabled: true }, bundle, now)
  state = transition(state, { type: 'start-session', sessionId: 'fast-store', seed: 4 }, bundle, now)
  return transition(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: true }, bundle, now)
}
test('fast preference, option order, feedback and cursor survive IndexedDB load with schema four unchanged', async t => {
  let state = checked()
  const task = currentTask(state)!
  state = transition(state, { type: 'answer', taskId: task.taskId, attemptId: 'stored-fast-answer', answer: ('entryId' in task ? task.entryId : '') }, bundle, now)
  validateState(state, bundle)
  const before = globalThis.indexedDB
  t.after(() => { globalThis.indexedDB = before })
  const model = indexedDBModel(state)
  globalThis.indexedDB = model.factory
  const loaded = (await loadState(bundle))!
  assert.equal(loaded.schemaVersion, 4)
  assert.equal(loaded.lessonSixFastTrack, true)
  assert.deepEqual(loaded.session!.queue, state.session!.queue)
  assert.deepEqual(loaded.session!.feedback, state.session!.feedback)
  assert.deepEqual(loaded.attempts, state.attempts)
  assert.deepEqual(model.read(), state)
})
test('malformed fast flags, wrong lesson and invalid preference are rejected without relaxing legacy evidence checks', () => {
  for (const mutate of [
    (state: ReturnType<typeof checked>) => { (state as unknown as { lessonSixFastTrack: string }).lessonSixFastTrack = 'true' },
    (state: ReturnType<typeof checked>) => { state.session!.lessonId = 'lesson-07' },
    (state: ReturnType<typeof checked>) => { state.session!.queue[0].screening = true },
    (state: ReturnType<typeof checked>) => { delete state.session!.mode },
  ]) {
    const state = checked()
    mutate(state)
    assert.throws(() => validateState(state, bundle))
  }
})
