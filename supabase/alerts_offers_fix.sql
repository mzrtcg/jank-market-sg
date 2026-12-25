-- NOT APPLIED YET. Run once in the Supabase SQL editor after reviewing.
-- 1. A listing that is held for checking and released later now pings matching alerts (alerts only ran when a listing was first added).
-- 2. Free cards say "free to claim" in the ping instead of "S$0" or "S$0.00".
-- 3. No new offers on listings buyers can't see (held, expired) or while the seller is away; the site already hides the button.
create or replace function private.match_alerts() returns trigger language plpgsql security definer set search_path = '' as $$
declare a record; lines text[]; lnk text := '#seller-' || new.seller_id::text || '&l=' || new.id;
begin
  if new.status <> 'active' or new.mod_hold then return null; end if;
  if tg_op = 'UPDATE' then
    -- only a hold being lifted on a recent listing: not price edits, renewals or relisting
    if not old.mod_hold or new.created_at < now() - interval '14 days' or new.expires_at <= now() then return null; end if;
  end if;
  lines := new.meet_lines;   -- the listing's own meetup lines (Carousell listings carry their own)
  for a in
    select * from public.alerts al
    where al.active and al.user_id <> new.seller_id
      and (al.lang is null or al.lang = new.lang)
      and (al.max_price is null or new.price <= al.max_price)
      and (not al.playable or new.playable)
      and (al.supertype is null or al.supertype = new.supertype)
      and (al.cond is null or array_position(array['NM','LP','MP','HP','DMG'], new.condition) <= array_position(array['NM','LP','MP','HP','DMG'], al.cond))
      and (al.mrt_line is null or al.mrt_line = any(coalesce(lines, '{}')))
      and not exists (select 1 from unnest(al.words) w where position(' ' || w in new.search_key) = 0)
      -- listed, paused, released: the first ping already went out
      and (tg_op = 'INSERT' or not exists (select 1 from public.notifications n where n.user_id = al.user_id and n.kind = 'alert' and n.link = lnk))
    limit 500
  loop
    insert into public.notifications(user_id, kind, title, body, link)
    values (a.user_id, 'alert', left('🔔 ' || new.card_name || case when new.price = 0 then ' listed - free to claim' else ' listed - S$' || new.price end, 140),
            left('Matches your alert "' || a.label || '"' || coalesce(' · ' || new.set_code, '') || coalesce(' ' || new.card_number, '') || ' · ' || new.condition, 300), lnk);
    update public.alerts set last_hit_at = now() where id = a.id;
  end loop;
  return null;
end $$;
drop trigger if exists listings_alerts_release on public.listings;
create trigger listings_alerts_release after update of mod_hold on public.listings
  for each row when (old.mod_hold and not new.mod_hold) execute function private.match_alerts();

-- a separate check, so private.offer_rules() stays as it is
create or replace function private.offer_open() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.listings l where l.id = new.listing_id and l.status = 'active' and not l.mod_hold and l.expires_at > now()) then
    raise exception 'That listing is no longer available'; end if;
  if (select public.seller_away(l.seller_id) from public.listings l where l.id = new.listing_id) then
    raise exception 'The seller is away right now. Please try again when they are back.'; end if;
  if new.price <= 0 then raise exception 'Enter an offer above S$0'; end if;
  return new;
end $$;
drop trigger if exists offers_open on public.offers;
create trigger offers_open before insert on public.offers for each row execute function private.offer_open();
revoke execute on function private.match_alerts(), private.offer_open() from public, anon, authenticated;
