import assert from 'node:assert/strict'
import test from 'node:test'
import { courseBundle as bundle } from '../content/catalog.ts'
import { lessonStudyEntries } from '../content/lesson-vocabulary.ts'
import { createInitialState, currentTask, transition } from './engine.ts'
import { validateState } from '../storage/index.ts'
import type { AppState, LearningCommand } from '../contracts/index.ts'

const now = '2026-12-02T10:00:00.000Z'
const tomorrow = '2026-12-03T11:00:00.000Z'
const entries = lessonStudyEntries(bundle, 'lesson-06')
function step(state: AppState, command: LearningCommand, at = now) {
  const next = transition(state, command, bundle, at)
  validateState(next, bundle)
  return next
}
function startFast() {
  let state = step(createInitialState(bundle, 'Europe/Berlin'), { type: 'select-lesson', lessonId: 'lesson-06' })
  state = step(state, { type: 'set-lesson-six-fast', enabled: true })
  return step(state, { type: 'start-session', sessionId: 'fast-first', seed: 1 })
}
function answerCorrect(state: AppState) {
  const task = currentTask(state)!
  assert.ok(task.kind !== 'match' && task.kind !== 'reverse-card' && task.kind !== 'flashcard')
  const entry = entries.find(entry => entry.entryId === task.entryId)!
  const answer = task.kind === 'choose-meaning' ? entry.entryId : task.kind === 'choose-article' ? entry.nounData!.article
    : task.kind === 'cloze' ? entry.cloze.acceptedAnswers[0] : entry.writing.acceptedAnswers[0]
  return step(state, { type: 'answer', taskId: task.taskId, attemptId: task.taskId + ':answer', answer })
}
function advance(state: AppState) { return step(state, { type: 'next', taskId: currentTask(state)!.taskId }) }

test('lesson-six fast screening hides the answer and never awards evidence for declaring familiarity', () => {
  let state = startFast()
  const task = currentTask(state)!
  assert.ok(task.kind === 'flashcard' && task.screening && !task.revealed)
  assert.equal(state.attempts.length, 0)
  assert.equal(state.progress[entries[0].entryId].nextDueAt, null)
  assert.equal(step(state, { type: 'reveal-card', taskId: task.taskId }), state)
  assert.equal(step(state, { type: 'next', taskId: task.taskId }), state)
  const command = { type: 'classify-familiarity' as const, taskId: task.taskId, familiar: true }
  state = step(state, command)
  assert.equal(currentTask(state)!.kind, 'choose-meaning')
  assert.equal(state.attempts.length, 0)
  assert.equal(state.progress[entries[0].entryId].nextDueAt, null)
  assert.equal(step(state, command), state)
})

test('known nouns take exactly meaning, writing and article; successful words do not repeat or become stabilized', () => {
  let state = startFast()
  const id = entries[0].entryId
  state = step(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: true })
  for (const kind of ['choose-meaning','write-word','choose-article']) {
    assert.equal(currentTask(state)!.kind, kind)
    state = answerCorrect(state)
    state = advance(state)
  }
  assert.equal(state.progress[id].nextDueAt, '2026-12-03T10:00:00.000Z')
  assert.equal(state.progress[id].scheduledReviewDates.length, 0)
  assert.equal(state.attempts.filter(a => a.entryId === id).length, 3)
  assert.ok(!state.session!.queue.slice(state.session!.cursor).some(task => task.kind === 'match' || 'entryId' in task && task.entryId === id))
  assert.equal(currentTask(state)!.screening, true)
})

test('needs-practice choice opens the ordinary card and complete per-word teaching without a fabricated error', () => {
  let state = startFast()
  const task = currentTask(state)!
  state = step(state, { type: 'classify-familiarity', taskId: task.taskId, familiar: false })
  assert.ok(currentTask(state)!.kind === 'flashcard' && !currentTask(state)!.screening)
  assert.equal(state.attempts.length, 0)
  assert.equal(state.progress[entries[0].entryId].wrongCount, 0)
  state = step(state, { type: 'reveal-card', taskId: task.taskId })
  state = advance(state)
  const teaching = state.session!.queue.slice(state.session!.cursor).filter(task => 'entryId' in task && task.entryId === entries[0].entryId)
  assert.deepEqual(teaching.map(task => task.kind).sort(), ['choose-article','choose-meaning','cloze','write-word'])
})

test('failed fast check removes shortcuts and returns only the failed word to ordinary teaching next batch', () => {
  let state = startFast()
  const id = entries[0].entryId
  state = step(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: true })
  state = step(state, { type: 'answer', taskId: currentTask(state)!.taskId, attemptId: 'wrong-check', answer: entries[1].entryId })
  assert.equal(state.session!.feedback!.correct, false)
  state = advance(state)
  assert.ok(currentTask(state)!.screening)
  assert.ok(!state.session!.queue.slice(state.session!.cursor).some(task => 'entryId' in task && task.entryId === id))
  state = step(state, { type: 'end-session' })
  state = step(state, { type: 'start-session', sessionId: 'fallback-next', seed: 2 })
  assert.ok(currentTask(state)!.kind === 'flashcard' && !currentTask(state)!.screening)
  assert.equal((currentTask(state) as { entryId: string }).entryId, id)
  assert.ok(state.session!.queue.some(task => task.kind === 'cloze' && task.entryId === id))
  assert.ok(state.session!.queue.some(task => task.kind === 'write-word' && task.entryId === id))
})

