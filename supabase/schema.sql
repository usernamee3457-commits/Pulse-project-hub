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
