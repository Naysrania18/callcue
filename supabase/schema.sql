-- CallCue database. Run once in the Supabase SQL editor.
-- Only the server (service key) can read or change anything. Browsers have no direct access.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  cv text not null default '' check (char_length(cv) <= 20000),
  job_description text not null default '' check (char_length(job_description) <= 20000),
  free_interview_used boolean not null default false,
  credits integer not null default 0 check (credits >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('free', 'paid')),
  status text not null default 'active' check (status in ('active', 'ended')),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  transcribe_count integer not null default 0,
  answer_count integer not null default 0,
  refunded boolean not null default false
);

create index if not exists sessions_user_status_idx on public.sessions (user_id, status);

create table if not exists public.purchases (
  order_id text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  credits integer not null check (credits > 0),
  amount_cents integer not null default 0,
  currency text not null default '',
  status text not null default 'paid' check (status in ('paid', 'refunded')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.sessions enable row level security;
alter table public.purchases enable row level security;
revoke all on public.profiles, public.sessions, public.purchases from anon, authenticated;

-- Returns the profile, creating it on first sign-in.
create or replace function public.get_or_create_profile(p_user uuid, p_email text)
returns public.profiles
language plpgsql
as $$
declare
  v_profile public.profiles;
begin
  insert into public.profiles (id, email)
  values (p_user, coalesce(p_email, ''))
  on conflict (id) do nothing;
  select * into v_profile from public.profiles where id = p_user;
  return v_profile;
end;
$$;

create or replace function public.update_profile(p_user uuid, p_cv text, p_job text)
returns public.profiles
language plpgsql
as $$
declare
  v_profile public.profiles;
begin
  update public.profiles
     set cv = left(coalesce(p_cv, ''), 20000),
         job_description = left(coalesce(p_job, ''), 20000),
         updated_at = now()
   where id = p_user
  returning * into v_profile;
  return v_profile;
end;
$$;

-- Ends a live session. If it produced no answers, the interview is given back.
create or replace function public.close_session(p_session uuid)
returns json
language plpgsql
as $$
declare
  v_session public.sessions;
begin
  update public.sessions
     set status = 'ended',
         ended_at = now(),
         refunded = (answer_count = 0)
   where id = p_session and status = 'active'
  returning * into v_session;

  if not found then
    return json_build_object('ok', true, 'refunded', false);
  end if;

  if v_session.refunded then
    if v_session.kind = 'free' then
      update public.profiles set free_interview_used = false, updated_at = now() where id = v_session.user_id;
    else
      update public.profiles set credits = credits + 1, updated_at = now() where id = v_session.user_id;
    end if;
  end if;

  return json_build_object('ok', true, 'refunded', v_session.refunded);
end;
$$;

-- Starts an interview. CallCue is free to use, so no credit is needed.
-- Any other live session for the same user is closed, so one account runs on one device at a time.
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

-- Checks a session before each transcription or answer and counts the use.
create or replace function public.use_session(p_user uuid, p_session uuid, p_kind text)
returns json
language plpgsql
as $$
declare
  v_session public.sessions;
  v_profile public.profiles;
begin
  select * into v_session from public.sessions where id = p_session and user_id = p_user for update;
  if not found then
    return json_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_session.status <> 'active' then
    return json_build_object('ok', false, 'error', 'ended');
  end if;
  if now() > v_session.expires_at then
    perform public.close_session(v_session.id);
    return json_build_object('ok', false, 'error', 'expired');
  end if;

  if p_kind = 'transcribe' then
    if v_session.transcribe_count >= 400 then
      return json_build_object('ok', false, 'error', 'limit');
    end if;
    update public.sessions set transcribe_count = transcribe_count + 1 where id = p_session;
    return json_build_object('ok', true);
  elsif p_kind = 'answer' then
    if v_session.answer_count >= 150 then
      return json_build_object('ok', false, 'error', 'limit');
    end if;
    update public.sessions set answer_count = answer_count + 1 where id = p_session;
    select * into v_profile from public.profiles where id = p_user;
    return json_build_object('ok', true, 'cv', v_profile.cv, 'job_description', v_profile.job_description);
  end if;

  return json_build_object('ok', false, 'error', 'bad_kind');
end;
$$;

create or replace function public.end_session(p_user uuid, p_session uuid)
returns json
language plpgsql
as $$
begin
  perform 1 from public.sessions where id = p_session and user_id = p_user;
  if not found then
    return json_build_object('ok', false, 'error', 'not_found');
  end if;
  return public.close_session(p_session);
end;
$$;

-- Adds paid interviews once per order, even if the payment webhook arrives twice.
create or replace function public.add_purchase(p_order text, p_user uuid, p_credits integer, p_amount integer, p_currency text)
returns json
language plpgsql
as $$
begin
  perform 1 from public.profiles where id = p_user;
  if not found then
    return json_build_object('ok', false, 'error', 'no_profile');
  end if;

  insert into public.purchases (order_id, user_id, credits, amount_cents, currency)
  values (p_order, p_user, p_credits, coalesce(p_amount, 0), coalesce(p_currency, ''))
  on conflict (order_id) do nothing;

  if not found then
    return json_build_object('ok', true, 'duplicate', true);
  end if;

  update public.profiles set credits = credits + p_credits, updated_at = now() where id = p_user;
  return json_build_object('ok', true, 'duplicate', false);
end;
$$;

create or replace function public.refund_purchase(p_order text)
returns json
language plpgsql
as $$
declare
  v_purchase public.purchases;
begin
  update public.purchases set status = 'refunded'
   where order_id = p_order and status = 'paid'
  returning * into v_purchase;

  if not found then
    return json_build_object('ok', true, 'changed', false);
  end if;

  update public.profiles
     set credits = greatest(credits - v_purchase.credits, 0), updated_at = now()
   where id = v_purchase.user_id;
  return json_build_object('ok', true, 'changed', true);
end;
$$;

-- Supabase exposes functions to browsers by default. Lock every one down to the server only.
revoke execute on function public.get_or_create_profile(uuid, text) from public, anon, authenticated;
revoke execute on function public.update_profile(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.close_session(uuid) from public, anon, authenticated;
revoke execute on function public.start_session(uuid) from public, anon, authenticated;
revoke execute on function public.use_session(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.end_session(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.add_purchase(text, uuid, integer, integer, text) from public, anon, authenticated;
revoke execute on function public.refund_purchase(text) from public, anon, authenticated;

grant execute on function public.get_or_create_profile(uuid, text) to service_role;
grant execute on function public.update_profile(uuid, text, text) to service_role;
grant execute on function public.close_session(uuid) to service_role;
grant execute on function public.start_session(uuid) to service_role;
grant execute on function public.use_session(uuid, uuid, text) to service_role;
grant execute on function public.end_session(uuid, uuid) to service_role;
grant execute on function public.add_purchase(text, uuid, integer, integer, text) to service_role;
grant execute on function public.refund_purchase(text) to service_role;
