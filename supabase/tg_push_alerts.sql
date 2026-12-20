-- Telegram delivery for alerts and offers (applied as migration tg_push_alerts)
alter table public.tg_identities add column if not exists muted boolean not null default false;
alter table public.tg_identities add column if not exists digest boolean not null default true;
alter table public.notifications add column if not exists tg_sent_at timestamptz;
create or replace function private.tg_push() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind in ('alert','offer') and exists (select 1 from public.tg_identities i where i.user_id = new.user_id and not i.muted) then
    begin
      perform net.http_post(url := 'https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/tgpublic?notify=' || new.id::text,
        headers := jsonb_build_object('x-hook-secret', (select hook_secret from private.agent_config where id = 1), 'content-type', 'application/json'),
        body := '{}'::jsonb, timeout_milliseconds := 15000);
    exception when others then null;
    end;
  end if;
  return null;
end $$;
drop trigger if exists notifications_tg_push on public.notifications;
create trigger notifications_tg_push after insert on public.notifications for each row execute function private.tg_push();
-- weekly note: pg_cron job 'tg-weekly-digest' (Sat 10:03 SGT) calls tgpublic?digest=1 with the hook secret
