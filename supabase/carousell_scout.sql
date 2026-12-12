-- Carousell scout + seller removal requests (applied as migration carousell_scout_tables; cron job below applied separately)
-- scout_seen: Carousell URLs the scout already looked at (and why it did or didn't list them)
-- carousell_optout: sellers who asked to be removed - listings_optout blocks any new listing of theirs, from the scout or a site user
-- optout_requests: log of removal requests (rate limit: 40 an hour)
create table if not exists public.scout_seen (url text primary key, seen_at timestamptz not null default now(), verdict text);
create table if not exists public.carousell_optout (username text primary key, listing_url text, note text, requested_at timestamptz not null default now());
create table if not exists public.optout_requests (id bigserial primary key, at timestamptz not null default now(), link text, result text);
alter table public.scout_seen enable row level security;
alter table public.carousell_optout enable row level security;
alter table public.optout_requests enable row level security;
create or replace function private.carousell_optout_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'carousell' and exists (select 1 from public.carousell_optout where username = lower(ltrim(coalesce(new.source_name, ''), '@'))) then
    raise exception 'That Carousell seller has asked not to be listed here';
  end if;
  return new;
end $$;
drop trigger if exists listings_optout on public.listings;
create trigger listings_optout before insert on public.listings for each row execute function private.carousell_optout_guard();
-- every agent / importer / scout action pings the admin's Telegram bot; system accounts' bios aren't AI-scanned (agent_ping_everything migration)
-- cron: the scout runs every 3 hours at :23 (UTC)
-- select cron.schedule('carousell-scout', '23 */3 * * *', $c$ select net.http_post('https://<project>.supabase.co/functions/v1/scout', '{}'::jsonb,
--   headers := jsonb_build_object('Content-Type','application/json','x-run-token',(select token from private.run_tokens where note = 'cron claim check' limit 1)), timeout_milliseconds := 150000); $c$);
