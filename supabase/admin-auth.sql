-- Profarb admin sign-in storage: server-side sessions and login rate limits.
--
-- Run this once in the Supabase dashboard → SQL Editor (it is safe to run again).
-- The site calls only the five public.admin_auth_* functions below, through the REST API,
-- with the service-role key, from Vercel functions (api/_admin.js). Nothing here is reachable
-- with the anon/publishable key or by signed-in Supabase users:
--   - the tables live in the private schema admin_auth, which the REST API does not expose,
--     have Row Level Security on with no policies, and no role is granted access to them;
--   - the functions run as their owner (SECURITY DEFINER, empty search_path) and only
--     service_role may execute them.

-- ---------- private schema and tables ----------

create schema if not exists admin_auth;
revoke all on schema admin_auth from public, anon, authenticated, service_role;

create table if not exists admin_auth.sessions (
  -- SHA-256 (hex) of the random session id in the cookie; the id itself is never stored
  token_hash     text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  username       text not null check (char_length(username) between 1 and 100),
  -- changes when ADMIN_USERNAME or ADMIN_PASSWORD_HASH changes, which ends old sessions
  credential_tag text not null check (credential_tag ~ '^[0-9a-f]{32}$'),
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null
);
create index if not exists sessions_expires_at_idx on admin_auth.sessions (expires_at);

create table if not exists admin_auth.login_attempts (
  -- 'ip:' + SHA-256 (hex) of the client address, or 'all' for every address together
  key      text primary key check (key ~ '^(ip:[0-9a-f]{64}|all)$'),
  attempts integer not null check (attempts > 0),
  reset_at timestamptz not null
);
create index if not exists login_attempts_reset_at_idx on admin_auth.login_attempts (reset_at);

alter table admin_auth.sessions enable row level security;
alter table admin_auth.login_attempts enable row level security;
revoke all on table admin_auth.sessions, admin_auth.login_attempts from public, anon, authenticated, service_role;

-- ---------- functions (the only way in) ----------

create or replace function public.admin_auth_session_create(
  p_token_hash text, p_username text, p_credential_tag text, p_idle_seconds integer
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_idle_seconds is null or p_idle_seconds not between 60 and 86400 then
    raise exception 'invalid idle time';
  end if;
  -- housekeeping: drop sessions that have ended
  delete from admin_auth.sessions where expires_at <= now();
  insert into admin_auth.sessions (token_hash, username, credential_tag, expires_at)
  values (p_token_hash, p_username, p_credential_tag, now() + make_interval(secs => p_idle_seconds));
end $$;

-- Returns {username, credential_tag} for a live session and extends its idle time (never past
-- p_max_age_seconds after it was created); returns null and deletes the row otherwise.
create or replace function public.admin_auth_session_touch(
  p_token_hash text, p_idle_seconds integer, p_max_age_seconds integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s admin_auth.sessions;
begin
  if p_idle_seconds is null or p_idle_seconds not between 60 and 86400
     or p_max_age_seconds is null or p_max_age_seconds not between 60 and 604800 then
    raise exception 'invalid session lifetime';
  end if;
  update admin_auth.sessions
     set expires_at = least(now() + make_interval(secs => p_idle_seconds),
                            created_at + make_interval(secs => p_max_age_seconds))
   where token_hash = p_token_hash
     and expires_at > now()
     and created_at > now() - make_interval(secs => p_max_age_seconds)
  returning * into s;
  if not found then
    delete from admin_auth.sessions where token_hash = p_token_hash;
    return null;
  end if;
  return jsonb_build_object('username', s.username, 'credential_tag', s.credential_tag);
end $$;

create or replace function public.admin_auth_session_delete(p_token_hash text) returns void
language sql security definer set search_path = '' as $$
  delete from admin_auth.sessions where token_hash = p_token_hash;
$$;

-- Counts one login attempt for the key, atomically, in a fixed window that starts with the
-- first attempt. Returns {attempts, retry_after} (seconds until the window ends).
create or replace function public.admin_auth_login_attempt(p_key text, p_window_seconds integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r admin_auth.login_attempts;
begin
  if p_window_seconds is null or p_window_seconds not between 1 and 86400 then
    raise exception 'invalid window';
  end if;
  -- housekeeping: drop windows that have ended
  delete from admin_auth.login_attempts where reset_at <= now() and key <> p_key;
  insert into admin_auth.login_attempts as a (key, attempts, reset_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update set
    attempts = case when a.reset_at <= now() then 1 else a.attempts + 1 end,
    reset_at = case when a.reset_at <= now() then excluded.reset_at else a.reset_at end
  returning * into r;
  return jsonb_build_object(
    'attempts', r.attempts,
    'retry_after', greatest(1, ceil(extract(epoch from (r.reset_at - now()))))::integer
  );
end $$;

create or replace function public.admin_auth_login_attempts_clear(p_key text) returns void
language sql security definer set search_path = '' as $$
  delete from admin_auth.login_attempts where key = p_key;
$$;

-- Supabase grants EXECUTE on new public functions to anon and authenticated by default: take
-- it away, and allow only service_role (the key used by the Vercel functions).
revoke all on function public.admin_auth_session_create(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_auth_session_touch(text, integer, integer) from public, anon, authenticated;
revoke all on function public.admin_auth_session_delete(text) from public, anon, authenticated;
revoke all on function public.admin_auth_login_attempt(text, integer) from public, anon, authenticated;
revoke all on function public.admin_auth_login_attempts_clear(text) from public, anon, authenticated;
grant execute on function public.admin_auth_session_create(text, text, text, integer) to service_role;
grant execute on function public.admin_auth_session_touch(text, integer, integer) to service_role;
grant execute on function public.admin_auth_session_delete(text) to service_role;
grant execute on function public.admin_auth_login_attempt(text, integer) to service_role;
grant execute on function public.admin_auth_login_attempts_clear(text) to service_role;
