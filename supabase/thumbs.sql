-- Small copies of listing photos for the card grid: photos/thumbs/<original path>, 480 px wide JPEG, made by the
-- "thumbs" edge function. The originals are never changed. The site shows the small copy in the grid and falls back to
-- the original if a copy isn't there yet; the gallery and zoom still use the originals.
create table if not exists private.thumb_fail (name text primary key, at timestamptz not null default now(), err text);

-- what the function should do next: originals with no small copy yet (newest first), and small copies whose original is gone
create or replace function public.thumb_todo(n int default 2) returns table (name text, kind text)
language sql stable security definer set search_path = '' as $$
  (select o.name, 'make'::text from storage.objects o
    where o.bucket_id = 'photos' and o.name not like 'thumbs/%' and lower(o.name) ~ '\.(jpe?g|png)$'
      and not exists (select 1 from storage.objects t where t.bucket_id = 'photos' and t.name = 'thumbs/' || o.name)
      and not exists (select 1 from private.thumb_fail f where f.name = o.name)
    order by o.created_at desc limit n)
  union all
  (select t.name, 'drop'::text from storage.objects t
    where t.bucket_id = 'photos' and t.name like 'thumbs/%'
      and not exists (select 1 from storage.objects o where o.bucket_id = 'photos' and o.name = substr(t.name, 8))
    limit n) $$;
revoke all on function public.thumb_todo(int) from public, anon, authenticated;
grant execute on function public.thumb_todo(int) to service_role;

-- a photo the function couldn't read is skipped from then on (delete its row to try again)
create or replace function public.thumb_failed(nm text, e text) returns void
language sql security definer set search_path = '' as $$
  insert into private.thumb_fail (name, err) values (nm, e) on conflict (name) do update set at = now(), err = excluded.err $$;
revoke all on function public.thumb_failed(text, text) from public, anon, authenticated;
grant execute on function public.thumb_failed(text, text) to service_role;

-- every 5 minutes, only when there is something to do
select cron.unschedule('photo-thumbs') where exists (select 1 from cron.job where jobname = 'photo-thumbs');
select cron.schedule('photo-thumbs', '*/5 * * * *', $$
  select net.http_post(
    'https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/thumbs', '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-run-token', (select token from private.run_tokens where note = 'cron claim check' limit 1)),
    timeout_milliseconds := 60000)
  where exists (select 1 from public.thumb_todo(1));
$$);
