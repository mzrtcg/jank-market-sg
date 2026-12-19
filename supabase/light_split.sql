-- Light split (applied Dec 19 2026 as migration light_split_bot_log): agent detail goes to bot_log (owner reads it with /log or on the
-- control page); the owner's Telegram only gets one daily note plus urgent pings.
create table if not exists public.bot_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  biz text not null default 'shared' check (biz in ('market','bulk','shared')),
  agent text not null,
  level text not null default 'info' check (level in ('info','needs','urgent')),
  title text not null,
  body text
);
create index if not exists bot_log_at_idx on public.bot_log (at desc);
alter table public.bot_log enable row level security;
drop policy if exists owner_all on public.bot_log;
create policy owner_all on public.bot_log for all using (public.is_owner()) with check (public.is_owner());

-- Label every agent by business
update public.agents set dept = case
  when key in ('sourcing','valuation','finance','procurement','inventory','listing','fulfilment') then 'Janks bulk buying'
  when key in ('cardnames','tcg_prices','radar','watch','digest','ops') then 'Shared tools'
  else 'Janks Market SG' end;
update public.agents set name = 'Daily owner note', note = 'One short Telegram note each evening: what needs you in each business' where key = 'digest';

-- Numbers for the Market tab of the control room
create or replace function public.market_overview() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  return jsonb_build_object(
    'held', (select count(*) from public.listings where status = 'active' and mod_hold),
    'live', (select count(*) from public.listings where status = 'active'),
    'new_24h', (select count(*) from public.listings where created_at > now() - interval '24 hours'),
    'inbox', (select count(*) from public.import_inbox where status = 'new'),
    'reports', (select count(*) from public.reports where status = 'open'));
end $$;
revoke all on function public.market_overview() from public, anon;
grant execute on function public.market_overview() to authenticated;

-- Daily note runs after the agent health check (13:30 UTC), at 9:40 PM Singapore time
select cron.alter_job((select jobid from cron.job where jobname = 'tg-digest'), schedule := '40 13 * * *');

-- Lot sources (applied Dec 19 2026 as migration lot_sources): Carousell scout and the owner's /lot feed Sourcing too
alter table public.lots add column if not exists source text not null default 'telegram'
  check (source in ('telegram', 'carousell', 'facebook', 'manual'));
create unique index if not exists lots_ext_link_uq on public.lots (link) where source in ('carousell', 'facebook') and link is not null;
