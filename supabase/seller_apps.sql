-- Seller apps: a seller's own stock software (ListAllNow first) can put up, change and take down that seller's cards, and see and answer the
-- offers on them. Applied on 26 December 2026, and the sellerapi function is deployed. Safe to run again.
-- A listing that was here first keeps its price and details when an app links it (app_cards.cents, and app_put). Applied on 27 December 2026.
--
-- How it's kept safe:
--  * The seller makes a key under My profile, or under My shop for a shop. Only its fingerprint is stored, so nobody can read a key back. Making a new one stops the old one.
--  * Only the sellerapi function (service role) can call seller_app(). It acts AS the seller, the same way tg_offer() does, so everything the site
--    already checks still applies: mutes and bans, the 3,000 limit, the content rules, who may answer an offer.
--  * An app only sees and touches the cards it put up itself, for that one seller.
-- Nothing on the site's existing tables or triggers changes. To remove all of it again: the last lines of this file.

create table if not exists public.app_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  app text not null check (app in ('listallnow')),
  shop_id text check (shop_id in ('janks-tcg')),                  -- cards go up as the shop, not the person (admins only, like the Sell page)
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (char_length(hint) = 4),               -- the key's last four letters, so the seller can tell which one is in use
  made_at timestamptz not null default now(),
  used_at timestamptz,
  win timestamptz, n integer not null default 0,                  -- calls in this minute
  -- Disconnected. The row stays, because it remembers which listing is which card: connecting again picks them up instead of listing everything twice.
  off boolean not null default false,
  unique (user_id, app)
);
alter table public.app_links enable row level security;           -- no policies: it's only read through the functions below
revoke all on public.app_links from public, anon, authenticated;

-- which listing is which of the app's cards, and how the app last left it, so a change made on the site stands out
create table if not exists private.app_cards (
  link_id uuid not null references public.app_links(id) on delete cascade,
  ref text not null check (ref ~ '^[A-Za-z0-9_-]{1,64}$'),        -- the app's own id for the card
  listing_id bigint references public.listings(id) on delete set null,   -- empty = the seller deleted it here
  status text not null check (status in ('active', 'hidden', 'sold')),
  what text not null default '',                                  -- which card the app said it was
  rest text not null default '',                                  -- condition, finish and notes as the app sent them
  photos text[] not null default '{}',                            -- the app's ids of the photos the listing has
  at timestamptz not null default now(),
  primary key (link_id, ref)
);
-- The app's price for a listing that was here first and costs something else here. Until the app sends another price, the one here stays. Empty for every other card.
alter table private.app_cards add column if not exists cents integer;
create unique index if not exists app_cards_listing_idx on private.app_cards (listing_id);
alter table private.app_cards enable row level security;
revoke all on private.app_cards from public, anon, authenticated;

-- ---------------------------------------------------------------- the seller's side (My profile and My shop)
-- Makes a key and shows it once.
create or replace function public.app_key_new(p_app text, p_as_shop boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare k text := 'jm_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=' || chr(10), '-_'); shop text := case when p_as_shop and public.is_admin() then 'janks-tcg' end;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then raise exception 'Log in with your own account first'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid()) then raise exception 'Set up your seller profile first'; end if;
  if public.active_sanction(auth.uid()) is not null then raise exception 'Your account is restricted, so you can''t connect an app right now.'; end if;
  insert into public.app_links (user_id, app, shop_id, key_hash, hint) values (auth.uid(), p_app, shop, encode(sha256(convert_to(k, 'UTF8')), 'hex'), right(k, 4))
    on conflict (user_id, app) do update set shop_id = excluded.shop_id, key_hash = excluded.key_hash, hint = excluded.hint, made_at = now(), used_at = null, off = false;
  return k;
end $$;

-- Stops a key for good. Its fingerprint is swapped for one that belongs to no key.
create or replace function private.app_stop(p_link uuid) returns void
language sql security definer set search_path = '' as $$ update public.app_links set off = true, used_at = null, key_hash = encode(sha256(extensions.gen_random_bytes(32)), 'hex') where id = p_link $$;

