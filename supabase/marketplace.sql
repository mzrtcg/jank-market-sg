-- Jank Market SG - meetups, vacation mode, offers, want-list alerts, in-site notifications.
-- Run after activity.sql. Everything here is additive.

-- logged-out visitors read listings through a policy that calls is_admin(); it returns false for them
grant execute on function public.is_admin() to anon;

-- ---------------------------------------------------------------- meetups + vacation (profiles)
alter table public.profiles add column if not exists mrt_lines text[] not null default '{}'
  check (mrt_lines <@ array['EW','NS','NE','CC','DT','TE']::text[]);
alter table public.profiles add column if not exists region text check (region in ('North','North-East','East','West','Central'));
alter table public.profiles add column if not exists meet_spots text check (char_length(meet_spots) <= 120);
alter table public.profiles add column if not exists away_until date;   -- vacation mode: listings hidden until this date (inclusive)
create index if not exists profiles_lines_idx on public.profiles using gin (mrt_lines);

create or replace function public.seller_away(uid uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = uid and away_until is not null and away_until >= (now() at time zone 'Asia/Singapore')::date)
$$;
grant execute on function public.seller_away(uuid) to anon, authenticated;

-- away sellers' listings drop out of public view (owners and admins still see them)
drop policy if exists "live listings are public" on public.listings;
create policy "live listings are public" on public.listings for select
  using ((status = 'active' and expires_at > now() and not mod_hold and not public.seller_away(seller_id))
         or (select auth.uid()) = seller_id or (select public.is_admin()));

-- ---------------------------------------------------------------- offers
create table if not exists public.offers (
  id bigint generated always as identity primary key,
  listing_id bigint not null references public.listings(id) on delete cascade,
  buyer_id uuid not null references auth.users(id) on delete cascade,
  seller_id uuid not null references auth.users(id) on delete cascade,
  price numeric(10,2) not null check (price >= 0 and price <= 100000),
  qty integer not null default 1 check (qty between 1 and 999),
  message text check (char_length(message) <= 300),
  status text not null default 'open' check (status in ('open','countered','accepted','declined','withdrawn')),
  counter_price numeric(10,2) check (counter_price >= 0 and counter_price <= 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists offers_buyer_idx on public.offers (buyer_id, created_at desc);
create index if not exists offers_seller_idx on public.offers (seller_id, created_at desc);
create index if not exists offers_listing_idx on public.offers (listing_id);
create unique index if not exists offers_one_live on public.offers (listing_id, buyer_id) where status in ('open','countered');
alter table public.offers enable row level security;
drop policy if exists "parties see offers" on public.offers;
drop policy if exists "buyers make offers" on public.offers;
drop policy if exists "parties update offers" on public.offers;
create policy "parties see offers" on public.offers for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id) or (select public.is_admin()));
create policy "buyers make offers" on public.offers for insert to authenticated with check (buyer_id = (select auth.uid()));
create policy "parties update offers" on public.offers for update to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id)) with check ((select auth.uid()) in (buyer_id, seller_id));

-- who may do what: buyer withdraws or accepts a counter; seller accepts, declines or counters
create or replace function private.offer_rules() returns trigger language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); l public.listings;
begin
  if tg_op = 'INSERT' then
    select * into l from public.listings where id = new.listing_id;
    if l.id is null or l.status <> 'active' then raise exception 'That listing is no longer available'; end if;
    if l.seller_id = new.buyer_id then raise exception 'You can''t make an offer on your own listing'; end if;
    if public.active_sanction(new.buyer_id) is not null then raise exception 'Your account is restricted - you can''t make offers right now.'; end if;
    if (select count(*) from public.offers where buyer_id = new.buyer_id and created_at > now() - interval '1 day') >= 30 then
      raise exception 'Offer limit reached for today (30)'; end if;
    new.seller_id := l.seller_id; new.status := 'open'; new.counter_price := null; new.qty := least(new.qty, l.qty);
    return new;
  end if;
  -- updates: identity fields never change
  new.listing_id := old.listing_id; new.buyer_id := old.buyer_id; new.seller_id := old.seller_id; new.price := old.price;
  new.qty := old.qty; new.message := old.message; new.created_at := old.created_at; new.updated_at := now();
  if new.status = old.status and new.counter_price is not distinct from old.counter_price then return new; end if;
  if old.status not in ('open','countered') then raise exception 'This offer is already closed'; end if;
  if me = old.buyer_id then
    if not (new.status = 'withdrawn' or (old.status = 'countered' and new.status in ('accepted','declined'))) then raise exception 'Not allowed'; end if;
    new.counter_price := old.counter_price;
  elsif me = old.seller_id then
    if new.status = 'countered' then
      if new.counter_price is null then raise exception 'Give a counter price'; end if;
    elsif new.status in ('accepted','declined') and old.status = 'open' then new.counter_price := old.counter_price;
    else raise exception 'Not allowed'; end if;
  elsif not public.is_admin() then raise exception 'Not allowed';
  end if;
  return new;
