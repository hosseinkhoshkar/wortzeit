import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { createInitialState } from '../learning/engine.ts'
import { courseBundle } from '../content/catalog.ts'

test('Postgres schema enforces owner isolation, immutable history, version conflicts and idempotent retry', async () => {
  const db = new PGlite()
  try {
    await db.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $uid$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $uid$;
      grant usage on schema auth,public to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      insert into auth.users values ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222');`)
    await db.exec(await readFile(new URL('../../database/cloud-setup.sql', import.meta.url), 'utf8'))
    const user='11111111-1111-4111-8111-111111111111', other='22222222-2222-4222-8222-222222222222'
    const state=createInitialState(courseBundle,'Europe/Berlin')
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}';`)
    const write = (owner: string, version: number, id: string, value=state) => db.query<{receipt: {version: number}}>(
      'select public.wortzeit_commit($1::uuid,$2::bigint,$3::jsonb,$4::uuid) receipt',[owner,version,JSON.stringify(value),id])
    const op1='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', op2='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    assert.equal((await write(user,0,op1)).rows[0].receipt.version,1)
    assert.equal((await write(user,0,op1)).rows[0].receipt.version,1)
    await assert.rejects(write(user,0,op2), /cloud_conflict/)
    assert.equal((await db.query('select * from public.wortzeit_snapshots')).rows.length,1)
    assert.equal((await write(user,1,op2)).rows[0].receipt.version,2)
    assert.equal((await write(user,0,op1)).rows[0].receipt.version,1)
    await assert.rejects(write(user,2,op1,{...state,lessonSixFastTrack:true}), /operation_reused/)
    await assert.rejects(db.exec('update public.wortzeit_snapshots set version=7'), /permission denied/)
    await assert.rejects(db.exec('delete from public.wortzeit_heads'), /permission denied/)
    await db.exec(`set request.jwt.claim.sub='${other}'`)
    assert.equal((await db.query('select * from public.wortzeit_heads')).rows.length,0)
    assert.equal((await db.query('select * from public.wortzeit_snapshots')).rows.length,0)
    assert.equal((await db.query("update public.wortzeit_heads set version=3 where user_id=$1 returning *",[user])).rows.length,0)
    await assert.rejects(write(user,2,op2),/not_authenticated/)
    await assert.rejects(db.query('insert into public.wortzeit_heads(user_id) values ($1)',[user]), /row-level security/)
    await assert.rejects(db.query('insert into public.wortzeit_snapshots(user_id,operation_id,version,state) values ($1,$2,3,$3)',[user,op1,JSON.stringify(state)]), /row-level security/)
    await db.exec('set role anon')
    await assert.rejects(db.query('select * from public.wortzeit_heads'), /permission denied/)
    await assert.rejects(write(user,0,op1), /permission denied/)
  } finally { await db.close() }
})