-- Disconnects. The listings stay up as ordinary ones.
create or replace function public.app_key_off(p_app text) returns void
language sql security definer set search_path = '' as $$ select private.app_stop(id) from public.app_links where user_id = auth.uid() and app = p_app and not off $$;

-- What's connected, and which listings it looks after (for My profile, My shop and My listings).
create or replace function public.app_mine() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('app', k.app, 'hint', k.hint, 'as_shop', k.shop_id is not null, 'made_at', k.made_at, 'used_at', k.used_at,
    'cards', (select coalesce(jsonb_agg(a.listing_id), '[]') from private.app_cards a where a.link_id = k.id and a.listing_id is not null))), '[]')
  from public.app_links k where k.user_id = auth.uid() and not k.off
$$;

revoke all on function public.app_key_new(text, boolean), public.app_key_off(text), public.app_mine() from public, anon;
grant execute on function public.app_key_new(text, boolean), public.app_key_off(text), public.app_mine() to authenticated;

-- ---------------------------------------------------------------- the app's side
create or replace function private.app_hello(k public.app_links) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ok', true, 'name', case when k.shop_id is not null then 'Janks TCG' else coalesce(v.shop_name, p.display_name) end,
    'page', case when k.shop_id is not null then '/shops/janks-tcg/' else '/seller/?id=' || p.id end,
    'up', (select count(*) from public.listings l where l.seller_id = p.id and l.status = 'active'), 'most', 3000,
    'paused', public.active_sanction(p.id), 'away', case when public.seller_away(p.id) then p.away_until end)
  from public.profiles p left join public.verified_shops v on v.user_id = p.id where p.id = k.user_id
$$;

-- Before a card goes up: which ones are new here (so their details need looking up), and which have photos we don't have yet.
create or replace function private.app_look(k public.app_links, p_cards jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ok', true, 'user', k.user_id,
    'fresh', coalesce(jsonb_agg(c.ref) filter (where a.listing_id is null or a.what <> left(coalesce(c.what, ''), 400)), '[]'),
    'photos', coalesce(jsonb_agg(c.ref) filter (where coalesce(a.photos, '{}') <> array(select jsonb_array_elements_text(coalesce(c.photos, '[]')))), '[]'))
  from jsonb_to_recordset(p_cards) as c(ref text, what text, photos jsonb) left join private.app_cards a on a.link_id = k.id and a.ref = c.ref
$$;

