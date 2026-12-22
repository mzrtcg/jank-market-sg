-- Claim checker for listings imported from Telegram claim channels.
-- tgsync?check=1 re-reads each imported post and its comments:
--   * post edited to SOLD / $OLD / claimed, or deleted        -> sold
--   * a "claim" comment answered with "yours" / "confirmed"... -> sold
--   * a "claim" comment with no answer yet                     -> claim pending (badge on the listing)
-- pg_cron runs it every 20 minutes with a run token that only lives in the database.

alter table public.import_inbox add column if not exists claim_state text, add column if not exists claim_note text, add column if not exists checked_at timestamptz;
alter table public.import_inbox drop constraint if exists import_inbox_status_check;
alter table public.import_inbox add constraint import_inbox_status_check check (status in ('new', 'published', 'skipped', 'sold'));
alter table public.listings add column if not exists claim_state text, add column if not exists source_checked_at timestamptz;

create extension if not exists pg_cron;

-- a long-lived token for the scheduled run (never leaves the database)
insert into private.run_tokens (token, note, expires_at)
select encode(extensions.gen_random_bytes(24), 'hex'), 'cron claim check', now() + interval '10 years'
where not exists (select 1 from private.run_tokens where note = 'cron claim check');

select cron.unschedule('tg-claim-check') where exists (select 1 from cron.job where jobname = 'tg-claim-check');
select cron.schedule('tg-claim-check', '*/20 * * * *', $$
  select net.http_post(
    'https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/tgsync?check=1', '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-run-token', (select token from private.run_tokens where note = 'cron claim check' limit 1)),
    timeout_milliseconds := 140000);
$$);

-- When a claim-button bot shows a card as fully claimed; about 8 hours later, if not released, it counts as sold (tgsync).
alter table public.import_inbox add column if not exists held_since timestamptz;
alter table public.listings add column if not exists held_since timestamptz;
