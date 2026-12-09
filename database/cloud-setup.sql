-- Wortzeit optional cloud sync. Run once in this project's Supabase SQL Editor.
-- No service_role key is shipped; all functions run as the signed-in user under RLS.
begin;
create table public.wortzeit_heads (
  user_id uuid primary key references auth.users(id) on delete cascade,
  version bigint not null default 0 check (version >= 0),
  state jsonb,
  operation_id uuid,
  updated_at timestamptz not null default now(),
  check ((version = 0 and state is null) or (version > 0 and jsonb_typeof(state) = 'object'))
);
create table public.wortzeit_snapshots (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  version bigint not null check (version > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 10485760),
  created_at timestamptz not null default now(),
  primary key(user_id, operation_id),
  unique(user_id, version)
);
alter table public.wortzeit_heads enable row level security;
alter table public.wortzeit_snapshots enable row level security;
revoke all on public.wortzeit_heads, public.wortzeit_snapshots from public, anon, authenticated;
grant select, insert, update on public.wortzeit_heads to authenticated;
grant select, insert on public.wortzeit_snapshots to authenticated;
create policy heads_read on public.wortzeit_heads for select to authenticated using ((select auth.uid()) = user_id);
create policy heads_insert on public.wortzeit_heads for insert to authenticated with check ((select auth.uid()) = user_id);
create policy heads_update on public.wortzeit_heads for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy snapshots_read on public.wortzeit_snapshots for select to authenticated using ((select auth.uid()) = user_id);
create policy snapshots_insert on public.wortzeit_snapshots for insert to authenticated with check ((select auth.uid()) = user_id);

create function public.wortzeit_commit(p_owner uuid, p_expected_version bigint, p_state jsonb, p_operation_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare current_head public.wortzeit_heads; receipt public.wortzeit_snapshots;
begin
  if auth.uid() is null or p_owner is distinct from auth.uid() then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_expected_version is null or p_expected_version < 0 or p_operation_id is null or p_state is null
    or jsonb_typeof(p_state) <> 'object' or octet_length(p_state::text) > 10485760
    or p_state->>'schemaVersion' is distinct from '4'
    or p_state->>'contentVersion' is distinct from 'course-a1-lessons-01-04-v1' then
    raise exception 'invalid_snapshot' using errcode = '22023';
  end if;
  insert into public.wortzeit_heads(user_id) values(p_owner) on conflict do nothing;
  select * into current_head from public.wortzeit_heads where user_id = p_owner for update;
  -- A retry with the same operation must return its original receipt, even after another device wrote.
  select * into receipt from public.wortzeit_snapshots where user_id = p_owner and operation_id = p_operation_id;
  if found then
    if receipt.state is distinct from p_state then raise exception 'operation_reused' using errcode = '22023'; end if;
    return jsonb_build_object('version',receipt.version,'state',receipt.state,'updated_at',receipt.created_at);
  end if;
  if current_head.version <> p_expected_version then raise exception 'cloud_conflict' using errcode = 'P0001'; end if;
  insert into public.wortzeit_snapshots(user_id,operation_id,version,state)
    values(p_owner,p_operation_id,current_head.version+1,p_state);
  update public.wortzeit_heads set version = current_head.version+1, state = p_state,
    operation_id = p_operation_id, updated_at = now() where user_id = p_owner returning * into current_head;
  return jsonb_build_object('version',current_head.version,'state',current_head.state,'updated_at',current_head.updated_at);
end;
$$;
revoke all on function public.wortzeit_commit(uuid,bigint,jsonb,uuid) from public, anon;
grant execute on function public.wortzeit_commit(uuid,bigint,jsonb,uuid) to authenticated;
commit;