end $$;
drop trigger if exists offers_rules on public.offers;
create trigger offers_rules before insert or update on public.offers for each row execute function private.offer_rules();

-- ---------------------------------------------------------------- want-list alerts
create table if not exists public.alerts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  words text[] not null default '{}',         -- every word must match the start of a word in the listing (same as search)
  lang text, max_price numeric(10,2), playable boolean not null default false, supertype text, cond text, mrt_line text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_hit_at timestamptz
);
create index if not exists alerts_user_idx on public.alerts (user_id);
alter table public.alerts enable row level security;
drop policy if exists "own alerts" on public.alerts;
create policy "own alerts" on public.alerts for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create or replace function private.alert_limit() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.alerts where user_id = new.user_id) >= 50 then raise exception 'Alert limit reached (50)'; end if;
  return new;
end $$;
drop trigger if exists alerts_limit on public.alerts;
create trigger alerts_limit before insert on public.alerts for each row execute function private.alert_limit();

-- ---------------------------------------------------------------- notifications (in-site bell)
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('alert','offer','system')),
  title text not null check (char_length(title) <= 140),
  body text check (char_length(body) <= 300),
  link text check (char_length(link) <= 200),
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
drop policy if exists "own notifications" on public.notifications;
drop policy if exists "mark own read" on public.notifications;
drop policy if exists "delete own notifications" on public.notifications;
create policy "own notifications" on public.notifications for select to authenticated using (user_id = (select auth.uid()));
create policy "mark own read" on public.notifications for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "delete own notifications" on public.notifications for delete to authenticated using (user_id = (select auth.uid()));

-- new listing -> ping every matching alert (not the seller's own)
create or replace function private.match_alerts() returns trigger language plpgsql security definer set search_path = '' as $$
declare a record; lines text[];
begin
  if new.status <> 'active' or new.mod_hold then return null; end if;
  select mrt_lines into lines from public.profiles where id = new.seller_id;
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
    limit 500
  loop
    insert into public.notifications(user_id, kind, title, body, link)
    values (a.user_id, 'alert', left('🔔 ' || new.card_name || ' listed - S$' || new.price, 140),
            left('Matches your alert "' || a.label || '"' || coalesce(' · ' || new.set_code, '') || coalesce(' ' || new.card_number, '') || ' · ' || new.condition, 300),
            '#seller-' || new.seller_id::text || '&l=' || new.id);
    update public.alerts set last_hit_at = now() where id = a.id;
  end loop;
  return null;
end $$;
drop trigger if exists listings_alerts on public.listings;
create trigger listings_alerts after insert on public.listings for each row execute function private.match_alerts();

-- offer events -> notify the other party
create or replace function private.notify_offer() returns trigger language plpgsql security definer set search_path = '' as $$
declare card text; who uuid; t text;
begin
  select card_name into card from public.listings where id = new.listing_id;
  if tg_op = 'INSERT' then who := new.seller_id; t := '💬 New offer: S$' || new.price || ' for ' || card;
  elsif new.status is distinct from old.status then
    who := case when new.status in ('withdrawn') or (new.status in ('accepted','declined') and old.status = 'countered') then new.seller_id else new.buyer_id end;
    t := case new.status when 'countered' then '↩ Counter-offer: S$' || new.counter_price || ' for ' || card
                         when 'accepted' then '✅ Offer accepted for ' || card || ' - arrange the deal'
                         when 'declined' then 'Offer declined for ' || card
                         else 'Offer withdrawn for ' || card end;
  else return null; end if;
  insert into public.notifications(user_id, kind, title, link) values (who, 'offer', left(t, 140), '#offers');
  return null;
end $$;
drop trigger if exists offers_notify on public.offers;
create trigger offers_notify after insert or update of status on public.offers for each row execute function private.notify_offer();

revoke execute on function private.offer_rules(), private.alert_limit(), private.match_alerts(), private.notify_offer() from public, anon, authenticated;

-- ---------------------------------------------------------------- set completer: owned printings ("<card id>|<variant>")
create table if not exists public.owned_cards (
  user_id uuid not null references auth.users(id) on delete cascade,
  card_key text not null check (char_length(card_key) between 3 and 80),
  created_at timestamptz not null default now(),
  primary key (user_id, card_key)
);
alter table public.owned_cards enable row level security;
drop policy if exists "own collection" on public.owned_cards;
create policy "own collection" on public.owned_cards for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create or replace function private.owned_limit() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.owned_cards where user_id = new.user_id) >= 20000 then raise exception 'Collection limit reached'; end if;
  return new;
end $$;
drop trigger if exists owned_limit on public.owned_cards;
create trigger owned_limit before insert on public.owned_cards for each row execute function private.owned_limit();
revoke execute on function private.owned_limit() from public, anon, authenticated;