-- Puts cards up, or brings ones that are up in line. Each card stands alone: one that's refused doesn't stop the others.
create or replace function private.app_put(k public.app_links, p_cards jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c record; a private.app_cards; l public.listings; f jsonb; rest text; urls text[]; own text[]; report jsonb := '[]'; old jsonb := '[]'; first boolean; stays boolean; code text;
begin
  if jsonb_typeof(p_cards) is distinct from 'array' or jsonb_array_length(p_cards) not between 1 and 20 then raise exception 'Send 1 to 20 cards at a time'; end if;
  for c in select * from jsonb_to_recordset(p_cards) as x(ref text, what text, condition text, finish text, cents integer, qty integer, notes text, photos jsonb, facts jsonb) loop
    begin
      if coalesce(c.ref, '') !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'That card has no id'; end if;
      -- S$0 means "free to claim" on this site, so it's never taken from an app by accident
      if coalesce(c.cents, 0) not between 1 and 10000000 then raise exception 'It needs a price above S$0'; end if;
      if coalesce(c.qty, 0) < 1 then raise exception 'It needs at least one copy'; end if;
      a := null; l := null;
      select * into a from private.app_cards where link_id = k.id and ref = c.ref;
      if a.ref is not null then
        select * into l from public.listings where id = a.listing_id and seller_id = k.user_id for update;
        -- the seller sold, hid or deleted it here since the app last looked: leave it, and let the app read the news first
        if l.id is null or (l.status <> a.status and l.status <> 'active') then
          report := report || jsonb_build_object('ref', c.ref, 'id', a.listing_id, 'state', 'changed'); continue;
        end if;
      end if;
      c.condition := case when c.condition in ('NM', 'LP', 'MP', 'HP', 'DMG') then c.condition else 'UNK' end;
      c.finish := left(coalesce(nullif(btrim(c.finish), ''), 'Normal'), 30); c.notes := nullif(left(btrim(coalesce(c.notes, '')), 300), '');
      rest := concat_ws('|', c.condition, c.finish, c.notes);
      urls := case when c.photos is not null then array(select p ->> 'url' from jsonb_array_elements(c.photos) p where p ->> 'url' like 'https://%') end;
      f := c.facts; first := a.ref is null;
      if first then
        -- They listed this same card by hand before connecting: that listing is linked, so it isn't up twice. One that's free to claim is something else, and stays on its own.
        select x.* into l from public.listings x where x.seller_id = k.user_id and x.shop_id is not distinct from k.shop_id and x.status = 'active' and x.source = 'site' and x.price > 0 and x.lang = c.facts ->> 'lang' and x.condition = c.condition and lower(x.variant) = lower(c.finish)
          and (x.ext_card_id = c.facts ->> 'ext' or (x.card_key = public.norm_key(c.facts ->> 'name') and x.card_number <> '' and ltrim(split_part(x.card_number, '/', 1), '0') = ltrim(split_part(c.facts ->> 'number', '/', 1), '0') and (x.ext_card_id is null or c.facts ->> 'ext' is null)))
          and not exists (select 1 from private.app_cards o where o.listing_id = x.id) order by x.created_at limit 1 for update;
        -- What the seller wrote stays. The card databases only fill in what was empty.
        if l.id is not null then
          a.rest := rest;
          f := f || jsonb_strip_nulls(jsonb_build_object('name', l.card_name, 'set_name', l.set_name, 'set_code', l.set_code, 'number', l.card_number, 'image', l.image_url, 'ext', l.ext_card_id, 'supertype', l.supertype, 'mark', l.regulation_mark, 'playable', nullif(l.playable, false)));
        end if;
      end if;
      if f is null and l.status = 'sold' then
        f := jsonb_build_object('name', l.card_name, 'set_name', l.set_name, 'set_code', l.set_code, 'number', l.card_number, 'lang', l.lang, 'image', l.image_url, 'ext', l.ext_card_id, 'supertype', l.supertype, 'mark', l.regulation_mark, 'playable', l.playable);
      end if;
      -- Its price stays too, until the app sends another one. That way nothing changes for buyers just because it was linked, or because the app asked twice.
      stays := l.status = 'active' and (first or a.cents = c.cents);
      -- The code buyers search by (MEW, PAL). When the app doesn't know it, this listing or others of the same set do.
      code := coalesce(substring(f ->> 'set_code' from '^[A-Za-z0-9.-]{1,12}$'), case when l.set_name = f ->> 'set_name' then l.set_code end,
        (select x.set_code from public.listings x where x.set_name = f ->> 'set_name' and x.lang = f ->> 'lang' and x.set_code is not null group by x.set_code order by count(*) desc limit 1));

      if l.id is null or l.status = 'sold' then
        -- New here, or back in stock after it sold. The sold one stays as it is, because it's part of the price history.
        if coalesce(btrim(f ->> 'name'), '') = '' then raise exception 'It has no name'; end if;
        urls := coalesce(urls, l.photos, '{}');
        insert into public.listings (seller_id, shop_id, card_name, set_name, set_code, card_number, lang, condition, variant, price, qty, image_url, photos, ext_card_id, notes, supertype, regulation_mark, playable)
        values (k.user_id, k.shop_id, left(btrim(f ->> 'name'), 120), nullif(left(coalesce(f ->> 'set_name', ''), 80), ''),
          code,
          nullif(left(coalesce(f ->> 'number', ''), 16), ''), case when f ->> 'lang' in ('EN', 'JP', 'CN', 'KR') then f ->> 'lang' else 'OTHER' end, c.condition, c.finish, c.cents / 100.0, least(c.qty, 999),
          coalesce(urls[1], substring(f ->> 'image' from '^https://.*')), urls[1:4], left(f ->> 'ext', 40), c.notes,
          case when f ->> 'supertype' in ('Pokémon', 'Trainer', 'Energy') then f ->> 'supertype' end, substring(f ->> 'mark' from '^[A-Z]$'),
          -- An old printing of a Trainer or Energy is still legal when a newer one is, and other listings of that name already say so.
          coalesce((f ->> 'playable')::boolean, false) or (f ->> 'supertype' in ('Trainer', 'Energy') and exists (select 1 from public.listings x where x.card_key = public.norm_key(f ->> 'name') and x.playable and x.supertype in ('Trainer', 'Energy'))))
        returning * into l;
      else
        -- Count always follows the app, and price does once it's been settled (above). Everything else only when the app changed it, so what the seller adds here stays.
        own := array(select u from unnest(l.photos) u where u not like '%/app-%');
        if urls is not null then old := old || to_jsonb(array(select u from unnest(l.photos) u where u like '%/app-%' and u <> all (urls))); end if;
        update public.listings x set status = 'active', shop_id = k.shop_id, price = case when stays then x.price else c.cents / 100.0 end, qty = least(c.qty, 999),
          condition = case when a.rest <> rest then c.condition else x.condition end, variant = case when a.rest <> rest then c.finish else x.variant end, notes = case when a.rest <> rest then c.notes else x.notes end,
          photos = case when urls is null then x.photos else (urls || own)[1:4] end,
          image_url = case when urls is null and f is null then x.image_url else coalesce((coalesce(urls, x.photos) || own)[1], substring(f ->> 'image' from '^https://.*'), x.image_url) end,
          card_name = coalesce(nullif(left(btrim(f ->> 'name'), 120), ''), x.card_name), set_name = case when f is null then x.set_name else nullif(left(coalesce(f ->> 'set_name', ''), 80), '') end,
          set_code = case when f is null then x.set_code else code end, card_number = case when f is null then x.card_number else nullif(left(coalesce(f ->> 'number', ''), 16), '') end,
          lang = case when f is null then x.lang when f ->> 'lang' in ('EN', 'JP', 'CN', 'KR') then f ->> 'lang' else 'OTHER' end, ext_card_id = case when f is null then x.ext_card_id else left(f ->> 'ext', 40) end,
          supertype = case when f is null then x.supertype when f ->> 'supertype' in ('Pokémon', 'Trainer', 'Energy') then f ->> 'supertype' end, regulation_mark = case when f is null then x.regulation_mark else substring(f ->> 'mark' from '^[A-Z]$') end,
          playable = case when f is null then x.playable else coalesce((f ->> 'playable')::boolean, false) end
        where x.id = l.id returning * into l;
      end if;
      -- What it costs here, when that isn't what the app asked for.
      stays := l.price * 100 <> c.cents;
      insert into private.app_cards as n (link_id, ref, listing_id, status, what, rest, photos, cents)
        values (k.id, c.ref, l.id, 'active', left(coalesce(c.what, ''), 400), rest, coalesce(array(select p ->> 'id' from jsonb_array_elements(c.photos) p where p ->> 'url' like 'https://%'), '{}'), case when stays then c.cents end)
        on conflict (link_id, ref) do update set listing_id = excluded.listing_id, status = 'active', what = excluded.what, rest = excluded.rest, photos = case when c.photos is null then n.photos else excluded.photos end, cents = excluded.cents, at = now();
      report := report || jsonb_strip_nulls(jsonb_build_object('ref', c.ref, 'id', l.id, 'state', case when l.mod_hold then 'held' else 'up' end, 'message', case when l.mod_hold then l.mod_note end, 'cents', case when stays then round(l.price * 100)::integer end));
    exception
      when raise_exception then report := report || jsonb_build_object('ref', c.ref, 'state', 'refused', 'message', sqlerrm);
      when others then report := report || jsonb_build_object('ref', c.ref, 'state', 'refused', 'message', 'That card could not be saved', 'code', sqlstate);
    end;
  end loop;
  return jsonb_build_object('ok', true, 'cards', report, 'old', old);
end $$;

-- Takes cards down. 'sold' is for cards sold through this site: they stay in the price history, at what they really went for. Anything else hides them until the app puts them back up.
create or replace function private.app_drop(k public.app_links, p_cards jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c record; a private.app_cards; s text; report jsonb := '[]';
begin
  if jsonb_typeof(p_cards) is distinct from 'array' or jsonb_array_length(p_cards) not between 1 and 200 then raise exception 'Send 1 to 200 cards at a time'; end if;
  for c in select * from jsonb_to_recordset(p_cards) as x(ref text, why text, cents integer) loop
    select * into a from private.app_cards where link_id = k.id and ref = c.ref;
    if not found then report := report || jsonb_build_object('ref', c.ref, 'state', 'down'); continue; end if;
    update public.listings set status = case when c.why = 'sold' then 'sold' else 'hidden' end, price = case when c.why = 'sold' and c.cents between 1 and 10000000 then c.cents / 100.0 else price end
      where id = a.listing_id and seller_id = k.user_id and (status = 'active' or (status = 'hidden' and c.why = 'sold'));
    select status into s from public.listings where id = a.listing_id;
    if s is null then report := report || jsonb_build_object('ref', c.ref, 'state', 'gone'); continue; end if;
    update private.app_cards set status = s, at = now() where link_id = k.id and ref = c.ref;
    report := report || jsonb_build_object('ref', c.ref, 'state', 'down');
  end loop;
  return jsonb_build_object('ok', true, 'cards', report);
end $$;

create or replace function private.app_offer(o public.offers, p_ref text) returns jsonb
language sql stable security definer set search_path = '' as $$
  -- The buyer's contacts only once a deal is made, the same as on the Offers page.
  select jsonb_build_object('id', o.id, 'ref', p_ref, 'status', o.status, 'cents', round(o.price * 100)::integer, 'counter', round(o.counter_price * 100)::integer, 'qty', o.qty, 'message', coalesce(o.message, ''),
    'buyer', coalesce(p.display_name, 'Someone'), 'telegram', case when o.status = 'accepted' then p.telegram end, 'whatsapp', case when o.status = 'accepted' then p.whatsapp end, 'carousell', case when o.status = 'accepted' then p.carousell end,
    'made', o.created_at, 'at', o.updated_at)
  from (select 1) one left join public.profiles p on p.id = o.buyer_id
$$;

-- What happened here since the app last asked: cards the seller sold, hid, deleted or put back up by hand, cards a moderator is holding, and offers.
create or replace function private.app_news(k public.app_links, p_since timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ok', true, 'now', now(),
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('ref', a.ref, 'id', a.listing_id, 'state', coalesce(l.status, 'gone'), 'cents', round(l.price * 100)::integer, 'qty', l.qty, 'at', coalesce(l.sold_at, l.updated_at, a.at)) order by a.at), '[]')
      from (select * from private.app_cards x where x.link_id = k.id) a left join public.listings l on l.id = a.listing_id where l.status is distinct from a.status),
    'held', (select coalesce(jsonb_agg(jsonb_build_object('ref', a.ref, 'message', coalesce(l.mod_note, 'A moderator is checking it.'))), '[]')
      from private.app_cards a join public.listings l on l.id = a.listing_id where a.link_id = k.id and l.status = 'active' and l.mod_hold),
    -- A minute's overlap, because an offer being saved right now carries the time it started. Getting one twice does no harm.
    'offers', (select coalesce(jsonb_agg(private.app_offer(o, a.ref) order by o.updated_at), '[]')
      from (select x.* from public.offers x where x.seller_id = k.user_id and x.updated_at > coalesce(p_since, now() - interval '30 days') - interval '1 minute' order by x.updated_at desc limit 300) o
      join private.app_cards a on a.listing_id = o.listing_id and a.link_id = k.id))