test('wrong article after correct writing cannot retain the fast success or postpone its recovery', () => {
  let state = startFast()
  state = step(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: true })
  state = advance(answerCorrect(state))
  state = advance(answerCorrect(state))
  const task = currentTask(state)!
  assert.equal(task.kind, 'choose-article')
  state = step(state, { type: 'answer', taskId: task.taskId, attemptId: 'wrong-article', answer: entries[0].nounData!.article === 'die' ? 'der' : 'die' })
  assert.ok(state.progress[entries[0].entryId].pendingError)
  assert.equal(state.progress[entries[0].entryId].nextDueAt, now)
  assert.equal(state.progress[entries[0].entryId].skills.article!.unassistedCorrect, 0)
})

test('all five known words finish without matching/redundant cloze and still return for actual due review', () => {
  let state = startFast()
  let commands = 0
  while (state.session!.state !== 'ended' && commands++ < 100) {
    const task = currentTask(state)!
    if (task.screening) state = step(state, { type: 'classify-familiarity', taskId: task.taskId, familiar: true })
    else state = advance(answerCorrect(state))
  }
  assert.ok(commands < 100)
  assert.equal(state.session!.introducedEntryIds.length, 5)
  assert.ok(!state.session!.queue.some(task => task.kind === 'match' || task.kind === 'cloze'))
  const seen = new Set(state.session!.introducedEntryIds)
  state = step(state, { type: 'start-session', sessionId: 'due-next-day', seed: 2 }, tomorrow)
  assert.ok(currentTask(state)!.kind === 'write-word' || currentTask(state)!.kind === 'cloze')
  assert.ok(seen.has((currentTask(state) as { entryId: string }).entryId))
})

test('enabling fast mode preserves an unfinished old queue, draft and evidence; other lessons remain ordinary', () => {
  let old = step(createInitialState(bundle, 'Europe/Berlin'), { type: 'select-lesson', lessonId: 'lesson-06' })
  old = step(old, { type: 'start-session', sessionId: 'old-six', seed: 1 })
  const session = structuredClone(old.session)
  let enabled = step(old, { type: 'set-lesson-six-fast', enabled: true })
  assert.deepEqual(enabled.session, session)
  assert.deepEqual(enabled.progress, old.progress)
  assert.deepEqual(enabled.attempts, old.attempts)
  enabled = step(enabled, { type: 'start-session', sessionId: 'unused', seed: 2 })
  assert.deepEqual(enabled.session!.queue, old.session!.queue)
  enabled = step(enabled, { type: 'select-lesson', lessonId: 'lesson-07' })
  assert.equal(step(enabled, { type: 'set-lesson-six-fast', enabled: false }), enabled)
  enabled = step(enabled, { type: 'start-session', sessionId: 'regular-seven', seed: 1 })
  assert.equal(enabled.session!.mode, undefined)
  assert.ok(!enabled.session!.queue.some(task => task.screening || task.fastCheck))
})

test('previously introduced but unfinished clean words are screened in small batches instead of forcing all old initial recalls', () => {
  let state = startFast()
  // Visit five words without completing their first independent recall.
  for (let index = 0; index < 5; index++) {
    const task = currentTask(state)!
    state = step(state, { type: 'classify-familiarity', taskId: task.taskId, familiar: true })
    // End the batch as soon as the first check appears; progress stays genuinely unfinished.
    state = step(state, { type: 'end-session' })
    state = step(state, { type: 'start-session', sessionId: `unfinished-${index}`, seed: index })
    assert.equal(currentTask(state)!.screening, true)
  }
  assert.equal(state.attempts.length, 0)
  assert.equal(state.session!.queue.filter(task => task.screening).length, 5)
})

test('assistance in a fast check cannot earn a shortcut and survives pausing before an answer', () => {
  let state = startFast()
  state = step(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: true })
  state = step(state, { type: 'assist', taskId: currentTask(state)!.taskId, eventId: 'fast-help', kind: 'answer' })
  state = step(state, { type: 'end-session' })
  state = step(state, { type: 'start-session', sessionId: 'help-fallback', seed: 1 })
  assert.equal(currentTask(state)!.kind, 'flashcard')
  assert.equal(currentTask(state)!.screening, undefined)
})

test('declining familiarity persists across an explicitly ended batch without recording a wrong answer', () => {
  let state = startFast()
  state = step(state, { type: 'classify-familiarity', taskId: currentTask(state)!.taskId, familiar: false })
  state = step(state, { type: 'end-session' })
  state = step(state, { type: 'start-session', sessionId: 'declined-next', seed: 1 })
  assert.equal(currentTask(state)!.kind, 'flashcard')
  assert.equal(currentTask(state)!.screening, undefined)
  assert.equal(state.attempts.length, 0)
  const card = currentTask(state)!
  state = step(state, { type: 'reveal-card', taskId: card.taskId })
  state = advance(state)
  while (currentTask(state)?.kind !== 'write-word') state = advance(answerCorrect(state))
  state = answerCorrect(state)
  assert.equal(state.progress[entries[0].entryId].lessonSixNeedsPractice, undefined)
})
