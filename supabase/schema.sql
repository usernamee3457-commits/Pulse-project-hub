-- Pulse Project Hub schema
-- Run this once in the Supabase SQL editor (or via `supabase db push`).
-- The hub has no sign-in, so the public anon role reads and writes these tables.

create extension if not exists pgcrypto;

create table if not exists public.pulse_tasks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner text not null default 'Unassigned',
  due_date date,
  priority text not null default 'Medium' check (priority in ('High', 'Medium', 'Low')),
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.pulse_messages (
  id uuid primary key default gen_random_uuid(),
  author text not null default 'Guest',
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.pulse_videos (
  id uuid primary key default gen_random_uuid(),
  url text not null,
  created_at timestamptz not null default now()
);

create index if not exists pulse_tasks_created_idx on public.pulse_tasks (created_at);
create index if not exists pulse_messages_created_idx on public.pulse_messages (created_at);
create index if not exists pulse_videos_created_idx on public.pulse_videos (created_at);

alter table public.pulse_tasks enable row level security;
alter table public.pulse_messages enable row level security;
alter table public.pulse_videos enable row level security;

-- Shared workspace: anyone holding the public key may read and write.
drop policy if exists "pulse_tasks_read" on public.pulse_tasks;
create policy "pulse_tasks_read" on public.pulse_tasks for select to anon, authenticated using (true);
drop policy if exists "pulse_tasks_write" on public.pulse_tasks;
create policy "pulse_tasks_write" on public.pulse_tasks for insert to anon, authenticated with check (true);
drop policy if exists "pulse_tasks_update" on public.pulse_tasks;
create policy "pulse_tasks_update" on public.pulse_tasks for update to anon, authenticated using (true) with check (true);
drop policy if exists "pulse_tasks_delete" on public.pulse_tasks;
create policy "pulse_tasks_delete" on public.pulse_tasks for delete to anon, authenticated using (true);

drop policy if exists "pulse_messages_read" on public.pulse_messages;
create policy "pulse_messages_read" on public.pulse_messages for select to anon, authenticated using (true);
drop policy if exists "pulse_messages_write" on public.pulse_messages;
create policy "pulse_messages_write" on public.pulse_messages for insert to anon, authenticated with check (true);
drop policy if exists "pulse_messages_delete" on public.pulse_messages;
create policy "pulse_messages_delete" on public.pulse_messages for delete to anon, authenticated using (true);

drop policy if exists "pulse_videos_read" on public.pulse_videos;
create policy "pulse_videos_read" on public.pulse_videos for select to anon, authenticated using (true);
drop policy if exists "pulse_videos_write" on public.pulse_videos;
create policy "pulse_videos_write" on public.pulse_videos for insert to anon, authenticated with check (true);
drop policy if exists "pulse_videos_delete" on public.pulse_videos;
create policy "pulse_videos_delete" on public.pulse_videos for delete to anon, authenticated using (true);

-- Live updates for everyone viewing the hub.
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

-- --------------------------------------------------------------------------
-- Guardian safety settings, shared by every device that opens the hub.
-- One row (id = 'shared') holds the age profile and the strike escalation, so
-- a guardian's decision follows the user instead of one browser.
-- --------------------------------------------------------------------------
create table if not exists public.pulse_safety (
  id text primary key,
  age_band text not null default 'teen' check (age_band in ('kid', 'teen', 'adult')),
  strikes integer not null default 0 check (strikes >= 0),
  blocked_until timestamptz,
  removed boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Review log: one row per blocked message or link.
create table if not exists public.pulse_safety_events (
  id uuid primary key default gen_random_uuid(),
  reason text not null default 'inappropriate content',
  surface text not null default 'chat',
  created_at timestamptz not null default now()
);

create index if not exists pulse_safety_events_created_idx
  on public.pulse_safety_events (created_at desc);

alter table public.pulse_safety enable row level security;
alter table public.pulse_safety_events enable row level security;

drop policy if exists "pulse_safety_read" on public.pulse_safety;
create policy "pulse_safety_read" on public.pulse_safety for select to anon, authenticated using (true);
drop policy if exists "pulse_safety_write" on public.pulse_safety;
create policy "pulse_safety_write" on public.pulse_safety for insert to anon, authenticated with check (true);
drop policy if exists "pulse_safety_update" on public.pulse_safety;
create policy "pulse_safety_update" on public.pulse_safety for update to anon, authenticated using (true) with check (true);

drop policy if exists "pulse_safety_events_read" on public.pulse_safety_events;
create policy "pulse_safety_events_read" on public.pulse_safety_events for select to anon, authenticated using (true);
drop policy if exists "pulse_safety_events_write" on public.pulse_safety_events;
create policy "pulse_safety_events_write" on public.pulse_safety_events for insert to anon, authenticated with check (true);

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
