-- Research: full report Mondays and Thursdays from 8 PM Singapore time, free competitor price check daily.
-- Replaces the old daily evening run (research-daily). The Sunday research-weekly job stays.
select cron.unschedule(jobname) from cron.job where jobname in ('research-daily', 'research-watch', 'research-deep-gather', 'research-deep-competitors', 'research-deep-report');

select cron.schedule('research-deep-gather', '0 12 * * 1,4', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research-deep?stage=' || s, headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000) from unnest(array['openings','keywords','marketing']) as s$$);
select cron.schedule('research-deep-competitors', '4 12 * * 1,4', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research-deep?stage=competitors', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);
select cron.schedule('research-deep-report', '8 12 * * 1,4', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research-deep?stage=report', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);
select cron.schedule('research-watch', '45 12 * * *', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research-deep?stage=watch', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);

update public.agents set cron_jobs = array['research-deep-gather','research-deep-competitors','research-deep-report','research-watch','research-weekly'],
  est_cost = 'about US$3/month',
  note = 'Mondays and Thursdays: competitors, openings, post drafts and keywords. Daily: free competitor price check. Sundays: popular artists and Pokémon, your collection and cheap listings',
  updated_at = now() where key = 'research';

-- Demand and price suggestions, a few minutes after the report.
select cron.schedule('research-deep-prices', '12 12 * * 1,4', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research-prices', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);
update public.agents set cron_jobs = array['research-deep-gather','research-deep-competitors','research-deep-report','research-deep-prices','research-watch','research-weekly'],
  note = 'Mondays and Thursdays: competitors, openings, post drafts, keywords, demand and price suggestions. Daily: free competitor price check. Sundays: popular artists and Pokémon, your collection and cheap listings'
  where key = 'research';
