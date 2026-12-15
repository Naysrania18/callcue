-- Run this ONCE in the Supabase SQL Editor if you already ran schema.sql before.
-- It makes CallCue free to use: no credits or payment are needed to start a session,
-- and it limits each account to 10 sessions per 24 hours to stop abuse.
-- New installs do not need this file, because schema.sql already has the change.

create or replace function public.start_session(p_user uuid)
returns json
language plpgsql
as $$
declare
  v_profile public.profiles;
  v_old record;
  v_kind text;
  v_minutes integer;
  v_session public.sessions;
begin
  perform 1 from public.profiles where id = p_user for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_profile');
  end if;

  -- Abuse protection: one account can start at most 10 sessions in any 24 hours.
  if (select count(*) from public.sessions where user_id = p_user and started_at > now() - interval '24 hours') >= 10 then
    return json_build_object('ok', false, 'error', 'daily_limit');
  end if;

  for v_old in select id from public.sessions where user_id = p_user and status = 'active' loop
    perform public.close_session(v_old.id);
  end loop;

  select * into v_profile from public.profiles where id = p_user;

  -- CallCue is free to use: every account can always start a session (60 minutes each).
  -- Sessions are still capped by time and by the transcription and answer limits.
  v_kind := 'free';
  v_minutes := 60;

  insert into public.sessions (user_id, kind, expires_at)
  values (p_user, v_kind, now() + make_interval(mins => v_minutes))
  returning * into v_session;

  return json_build_object('ok', true, 'session', row_to_json(v_session));
end;
$$;
