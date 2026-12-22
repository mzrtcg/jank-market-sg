-- Daily Research and Growth/SEO runs (Dec 2026). Applied as migration `daily_agents`.
-- What the Research agent found each day (?mode=market), so it only reports new things.
create table if not exists public.market_findings (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  focus text, biz text, title text not null, detail text, action text, url text
);
alter table public.market_findings enable row level security;  -- no policies: service role only

-- Every page the SEO agent has seen in the sitemap, with what the last check of it found.
create table if not exists public.seo_pages (
  url text primary key,
  first_seen timestamptz not null default now(),
  checked_at timestamptz,
  gone_at timestamptz,
  status int,
  title text,
  description text,
  issues text[] not null default '{}'
);
alter table public.seo_pages enable row level security;  -- no policies: service role only

-- 8:45 PM Singapore: daily market research. 8:50 PM: daily page check. Both ahead of the 9:40 PM evening note.
select cron.unschedule('research-daily') where exists (select 1 from cron.job where jobname = 'research-daily');
select cron.schedule('research-daily', '45 12 * * *', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research?mode=market', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);
select cron.unschedule('growth-audit') where exists (select 1 from cron.job where jobname = 'growth-audit');
select cron.schedule('growth-audit', '50 12 * * *', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/growth', headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',(select hook_secret from private.agent_config where id=1)), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);

update public.agents set cron_jobs = array['research-daily','research-weekly'], est_cost = 'about US$1.50/month',
  note = 'Daily: competitors, niches, marketing and search ideas. Sundays: popular artists and Pokémon, your collection and cheap listings', updated_at = now() where key = 'research';
update public.agents set note = 'Daily: checks new and older pages are fit for Google to index, and reports what changed', updated_at = now() where key = 'growth';
