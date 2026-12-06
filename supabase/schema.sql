-- Main data table used by the app (matches the live project, 2026-12-06).
-- Run once in Supabase: Dashboard > SQL Editor. Then run history.sql and push.sql.
create table if not exists public.user_data (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  json       text   not null,            -- the whole app state, as text
  rev        bigint not null default 0,  -- compare-and-swap counter used by the app
  updated_at timestamptz not null default now()
);
alter table public.user_data enable row level security;

-- Each signed-in user can read, create and change only their own row. There is no DELETE policy on purpose.
create policy "own select" on public.user_data for select to authenticated using ((select auth.uid()) = user_id);
create policy "own insert" on public.user_data for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own update" on public.user_data for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Row security does not cover TRUNCATE/REFERENCES/TRIGGER, so remove them.
revoke truncate, references, trigger on public.user_data from anon, authenticated;

-- Live sync between devices (a polling timer in the app is the safety net).
alter publication supabase_realtime add table public.user_data;

-- NOTE: public.habit_state is the old table from the first version. The app no longer uses it.