$$;

-- What cards go for here: what others ask right now, and what they sold for in the last half year. Never who asked or who sold.
-- Only the same card, language and condition count, and a reverse holo only against other reverse holos. The seller's own listings are left out, so nobody follows themselves.
create or replace function private.app_prices(k public.app_links, p_cards jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if jsonb_typeof(p_cards) is distinct from 'array' or jsonb_array_length(p_cards) not between 1 and 100 then raise exception 'Ask about 1 to 100 cards at a time'; end if;
  return jsonb_build_object('ok', true, 'now', now(), 'cards', (
    with want as (select w.ref, public.norm_key(w.name) as key, coalesce(ltrim(split_part(w.number, '/', 1), '0'), '') as num, w.lang, w.condition, w.finish ilike '%reverse%' as reverse, w.finish ilike '%1st ed%' as first, private.ext_norm(nullif(w.ext, '')) as ext, lower(coalesce(w.set, '')) as set
        from jsonb_to_recordset(p_cards) as w(ref text, name text, number text, lang text, condition text, finish text, ext text, set text) where w.ref is not null and coalesce(w.name, '') <> '')
    select coalesce(jsonb_agg(jsonb_build_object('ref', w.ref, 'asks', a.a, 'sold', h.h)), '[]') from want w
    cross join lateral (select jsonb_build_object('n', count(*), 'low', round(min(l.price) * 100)::integer, 'mid', round(percentile_cont(0.5) within group (order by l.price)::numeric * 100)::integer) as a from public.listings l
      where l.card_key = w.key and l.lang = w.lang and coalesce(ltrim(split_part(l.card_number, '/', 1), '0'), '') = w.num and l.condition = w.condition and l.variant ilike '%reverse%' = w.reverse and l.variant ilike '%1st ed%' = w.first
        and l.status = 'active' and not l.mod_hold and l.expires_at > now() and l.claim_state is distinct from 'gone' and l.price > 0 and l.seller_id is distinct from k.user_id
        -- Two sets can have a card with the same name and number.
        and (w.ext is null or l.ext_card_id is null or private.ext_norm(l.ext_card_id) = w.ext) and (w.num <> '' or w.set = lower(coalesce(l.set_name, '')))) a
    cross join lateral (select jsonb_build_object('n', count(*), 'mid', round(percentile_cont(0.5) within group (order by x.price)::numeric * 100)::integer, 'last', (array_agg(round(x.price * 100)::integer order by x.at desc))[1], 'at', max(x.at)) as h from public.price_history x left join public.listings l on l.id = x.listing_id
      where x.card_key = w.key and x.lang = w.lang and coalesce(ltrim(split_part(x.card_number, '/', 1), '0'), '') = w.num and x.condition = w.condition and coalesce(x.variant, '') ilike '%reverse%' = w.reverse and coalesce(x.variant, '') ilike '%1st ed%' = w.first
        and x.outcome = 'sold' and x.price > 0 and x.at > now() - interval '180 days' and (w.ext is null or l.ext_card_id is null or private.ext_norm(l.ext_card_id) = w.ext) and (w.num <> '' or w.set = lower(coalesce(l.set_name, '')))) h));
end $$;

-- Accept, decline or counter an offer. p_cents: the price the seller was shown when accepting, or the new price when countering.
create or replace function private.app_answer(k public.app_links, p_offer bigint, p_say text, p_cents integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.offers; r text;
begin
  if p_say is null or p_say not in ('accepted', 'declined', 'countered') then raise exception 'Not allowed'; end if;
  select a.ref into r from public.offers x join private.app_cards a on a.listing_id = x.listing_id and a.link_id = k.id where x.id = p_offer and x.seller_id = k.user_id;
  if r is null then raise exception 'That offer isn''t there any more.'; end if;
  select * into o from public.offers where id = p_offer for update;
  if o.status <> 'open' then return jsonb_build_object('ok', false, 'why', 'closed', 'message', 'They changed that offer, or it''s already closed.', 'offer', private.app_offer(o, r)); end if;
  if p_say = 'accepted' and p_cents is distinct from round(o.price * 100)::integer then raise exception 'The price on that offer isn''t what you were shown. Look again first.'; end if;
  if p_say = 'countered' and coalesce(p_cents, 0) not between 1 and 10000000 then raise exception 'Give a price above S$0.'; end if;
  update public.offers set status = p_say, counter_price = case when p_say = 'countered' then p_cents / 100.0 else counter_price end where id = p_offer returning * into o;
  return jsonb_build_object('ok', true, 'offer', private.app_offer(o, r));
end $$;

-- The one way in. The key says who the seller is; the app never does.
create or replace function public.seller_app(p_key text, p_do text, p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k public.app_links; prev text := current_setting('request.jwt.claims', true); r jsonb;
begin
  -- One call at a time for each seller, so two runs of the app can't put the same card up twice.
  select * into k from public.app_links where key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') and not off for update;
  if not found then return jsonb_build_object('ok', false, 'why', 'key', 'message', 'That key doesn''t work any more. Make a new one on Janks Market, under My profile.'); end if;
  if k.win = date_trunc('minute', now()) and k.n >= 120 then return jsonb_build_object('ok', false, 'why', 'slow', 'message', 'Too many calls. Wait a minute and try again.'); end if;
  update public.app_links set used_at = now(), n = case when win = date_trunc('minute', now()) then n + 1 else 1 end, win = date_trunc('minute', now()) where id = k.id;
  perform set_config('request.jwt.claims', json_build_object('sub', k.user_id, 'role', 'authenticated')::text, true);
  begin
    if p_do = 'hello' then r := private.app_hello(k);
    elsif p_do = 'look' then r := private.app_look(k, p_data -> 'cards');
    elsif p_do = 'put' then r := private.app_put(k, p_data -> 'cards');
    elsif p_do = 'drop' then r := private.app_drop(k, p_data -> 'cards');
    elsif p_do = 'news' then r := private.app_news(k, (p_data ->> 'since')::timestamptz);
    elsif p_do = 'prices' then r := private.app_prices(k, p_data -> 'cards');
    elsif p_do = 'answer' then r := private.app_answer(k, (p_data ->> 'offer')::bigint, p_data ->> 'say', (p_data ->> 'cents')::integer);
    elsif p_do = 'forget' then
      -- The app stops looking after these. The listings are left as they are.
      delete from private.app_cards where link_id = k.id and ref in (select jsonb_array_elements_text(p_data -> 'refs')); r := '{"ok": true}';
    elsif p_do = 'bye' then
      if coalesce((p_data ->> 'hide')::boolean, false) then
        update public.listings l set status = 'hidden' from private.app_cards a where a.link_id = k.id and l.id = a.listing_id and l.seller_id = k.user_id and l.status = 'active';
        update private.app_cards a set status = l.status, at = now() from public.listings l where a.link_id = k.id and l.id = a.listing_id and a.status = 'active' and l.status = 'hidden';
      end if;
      perform private.app_stop(k.id); r := '{"ok": true}';
    else raise exception 'That isn''t something an app can do here.'; end if;
  exception when raise_exception then r := jsonb_build_object('ok', false, 'why', 'refused', 'message', sqlerrm);
  end;
  perform set_config('request.jwt.claims', coalesce(nullif(prev, ''), '{}'), true);
  return r;
end $$;

revoke all on function public.seller_app(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.seller_app(text, text, jsonb) to service_role;
revoke all on function private.app_hello(public.app_links), private.app_look(public.app_links, jsonb), private.app_put(public.app_links, jsonb), private.app_drop(public.app_links, jsonb),
  private.app_offer(public.offers, text), private.app_news(public.app_links, timestamptz), private.app_answer(public.app_links, bigint, text, integer), private.app_stop(uuid), private.app_prices(public.app_links, jsonb) from public, anon, authenticated;

-- To remove it all (listings stay up as ordinary ones), run this without the dashes, and delete the sellerapi function:
-- drop function public.seller_app(text, text, jsonb), public.app_key_new(text, boolean), public.app_key_off(text), public.app_mine();
-- drop function private.app_hello(public.app_links), private.app_look(public.app_links, jsonb), private.app_put(public.app_links, jsonb), private.app_drop(public.app_links, jsonb), private.app_news(public.app_links, timestamptz), private.app_answer(public.app_links, bigint, text, integer), private.app_offer(public.offers, text), private.app_stop(uuid), private.app_prices(public.app_links, jsonb);
-- drop table private.app_cards, public.app_links;
