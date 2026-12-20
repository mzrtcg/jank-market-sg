-- Applied 20 Dec 2026 as migration "queue_new_lots".
-- Lots that land in public.lots without going through Sourcing (the Facebook Marketplace scan inserts them directly) never reached
-- Valuation until the Monday re-value. Every 10 minutes this hands any such lot (status 'new', at least 2 minutes old, never sent
-- to Valuation) to Valuation over the bus; agenthub wakes Valuation within 5 minutes. When the lot has no card count yet and the
-- post states one ("810+ pcs", "1,000 cards"), that count is filled in first. Lots without a price or count are parked by Valuation
-- as "needs price / count", as before. Nothing here buys, pays or messages anyone.
create or replace function private.queue_new_lots() returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0; c text;
begin
  for r in select l.id, l.est_high, l.post_text from public.lots l
            where l.status = 'new' and l.at < now() - interval '2 minutes'
              and not exists (select 1 from public.agent_bus b where b.to_agent = 'valuation' and b.payload->>'lot' = l.id::text)
            order by l.id limit 20 loop
    if r.est_high is null and r.post_text is not null then
      c := substring(lower(r.post_text) from '(\d[\d,]{1,6})\s*\+?\s*(?:pcs|pieces|cards)');
      if c is not null and replace(c, ',', '')::int between 10 and 200000 then
        update public.lots set est_low = replace(c, ',', '')::int, est_high = replace(c, ',', '')::int where id = r.id;
      end if;
    end if;
    insert into public.agent_bus (from_agent, to_agent, topic, payload) values ('system', 'valuation', 'lot', jsonb_build_object('lot', r.id));
    n := n + 1;
  end loop;
  return n;
end $$;
select cron.unschedule('lots-to-valuation') where exists (select 1 from cron.job where jobname = 'lots-to-valuation');
select cron.schedule('lots-to-valuation', '*/10 * * * *', 'select private.queue_new_lots()');
