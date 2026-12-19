-- Applied to Supabase on 19 Dec 2026 as migration "valuation_inventory_duties".
-- New lot states: declined (Valuation turned it down), bought / sold (follows the stock row made with "record as bought").
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.lots'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%status%' loop
    execute format('alter table public.lots drop constraint %I', c);
  end loop;
end $$;
alter table public.lots add constraint lots_status_check check (status in ('new','valued','proposed','skipped','declined','bought','sold'));

-- Inventory: a lot follows its stock row (bought, then sold)
create or replace function private.stock_to_lot() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.lot_id is not null then
    update public.lots set status = case when new.status = 'sold' then 'sold' else 'bought' end where id = new.lot_id;
  end if;
  return new;
end $$;
drop trigger if exists stock_to_lot on public.stock;
create trigger stock_to_lot after insert or update of status on public.stock for each row execute function private.stock_to_lot();

-- Inventory: daily check of stock not yet sold; a lot unsold after 3 weeks is a note for the owner
create or replace function private.inventory_check() returns void language plpgsql security definer set search_path = '' as $$
declare n int; old int; tied numeric; body text;
begin
  select count(*), count(*) filter (where at < now() - interval '21 days'), coalesce(sum(cost), 0) into n, old, tied from public.stock where status <> 'sold';
  if n > 0 then
    select string_agg(format('• %s: %s, cost S$%s, %s days', name, status, cost, extract(day from now() - at)::int), E'\n' order by at) into body
      from (select * from public.stock where status <> 'sold' order by at limit 15) s;
    insert into public.bot_log (biz, agent, level, title, body) values ('bulk', 'inventory', case when old > 0 then 'needs' else 'info' end,
      case when old > 0 then format('Inventory: %s of %s lots unsold after 3 weeks', old, n) else format('Inventory: %s lot(s) in stock, S$%s tied up', n, tied) end, body);
  end if;
  update public.agents set wired = true, kind = 'free', cron_jobs = array['inventory-check'], status = 'idle', last_run = now(),
    last_summary = case when n = 0 then 'No stock yet' else format('%s in stock, S$%s tied up, %s over 3 weeks', n, tied, old) end,
    note = 'Tracks each lot you record as bought until it sells; flags lots unsold after 3 weeks', updated_at = now() where key = 'inventory';
end $$;
select cron.unschedule('inventory-check') where exists (select 1 from cron.job where jobname = 'inventory-check');
select cron.schedule('inventory-check', '20 13 * * *', 'select private.inventory_check()');

-- Valuation: once a week, re-value open lots from the last 30 days (new prices, counts or hit value may change the answer)
create or replace function private.revalue_open() returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.agent_bus (from_agent, to_agent, topic, payload)
    select 'system', 'valuation', 'lot', jsonb_build_object('lot', l.id, 'revalue', true) from public.lots l
    left join public.decisions d on d.id = l.decision_id
    where l.status in ('valued', 'proposed', 'declined') and l.at > now() - interval '30 days' and (d.id is null or d.status = 'pending');
  get diagnostics n = row_count;
  return n;
end $$;
select cron.unschedule('valuation-weekly') where exists (select 1 from cron.job where jobname = 'valuation-weekly');
select cron.schedule('valuation-weekly', '45 1 * * 1', 'select private.revalue_open()');
update public.agents set cron_jobs = array['valuation-weekly'], note = 'Values each lead, turns down clearly overpriced ones by itself, re-values open lots every Monday' where key = 'valuation';
