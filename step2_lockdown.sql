-- STEP 2. Run this ONLY after the new index.html and sw.js are deployed,
-- and background reminders were switched off and on once on every device.
-- Effect: only the signed-in owner can register, change or read their devices. The public key alone can no longer call these.
create or replace function public.register_device(p_device text, p_sub jsonb)
returns void language plpgsql security definer set search_path = 'public' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in required'; end if;
  if p_device is null or length(p_device) > 100 then raise exception 'bad device id'; end if;
  insert into public.push_subs(device_id, sub, user_id) values (p_device, p_sub, uid)
  on conflict (device_id) do update set sub = excluded.sub, updated_at = now(), user_id = excluded.user_id
    where public.push_subs.user_id is null or public.push_subs.user_id = uid;
end $$;

create or replace function public.unregister_device(p_device text)
returns void language plpgsql security definer set search_path = 'public' as $$
begin
  if auth.uid() is null then raise exception 'sign in required'; end if;
  delete from public.push_subs where device_id = p_device and user_id = auth.uid();
end $$;

create or replace function public.sync_events(p_device text, p_events jsonb)
returns integer language plpgsql security definer set search_path = 'public' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in required'; end if;
  if not exists (select 1 from public.push_subs where device_id = p_device and user_id = uid) then return 0; end if;
  if jsonb_typeof(p_events) <> 'array' then raise exception 'events must be an array'; end if;
  if jsonb_array_length(p_events) > 500 then raise exception 'too many events'; end if;
  delete from public.push_events where user_id = uid and not sent and fire_at > now();
  insert into public.push_events (device_id, user_id, fire_at, title, body, tag, silent, actions, data)
  select s.device_id, uid, to_timestamp((e->>'at')::bigint / 1000.0), left(e->>'title', 200), left(e->>'body', 500),
         left(e->>'tag', 120), coalesce((e->>'silent')::boolean, false),
         case when jsonb_typeof(e->'actions') = 'array'  then e->'actions' end,
         case when jsonb_typeof(e->'data')    = 'object' then e->'data'    end
  from public.push_subs s cross join jsonb_array_elements(p_events) e
  where s.user_id = uid and to_timestamp((e->>'at')::bigint / 1000.0) > now();
  return jsonb_array_length(p_events);
end $$;

create or replace function public.bg_status(p_device text)
returns jsonb language plpgsql security definer set search_path = 'public' as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not exists (select 1 from public.push_subs where device_id = p_device and user_id = uid) then
    raise exception 'not allowed';
  end if;
  return jsonb_build_object(
   'pending',(select count(*) from public.push_events where device_id=p_device and not sent and fire_at>now()),
   'overdue',(select count(*) from public.push_events where device_id=p_device and not sent and fire_at<=now()),
   'sent_recent',(select count(*) from public.push_events where device_id=p_device and sent and fire_at>now()-interval '15 minutes'),
   'cron_job',(select count(*) from cron.job where jobname='send-push'),
   'cron_last',(select jsonb_build_object('status',status,'msg',left(return_message,120)) from cron.job_run_details order by start_time desc limit 1),
   'http_last',(select jsonb_build_object('code',status_code,'body',left(content::text,160)) from net._http_response order by created desc limit 1));
end $$;

revoke execute on function public.register_device(text,jsonb), public.unregister_device(text), public.sync_events(text,jsonb), public.bg_status(text) from public, anon;
grant  execute on function public.register_device(text,jsonb), public.unregister_device(text), public.sync_events(text,jsonb), public.bg_status(text) to authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- Also redeploy the send-due function with REQUIRE_USER_FOR_TEST = true (see supabase/functions/send-due/index.ts).
