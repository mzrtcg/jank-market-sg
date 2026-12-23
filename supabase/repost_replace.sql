-- Repost replaces the older listing (21 Dec 2026).
-- When an imported seller (same source_name) posts the same card again and the new
-- listing goes live, the older live listing of that card is hidden, so the newest
-- price is the only one on the site. Runs on every importer (tgsync, tgphoto,
-- tgauto/tgsheet, Carousell) because it sits on the listings table.
-- 24 Dec: blank set/condition and loosely read finishes no longer keep a repost listed twice.
-- Conservative: needs a card number on both, same name, set code, language,
-- variant and condition, and the new post at least 6 hours after the old one
-- (two copies listed in one post or batch are left alone).

create or replace function private.repost_key_num(n text) returns text
language sql immutable set search_path to '' as $$
  select nullif(ltrim(lower(split_part(btrim(coalesce(n,'')),'/',1)),'0'),'')
$$;

create or replace function private.repost_replace() returns trigger
language plpgsql security definer set search_path to '' as $$
declare prev text := current_setting('request.jwt.claims', true);
begin
  if new.status <> 'active' or coalesce(new.review_state,'ok') <> 'ok' or coalesce(new.mod_hold,false)
     or new.source_name is null or private.repost_key_num(new.card_number) is null then
    return null;
  end if;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  update public.listings o
     set status = 'hidden',
         mod_note = 'Hidden ' || to_char(now() at time zone 'Asia/Singapore','DD Mon') ||
                    ': replaced by a newer post of the same card (listing ' || new.id || ')'
   where o.id <> new.id
     and o.status = 'active'
     and o.source_name = new.source_name
     and o.created_at <= new.created_at - interval '6 hours'
     and lower(regexp_replace(btrim(o.card_name),'\s+',' ','g')) = lower(regexp_replace(btrim(new.card_name),'\s+',' ','g'))
     and private.repost_key_num(o.card_number) = private.repost_key_num(new.card_number)
     -- set and condition are often left blank by the readers, so a blank matches anything
     and (coalesce(o.set_code,'') = '' or coalesce(new.set_code,'') = '' or lower(o.set_code) = lower(new.set_code))
     and coalesce(o.lang,'') = coalesce(new.lang,'')
     -- photo readers name the finish loosely (Gold, Holo, Normal for one card): only reverse and ball patterns are separate copies
     and (case when new.source in ('tgphoto','telegram') then coalesce(substring(lower(o.variant) from 'reverse|ball'),'') = coalesce(substring(lower(new.variant) from 'reverse|ball'),'')
               else coalesce(o.variant,'') = coalesce(new.variant,'') end)
     and (coalesce(o.condition,'') in ('','UNK') or coalesce(new.condition,'') in ('','UNK') or o.condition = new.condition);
  perform set_config('request.jwt.claims', coalesce(nullif(prev,''),'{}'), true);
  return null;
end $$;

drop trigger if exists listings_repost_replace on public.listings;
create trigger listings_repost_replace
  after insert or update of status, review_state, mod_hold on public.listings
  for each row execute function private.repost_replace();
