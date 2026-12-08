-- ============================================================================
-- Pulse Project Hub — complete database schema
-- Matches the app code exactly (src/lib/data.ts and src/lib/safetyStore.ts).
--
-- SAFE TO RUN MORE THAN ONCE, AND SAFE ON A DATABASE THAT ALREADY HAS DATA:
--   * only CREATE ... IF NOT EXISTS / ADD COLUMN IF NOT EXISTS
--   * policies are re-created (policies hold no data)
--   * there is no DROP TABLE, TRUNCATE or DELETE anywhere in this file
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Tasks
--    src/lib/data.ts: select * , insert {name, owner, due_date, priority, done},
--    update {done}, delete by id
-- ---------------------------------------------------------------------------
create table if not exists public.pulse_tasks (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  owner      text not null default 'Unassigned',
  due_date   date,
  priority   text not null default 'Medium',
  done       boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.pulse_tasks add column if not exists name       text;
alter table public.pulse_tasks add column if not exists owner      text;
alter table public.pulse_tasks add column if not exists due_date   date;
alter table public.pulse_tasks add column if not exists priority   text;
alter table public.pulse_tasks add column if not exists done       boolean;
alter table public.pulse_tasks add column if not exists created_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. Chat messages
--    src/lib/data.ts: select * , insert {author, body}, delete by id
-- ---------------------------------------------------------------------------
create table if not exists public.pulse_messages (
  id         uuid primary key default gen_random_uuid(),
  author     text not null default 'Guest',
  body       text not null,
  created_at timestamptz not null default now()
);

alter table public.pulse_messages add column if not exists author     text;
alter table public.pulse_messages add column if not exists body       text;
alter table public.pulse_messages add column if not exists created_at timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Video links
--    src/lib/data.ts: select * , insert {url}, delete by id
-- ---------------------------------------------------------------------------
create table if not exists public.pulse_videos (
  id         uuid primary key default gen_random_uuid(),
  url        text not null,
  created_at timestamptz not null default now()
);

alter table public.pulse_videos add column if not exists url        text;
alter table public.pulse_videos add column if not exists created_at timestamptz;

-- ---------------------------------------------------------------------------
-- 4. Guardian safety settings — ONE shared row with id = 'shared'
--    src/lib/safetyStore.ts: select * where id='shared', upsert on id
--    Columns: age_band, strikes, blocked_until, removed, updated_at
-- ---------------------------------------------------------------------------
create table if not exists public.pulse_safety (
  id            text primary key,
  age_band      text not null default 'teen',
  strikes       integer not null default 0,
  blocked_until timestamptz,
  removed       boolean not null default false,
  updated_at    timestamptz not null default now()
);

alter table public.pulse_safety add column if not exists age_band      text;
alter table public.pulse_safety add column if not exists strikes       integer;
alter table public.pulse_safety add column if not exists blocked_until timestamptz;
alter table public.pulse_safety add column if not exists removed       boolean;
alter table public.pulse_safety add column if not exists updated_at    timestamptz;

-- ---------------------------------------------------------------------------
-- 5. Safety review log — one row per blocked message or link
--    src/lib/safetyStore.ts: select * order by created_at desc limit 25,
--    insert {reason, surface}
-- ---------------------------------------------------------------------------
create table if not exists public.pulse_safety_events (
  id         uuid primary key default gen_random_uuid(),
  reason     text not null default 'inappropriate content',
  surface    text not null default 'chat',
  created_at timestamptz not null default now()
);

alter table public.pulse_safety_events add column if not exists reason     text;
alter table public.pulse_safety_events add column if not exists surface    text;
alter table public.pulse_safety_events add column if not exists created_at timestamptz;

-- ---------------------------------------------------------------------------
-- 6. Value rules the app relies on (added only if they are not already there)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pulse_tasks_priority_check'
      and conrelid = 'public.pulse_tasks'::regclass
  ) then
    alter table public.pulse_tasks
      add constraint pulse_tasks_priority_check
      check (priority in ('High', 'Medium', 'Low'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pulse_safety_age_band_check'
      and conrelid = 'public.pulse_safety'::regclass
  ) then
    alter table public.pulse_safety
      add constraint pulse_safety_age_band_check
      check (age_band in ('kid', 'teen', 'adult'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pulse_safety_strikes_check'
      and conrelid = 'public.pulse_safety'::regclass
  ) then
    alter table public.pulse_safety
      add constraint pulse_safety_strikes_check
      check (strikes >= 0);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Indexes (every read is ordered by created_at)
-- ---------------------------------------------------------------------------
create index if not exists pulse_tasks_created_idx
  on public.pulse_tasks (created_at);
create index if not exists pulse_messages_created_idx
  on public.pulse_messages (created_at);
create index if not exists pulse_videos_created_idx
  on public.pulse_videos (created_at);
create index if not exists pulse_safety_events_created_idx
  on public.pulse_safety_events (created_at desc);

-- ---------------------------------------------------------------------------
-- 8. Permissions for the public key the app uses (the hub has no sign-in)
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.pulse_tasks         to anon, authenticated;
grant select, insert, delete         on public.pulse_messages      to anon, authenticated;
grant select, insert, delete         on public.pulse_videos        to anon, authenticated;
grant select, insert, update         on public.pulse_safety        to anon, authenticated;
grant select, insert                 on public.pulse_safety_events to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Row level security: on for every table, then an explicit shared-workspace
--    policy. Anyone holding the app's public key may read and write; nobody
--    else can reach the tables at all.
-- ---------------------------------------------------------------------------
alter table public.pulse_tasks         enable row level security;
alter table public.pulse_messages      enable row level security;
alter table public.pulse_videos        enable row level security;
alter table public.pulse_safety        enable row level security;
alter table public.pulse_safety_events enable row level security;

drop policy if exists "pulse_tasks_read" on public.pulse_tasks;
create policy "pulse_tasks_read" on public.pulse_tasks
  for select to anon, authenticated using (true);

drop policy if exists "pulse_tasks_insert" on public.pulse_tasks;
create policy "pulse_tasks_insert" on public.pulse_tasks
  for insert to anon, authenticated with check (true);

drop policy if exists "pulse_tasks_update" on public.pulse_tasks;
create policy "pulse_tasks_update" on public.pulse_tasks
  for update to anon, authenticated using (true) with check (true);

drop policy if exists "pulse_tasks_delete" on public.pulse_tasks;
create policy "pulse_tasks_delete" on public.pulse_tasks
  for delete to anon, authenticated using (true);

drop policy if exists "pulse_messages_read" on public.pulse_messages;
create policy "pulse_messages_read" on public.pulse_messages
  for select to anon, authenticated using (true);

drop policy if exists "pulse_messages_insert" on public.pulse_messages;
create policy "pulse_messages_insert" on public.pulse_messages
  for insert to anon, authenticated with check (true);

drop policy if exists "pulse_messages_delete" on public.pulse_messages;
create policy "pulse_messages_delete" on public.pulse_messages
  for delete to anon, authenticated using (true);

drop policy if exists "pulse_videos_read" on public.pulse_videos;
create policy "pulse_videos_read" on public.pulse_videos
  for select to anon, authenticated using (true);

drop policy if exists "pulse_videos_insert" on public.pulse_videos;
create policy "pulse_videos_insert" on public.pulse_videos
  for insert to anon, authenticated with check (true);

drop policy if exists "pulse_videos_delete" on public.pulse_videos;
create policy "pulse_videos_delete" on public.pulse_videos
  for delete to anon, authenticated using (true);

drop policy if exists "pulse_safety_read" on public.pulse_safety;
create policy "pulse_safety_read" on public.pulse_safety
  for select to anon, authenticated using (true);

drop policy if exists "pulse_safety_insert" on public.pulse_safety;
create policy "pulse_safety_insert" on public.pulse_safety
  for insert to anon, authenticated with check (true);

drop policy if exists "pulse_safety_update" on public.pulse_safety;
create policy "pulse_safety_update" on public.pulse_safety
  for update to anon, authenticated using (true) with check (true);

drop policy if exists "pulse_safety_events_read" on public.pulse_safety_events;
create policy "pulse_safety_events_read" on public.pulse_safety_events
  for select to anon, authenticated using (true);

drop policy if exists "pulse_safety_events_insert" on public.pulse_safety_events;
create policy "pulse_safety_events_insert" on public.pulse_safety_events
  for insert to anon, authenticated with check (true);

-- ---------------------------------------------------------------------------
-- 10. Realtime: the app subscribes to postgres_changes on these tables, so a
--     change made on one device appears on the others without a refresh.
-- ---------------------------------------------------------------------------
do $$
begin
  alter publication supabase_realtime add table public.pulse_tasks;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.pulse_messages;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.pulse_videos;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.pulse_safety;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.pulse_safety_events;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- 11. The single shared safety row. Inserted only if it is not already there,
--     so an existing age profile / strike count is never overwritten.
-- ---------------------------------------------------------------------------
insert into public.pulse_safety (id, age_band, strikes, removed)
values ('shared', 'teen', 0, false)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 12. Verification: five rows, one per table, with the current row count.
-- ---------------------------------------------------------------------------
select 'pulse_tasks'         as table_name, count(*) as rows from public.pulse_tasks
union all
select 'pulse_messages',      count(*) from public.pulse_messages
union all
select 'pulse_videos',        count(*) from public.pulse_videos
union all
select 'pulse_safety',        count(*) from public.pulse_safety
union all
select 'pulse_safety_events', count(*) from public.pulse_safety_events;
