-- Only the Edge Function can read credentials or acquire a per-user sync lease.
begin;
create table if not exists public.calendar_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  encrypted_token text,
  zone text not null default 'Asia/Singapore',
  reminders integer[] not null default '{1440,30}',
  oauth_state uuid,
  verifier text,
  expires_at timestamptz,
  last_sync timestamptz,
  lease uuid,
  busy_until timestamptz not null default '-infinity'
);
alter table public.calendar_connections enable row level security;
revoke all on public.calendar_connections from public, anon, authenticated;
grant select, insert, update, delete on public.calendar_connections to service_role;
commit;
