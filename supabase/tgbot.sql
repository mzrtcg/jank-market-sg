-- Admin Telegram bot (functions/tgbot): /stats, /yesterday, /week, /month + one owner note every evening (schedule now 9:40 pm SGT, set in light_split.sql).
-- One-time: POST functions/v1/tgbot?setup=1 with a run token to point the bot's webhook at the function.
select cron.unschedule('tg-digest') where exists (select 1 from cron.job where jobname = 'tg-digest');
select cron.schedule('tg-digest', '7 13 * * *', $$
  select net.http_post('https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/tgbot?digest=1', '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-run-token', (select token from private.run_tokens where note = 'cron claim check' limit 1)),
    timeout_milliseconds := 60000);
$$);
