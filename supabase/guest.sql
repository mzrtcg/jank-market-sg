-- Guest mode: while it's on, people can tap "Try as a guest" and get a throwaway Supabase anonymous account
-- (no email, nothing stored about them). Needs "Allow anonymous sign-ins" on in Supabase > Authentication > Sign In / Providers.
-- When guest mode is switched off, existing guests can still read but can't post new listings, offers or alerts.
create table if not exists public.site_settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
alter table public.site_settings enable row level security;
drop policy if exists "settings are public" on public.site_settings;
create policy "settings are public" on public.site_settings for select using (true);
drop policy if exists "admins change settings" on public.site_settings;
create policy "admins change settings" on public.site_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select on public.site_settings to anon, authenticated;
grant insert, update on public.site_settings to authenticated;
insert into public.site_settings (key, value) values ('guest_mode', 'false') on conflict (key) do nothing;

create or replace function public.guest_ok() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
      or coalesce((select value = 'true'::jsonb from public.site_settings where key = 'guest_mode'), false)
$$;
grant execute on function public.guest_ok() to anon, authenticated;

drop policy if exists "guests only while guest mode is on" on public.listings;
create policy "guests only while guest mode is on" on public.listings as restrictive for insert to authenticated with check (public.guest_ok());
drop policy if exists "guests only while guest mode is on" on public.offers;
create policy "guests only while guest mode is on" on public.offers as restrictive for insert to authenticated with check (public.guest_ok());
drop policy if exists "guests only while guest mode is on" on public.alerts;
create policy "guests only while guest mode is on" on public.alerts as restrictive for insert to authenticated with check (public.guest_ok());

-- activity log: say "guest" instead of "?" for accounts without an email
create or replace function private.log_auth_event() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('system', 'account', case when new.invited_at is not null then 'invited' when new.is_anonymous then 'guest' else 'signup' end,
            case when new.is_anonymous then 'New guest account' else 'New account: ' || coalesce(new.email, '?') end, jsonb_build_object('user_id', new.id));
  elsif old.last_sign_in_at is null and new.last_sign_in_at is not null and not coalesce(new.is_anonymous, false) then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('system', 'account', 'first_login', 'First login: ' || coalesce(new.email, '?'), jsonb_build_object('user_id', new.id));
  elsif tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('system', 'account', 'deleted', 'Account deleted: ' || coalesce(old.email, 'guest'), jsonb_build_object('user_id', new.id));
  end if;
  return null;
end $$;

-- admin: delete guest accounts (and everything they posted) in one go
create or replace function public.delete_guests() returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  delete from auth.users where is_anonymous; get diagnostics n = row_count; return n;
end $$;
revoke all on function public.delete_guests() from public, anon; grant execute on function public.delete_guests() to authenticated;
