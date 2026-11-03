-- CallCue: Chrome extension sign-in. Run this once in the Supabase SQL editor, after schema.sql.

create table if not exists public.extension_tokens (
  token_hash text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);

create index if not exists extension_tokens_user_idx on public.extension_tokens (user_id, created_at desc);
alter table public.extension_tokens enable row level security;
revoke all on public.extension_tokens from anon, authenticated;

-- Saves a new extension token (only its hash). Keeps the 5 newest per user.
create or replace function public.create_extension_token(p_user uuid, p_hash text)
returns json
language plpgsql
as $$
begin
  insert into public.extension_tokens (token_hash, user_id) values (p_hash, p_user);
  delete from public.extension_tokens
   where user_id = p_user
     and token_hash not in (
       select token_hash from public.extension_tokens
        where user_id = p_user
        order by created_at desc
        limit 5
     );
  return json_build_object('ok', true);
end;
$$;

-- Finds the user for an extension token. Tokens unused for 90 days stop working.
create or replace function public.get_extension_user(p_hash text)
returns json
language plpgsql
as $$
declare
  v_user uuid;
  v_email text;
begin
  update public.extension_tokens
     set last_used_at = now()
   where token_hash = p_hash
     and last_used_at > now() - interval '90 days'
  returning user_id into v_user;

  if not found then
    return json_build_object('ok', false);
  end if;

  select email into v_email from public.profiles where id = v_user;
  return json_build_object('ok', true, 'user_id', v_user, 'email', coalesce(v_email, ''));
end;
$$;

create or replace function public.revoke_extension_token(p_hash text)
returns json
language plpgsql
as $$
begin
  delete from public.extension_tokens where token_hash = p_hash;
  return json_build_object('ok', true);
end;
$$;

revoke execute on function public.create_extension_token(uuid, text) from public, anon, authenticated;
revoke execute on function public.get_extension_user(text) from public, anon, authenticated;
revoke execute on function public.revoke_extension_token(text) from public, anon, authenticated;
grant execute on function public.create_extension_token(uuid, text) to service_role;
grant execute on function public.get_extension_user(text) to service_role;
grant execute on function public.revoke_extension_token(text) to service_role;
