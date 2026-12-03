-- Jank Market SG - AI moderation agent (run AFTER schema.sql)
-- Before running: replace YOUR-PROJECT-REF below, and after your first login add yourself as admin:
--   insert into public.admins(user_id) select id from auth.users where email = 'you@example.com';
-- Then deploy supabase/functions/agent-report and set the ANTHROPIC_API_KEY function secret.

create extension if not exists pg_net with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- admins
create table if not exists public.admins (user_id uuid primary key references auth.users(id) on delete cascade, added_at timestamptz not null default now());
alter table public.admins enable row level security;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = '' as
$$ select exists(select 1 from public.admins where user_id = (select auth.uid())) $$;
revoke all on function public.is_admin() from public, anon; grant execute on function public.is_admin() to authenticated;
drop policy if exists "admins see admins" on public.admins;
create policy "admins see admins" on public.admins for select to authenticated using ((select public.is_admin()));

-- moderation hold: only admins / the agent can set it; hidden from the public while true
alter table public.listings add column if not exists mod_hold boolean not null default false;
alter table public.listings add column if not exists mod_note text check (char_length(mod_note) <= 300);
create or replace function public.guard_mod_fields() returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role','') <> 'service_role' and not public.is_admin() then
    new.mod_hold := old.mod_hold; new.mod_note := old.mod_note;
  end if;
  return new;
end $$;
drop trigger if exists listings_guard_mod on public.listings;
create trigger listings_guard_mod before update on public.listings for each row execute function public.guard_mod_fields();
revoke execute on function public.guard_mod_fields() from public, anon, authenticated;

drop policy if exists "live listings are public" on public.listings;
create policy "live listings are public" on public.listings for select
  using ((status = 'active' and expires_at > now() and not mod_hold) or (select auth.uid()) = seller_id or (select public.is_admin()));
drop policy if exists "admins moderate listings" on public.listings;
create policy "admins moderate listings" on public.listings for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- reports get a lifecycle + the agent's verdict
alter table public.reports add column if not exists category text check (category in ('scam','fake','wrong_info','price','spam','duplicate','offensive','other'));
alter table public.reports add column if not exists status text not null default 'open' check (status in ('open','upheld','dismissed','needs_human'));
alter table public.reports add column if not exists agent_summary text;
alter table public.reports add column if not exists agent_confidence numeric(3,2);
alter table public.reports add column if not exists handled_at timestamptz;
alter table public.reports add column if not exists handled_by text;
drop policy if exists "admins read reports" on public.reports;
drop policy if exists "admins update reports" on public.reports;
create policy "admins read reports" on public.reports for select to authenticated using ((select public.is_admin()) or reporter_id = (select auth.uid()));
create policy "admins update reports" on public.reports for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- everything the agent (or an admin override) does is written here
create table if not exists public.agent_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null default 'agent',
  kind text not null,
  report_id bigint references public.reports(id) on delete set null,
  listing_id bigint,
  action text,
  confidence numeric(3,2),
  summary text,
  detail jsonb
);
create index if not exists agent_log_at_idx on public.agent_log (at desc);
alter table public.agent_log enable row level security;
drop policy if exists "admins read log" on public.agent_log;
create policy "admins read log" on public.agent_log for select to authenticated using ((select public.is_admin()));
drop policy if exists "admins write log" on public.agent_log;
create policy "admins write log" on public.agent_log for insert to authenticated with check ((select public.is_admin()));

-- agent settings (private): hook secret + on/off switches
create table if not exists private.agent_config (id int primary key default 1 check (id = 1), hook_secret text not null, enabled boolean not null default true, auto_act boolean not null default true);
insert into private.agent_config(hook_secret) values (encode(extensions.gen_random_bytes(24), 'hex')) on conflict do nothing;

-- new report -> call the agent
create or replace function private.notify_agent() returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.agent_config;
begin
  select * into c from private.agent_config where id = 1;
  if c.enabled then
    perform net.http_post(
      url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/agent-report',
      headers := jsonb_build_object('Content-Type','application/json','x-hook-secret', c.hook_secret),
      body := jsonb_build_object('report_id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists reports_agent on public.reports;
create trigger reports_agent after insert on public.reports for each row execute function private.notify_agent();

-- helpers for the function (service role only) and for the admin page
create or replace function public.agent_hook_ok(s text) returns boolean language sql stable security definer set search_path = '' as
$$ select exists(select 1 from private.agent_config where id = 1 and enabled and hook_secret = s) $$;
create or replace function public.agent_auto_act() returns boolean language sql stable security definer set search_path = '' as
$$ select coalesce((select auto_act from private.agent_config where id = 1), false) $$;
revoke all on function public.agent_hook_ok(text), public.agent_auto_act() from public, anon, authenticated;
grant execute on function public.agent_hook_ok(text), public.agent_auto_act() to service_role;

create or replace function public.agent_settings() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return (select jsonb_build_object('enabled', enabled, 'auto_act', auto_act) from private.agent_config where id = 1);
end $$;
create or replace function public.set_agent(p_enabled boolean, p_auto_act boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  update private.agent_config set enabled = p_enabled, auto_act = p_auto_act where id = 1;
  insert into public.agent_log(actor, kind, action, summary) values ('admin:' || (select auth.uid())::text, 'settings', 'set_agent',
    format('Agent %s, acting alone %s', case when p_enabled then 'on' else 'off' end, case when p_auto_act then 'on' else 'off' end));
  return public.agent_settings();
end $$;
revoke all on function public.agent_settings(), public.set_agent(boolean, boolean) from public, anon;
grant execute on function public.agent_settings(), public.set_agent(boolean, boolean) to authenticated;
