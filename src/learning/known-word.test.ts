import assert from 'node:assert/strict'
import test from 'node:test'
import { courseBundle as bundle } from '../content/catalog.ts'
import { createInitialState, currentTask, transition, canSkipKnownWord } from './engine.ts'
import { validateState, loadState, saveState } from '../storage/index.ts'
import { IDBFactory } from 'fake-indexeddb'
import { portableState, readCloudHead } from '../cloud/model.ts'
import { calendarDaysAfter } from './reverse.ts'
import type { AppState, LearningCommand } from '../contracts/index.ts'
const now='2026-12-09T12:00:00.000Z'
const tomorrow='2026-12-10T12:00:01.000Z'
function step(state: AppState, command: LearningCommand, at=now) {
  const next=transition(state,command,bundle,at);validateState(next,bundle);return next
}
function start(lessonId=bundle.lesson.lessonId, fast=false) {
  let state=createInitialState(bundle,'Europe/Berlin')
  if(lessonId!==state.activeLessonId) state=step(state,{type:'select-lesson',lessonId})
  if(fast) state=step(state,{type:'set-lesson-six-fast',enabled:true})
  return step(state,{type:'start-session',sessionId:`learn-${lessonId}`,seed:3})
}
function skip(state: AppState) { return step(state,{type:'skip-known-word',taskId:currentTask(state)!.taskId}) }
function idOf(state: AppState) { const task=currentTask(state)!;assert.ok('entryId' in task);return task.entryId }
function answer(state: AppState, correct=true) {
  const task=currentTask(state)!, id=idOf(state), entry=bundle.entries.find(e=>e.entryId===id)!
  const value= !correct ? 'not-an-answer' : task.kind==='choose-meaning' ? id : task.kind==='choose-article' ? entry.nounData!.article
    : task.kind==='cloze' ? entry.cloze.acceptedAnswers[0] : entry.writing.acceptedAnswers[0]
  return step(state,{type:'answer',taskId:task.taskId,attemptId:task.taskId+':answer',answer:value},tomorrow)
}
test('all vocabulary lessons can skip an introduction without creating answers, time, mastery or reverse eligibility', () => {
  for(const lesson of bundle.lessons!) {
    const before=start(lesson.lessonId), task=currentTask(before)!, id=idOf(before)
    assert.equal(task.kind,'flashcard');assert.equal(canSkipKnownWord(before),true)
    const state=skip(before), progress=state.progress[id]
    assert.equal(progress.selfReportedKnownAt,now)
    assert.equal(progress.nextDueAt,'2026-12-10T12:00:00.000Z')
    assert.equal(progress.initialRecallPending,false)
    assert.equal(progress.lastSuccessDate,null)
    assert.equal(progress.correctCount,0);assert.equal(progress.wrongCount,0)
    assert.deepEqual(progress.scheduledReviewDates,[])
    assert.deepEqual(state.attempts,before.attempts)
    assert.deepEqual(state.assistanceEvents,before.assistanceEvents)
    assert.deepEqual(state.dailyActivity,before.dailyActivity)
    assert.deepEqual(state.reverseProgress,before.reverseProgress)
    assert.equal(state.session!.queue[state.session!.cursor-1].taskId,task.taskId)
    assert.ok(!state.session!.queue.slice(state.session!.cursor).some(t=>t.kind==='match'?t.entryIds.includes(id):t.entryId===id))
    assert.equal(step(state,{type:'skip-known-word',taskId:task.taskId}),state)
  }
})
test('known words stay out of subsequent learning and matching until their real review is due', () => {
  let state=start();const id=idOf(state);state=skip(state)
  state=step(state,{type:'end-session'})
  state=step(state,{type:'start-session',sessionId:'same-day',seed:7})
  assert.ok(!state.session!.queue.some(t=>t.kind==='match'?t.entryIds.includes(id):t.entryId===id))
  state=step(state,{type:'end-session'})
  state=step(state,{type:'start-session',sessionId:'review-day',seed:7},tomorrow)
  assert.equal(idOf(state),id)
  assert.ok(['cloze','write-word'].includes(currentTask(state)!.kind))
  assert.ok(state.session!.queue.some(t=>t.kind==='choose-meaning'&&t.entryId===id))
  const entry=bundle.entries.find(e=>e.entryId===id)!
  if(entry.nounData) assert.equal(state.session!.queue.filter(t=>t.kind==='choose-article'&&t.entryId===id).length,1)
  state=answer(state)
  assert.equal(state.progress[id].nextDueAt,'2026-12-13T12:00:01.000Z')
  assert.deepEqual(state.progress[id].scheduledReviewDates,['2026-12-10'])
  assert.equal(state.attempts.length,1)
})
test('lesson-six fast screening can be skipped directly and never turns into a quick check or fallback card', () => {
  let state=start('lesson-06',true);const id=idOf(state)
  assert.equal(currentTask(state)!.screening,true)
  state=skip(state)
  assert.equal(state.session!.queue[state.session!.cursor-1].screening,undefined)
  state=step(state,{type:'end-session'})
  state=step(state,{type:'start-session',sessionId:'fast-same-day',seed:1})
  assert.ok(!state.session!.queue.some(t=>'entryId' in t&&t.entryId===id))
  state=step(state,{type:'end-session'})
  state=step(state,{type:'start-session',sessionId:'fast-review',seed:1},tomorrow)
  assert.equal(idOf(state),id)
  assert.ok(['write-word','cloze'].includes(currentTask(state)!.kind))
  assert.ok(!state.session!.queue.some(t=>t.kind==='flashcard'&&t.entryId===id))
})
test('failed actual review records a real error and recovery; skip cannot bypass an assessed prompt', () => {
  let state=start();const id=idOf(state);state=skip(state)
  state=step(state,{type:'end-session'})
  state=step(state,{type:'start-session',sessionId:'due',seed:1},tomorrow)
  assert.equal(canSkipKnownWord(state),false)
  assert.equal(skip(state),state)
  state=answer(state,false)
  assert.equal(state.progress[id].wrongCount,1)
  assert.equal(state.progress[id].pendingError!.reason,'wrong-answer')
  assert.equal(state.progress[id].intervalIndex,0)
  assert.deepEqual(state.progress[id].scheduledReviewDates,[])
  assert.equal(state.progress[id].selfReportedKnownAt,now)
})
test('skip persists through IndexedDB reopening and the same cloud snapshot validators, including the next card', async t => {
  const previous=globalThis.indexedDB;globalThis.indexedDB=new IDBFactory();t.after(()=>{globalThis.indexedDB=previous})
  const initial=createInitialState(bundle,'Europe/Berlin')
  const before=step(initial,{type:'start-session',sessionId:'persist',seed:1})
  await saveState(before,0)
  const id=idOf(before), state=skip(before)
  await saveState(state,before.revision)
  const loaded=(await loadState(bundle))!
  assert.equal(loaded.progress[id].selfReportedKnownAt,now)
  assert.equal(loaded.progress[id].nextDueAt,state.progress[id].nextDueAt)
  assert.equal(currentTask(loaded)!.taskId,currentTask(state)!.taskId)
  assert.deepEqual(loaded.attempts,[])
  assert.deepEqual(readCloudHead({version:1,state,updated_at:now},bundle).state,portableState(state))
  const bad=structuredClone(state);bad.progress[id].selfReportedKnownAt='not-a-date'
  assert.throws(()=>validateState(bad,bundle))
})
test('first review follows the study-zone calendar through the daylight-saving transition', () => {
  const at='2027-03-27T12:00:00.000Z'
  let state=createInitialState(bundle,'Europe/Berlin')
  state=step(state,{type:'start-session',sessionId:'dst',seed:1},at)
  const id=idOf(state)
  state=step(state,{type:'skip-known-word',taskId:currentTask(state)!.taskId},at)
  assert.equal(state.progress[id].nextDueAt,calendarDaysAfter(at,1,'Europe/Berlin'))
  assert.equal(state.progress[id].nextDueAt,'2027-03-28T11:00:00.000Z')
})

test('already-started initial practice can be skipped without losing other words or recording a fake answer', () => {
  let state=start()
  // Continue all cards normally, then skip the current initial exercise.
  while(currentTask(state)?.kind==='flashcard') {
    const task=currentTask(state)!
    state=step(state,{type:'reveal-card',taskId:task.taskId})
    state=step(state,{type:'next',taskId:task.taskId})
  }
  const task=currentTask(state)!, id=idOf(state), queue=state.session!.queue
  assert.equal(canSkipKnownWord(state),true)
  const others=queue.slice(state.session!.cursor+1).filter(t=>t.kind!=='match' && 'entryId' in t&&t.entryId!==id)
  state=skip(state)
  assert.deepEqual(state.session!.queue.slice(state.session!.cursor),others)
  assert.equal(state.attempts.length,0)
  assert.equal(state.progress[id].selfReportedKnownAt,now)
  assert.equal(step(state,{type:'skip-known-word',taskId:task.taskId}),state)
})
