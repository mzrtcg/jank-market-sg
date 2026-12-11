-- Every agent action (moderator or importer) pings the admin's Telegram bot via tgbot?notify=1.
-- Skipped: moderator pauses / "needs you" (agent-scan already sends those itself) and importer runs where nothing happened.
create or replace function private.agent_ping() returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.agent_config;
begin
  if new.actor not in ('agent', 'importer') then return null; end if;
  if new.actor = 'agent' and new.kind in ('listing', 'profile') and new.action is distinct from 'approve' then return null; end if;
  if new.action = 'import_run' and not (
       coalesce((select sum((v->>'added')::int) from jsonb_each(new.detail->'report') e(k, v)), 0) > 0
    or coalesce((new.detail #>> '{claims,sold}')::int, 0) > 0
    or exists (select 1 from jsonb_each(new.detail->'report') e(k, v) where v ? 'note')) then return null; end if;
  select * into c from private.agent_config where id = 1;
  perform net.http_post(url := c.base_url || '/functions/v1/tgbot?notify=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', c.hook_secret),
    body := jsonb_build_object('id', new.id));
  return null;
end $$;
drop trigger if exists agent_log_ping on public.agent_log;
create trigger agent_log_ping after insert on public.agent_log for each row execute function private.agent_ping();
