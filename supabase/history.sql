-- Already applied to your Supabase project on 2026-12-05 (migration "user_data_history_and_triggers").
-- Kept here so the repo documents it. Safe to re-run.
create table if not exists public.user_data_history (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  json text not null,
  rev bigint,
  src_updated_at timestamptz,
  saved_at timestamptz not null default now(),
  reason text not null
);
create index if not exists user_data_history_user_saved_idx on public.user_data_history (user_id, saved_at desc);
alter table public.user_data_history enable row level security;
revoke all on table public.user_data_history from anon, authenticated;
grant select on table public.user_data_history to authenticated;
drop policy if exists "owner reads own history" on public.user_data_history;
create policy "owner reads own history" on public.user_data_history for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.user_data_snapshot() returns trigger language plpgsql security definer set search_path = '' as $$
declare why text := null; last_saved timestamptz;
begin
  if tg_op = 'DELETE' then why := 'delete';
  elsif new.json is distinct from old.json then
    if new.rev < old.rev then why := 'rev_went_backward';
    elsif length(new.json) < length(old.json) * 0.9 then why := 'shrink';
    else
      select max(saved_at) into last_saved from public.user_data_history where user_id = old.user_id;
      if last_saved is null or last_saved < now() - interval '1 minute' then why := 'periodic'; end if;
    end if;
  end if;
  if why is not null then
    insert into public.user_data_history (user_id, json, rev, src_updated_at, reason) values (old.user_id, old.json, old.rev, old.updated_at, why);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  new.updated_at := now();
  return new;
end; $$;
revoke all on function public.user_data_snapshot() from public, anon, authenticated;
drop trigger if exists user_data_snapshot_trg on public.user_data;
create trigger user_data_snapshot_trg before update or delete on public.user_data for each row execute function public.user_data_snapshot();
