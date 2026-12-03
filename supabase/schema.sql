-- Jank Market SG - database schema for Supabase
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run again: it only creates what's missing.

create extension if not exists pg_trgm with schema extensions;

-- --------------------------------------------------------------------------
-- Seller profiles (one per login). Contact details are public on purpose:
-- buyers need them to reach the seller. Sellers choose what to show.
-- --------------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 2 and 40),
  telegram     text check (telegram ~ '^[A-Za-z0-9_]{5,32}$'),
  carousell    text check (carousell ~ '^[A-Za-z0-9._-]{2,40}$'),
  whatsapp     text check (whatsapp ~ '^[0-9]{8,15}$'),
  area         text check (char_length(area) <= 60),
  delivery     text check (char_length(delivery) <= 160),
  created_at   timestamptz not null default now(),
  constraint has_contact check (telegram is not null or carousell is not null or whatsapp is not null)
);

-- --------------------------------------------------------------------------
-- Listings
-- --------------------------------------------------------------------------
create table if not exists public.listings (
  id           bigint generated always as identity primary key,
  seller_id    uuid not null references public.profiles(id) on delete cascade,
  card_name    text not null check (char_length(card_name) between 1 and 120),
  -- normalised name used for search and deck matching ("Pokégear 3.0" -> "pokegear 3 0")
  card_key     text generated always as (
                 btrim(regexp_replace(lower(translate(card_name, 'éÉ’‘', 'ee''''')), '[^a-z0-9]+', ' ', 'g'))
               ) stored,
  set_name     text check (char_length(set_name) <= 80),
  set_code     text check (set_code ~ '^[A-Za-z0-9-]{1,12}$'),
  card_number  text check (char_length(card_number) <= 16),
  lang         text not null default 'EN' check (lang in ('EN','JP','CN','KR','OTHER')),
  condition    text not null default 'NM' check (condition in ('NM','LP','MP','HP','DMG')),
  variant      text not null default 'Normal' check (char_length(variant) <= 30),
  price        numeric(10,2) not null check (price >= 0 and price <= 100000),
  qty          integer not null default 1 check (qty between 1 and 999),
  image_url    text check (image_url ~ '^https://'),
  ext_card_id  text check (char_length(ext_card_id) <= 40),
  market_usd   numeric(10,2) check (market_usd >= 0),
  notes        text check (char_length(notes) <= 300),
  status       text not null default 'active' check (status in ('active','sold','hidden')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '60 days'
);

-- one searchable string per listing: " name set code number printing lang" (leading space = word-start matching)
alter table public.listings add column if not exists search_key text generated always as (
  ' ' || regexp_replace(btrim(regexp_replace(lower(translate(
    card_name || ' ' || coalesce(set_name, '') || ' ' || coalesce(set_code, '') || ' ' || coalesce(card_number, '') || ' ' || variant || ' ' || lang,
    'éÉ’‘', 'ee''''')), '[^a-z0-9]+', ' ', 'g')), '(^| )0+([0-9])', '\1\2', 'g')
) stored;
create index if not exists listings_search_trgm_idx on public.listings using gin (search_key extensions.gin_trgm_ops);
create index if not exists listings_key_idx    on public.listings (card_key);
create index if not exists listings_trgm_idx   on public.listings using gin (card_key extensions.gin_trgm_ops);
create index if not exists listings_seller_idx on public.listings (seller_id);
create index if not exists listings_live_idx   on public.listings (status, expires_at);

-- --------------------------------------------------------------------------
-- Reports (anyone logged in can report; only admins read them in the dashboard)
-- --------------------------------------------------------------------------
create table if not exists public.reports (
  id          bigint generated always as identity primary key,
  listing_id  bigint not null references public.listings(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason      text not null check (char_length(reason) between 3 and 300),
  created_at  timestamptz not null default now()
);
create index if not exists reports_listing_idx  on public.reports (listing_id);
create index if not exists reports_reporter_idx on public.reports (reporter_id);

-- --------------------------------------------------------------------------
-- Housekeeping + anti-spam
-- --------------------------------------------------------------------------
create or replace function public.touch_listing() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  -- sellers can't push a listing more than 60 days into the future
  if new.expires_at > now() + interval '61 days' then
    new.expires_at := now() + interval '60 days';
  end if;
  return new;
end $$;

drop trigger if exists listings_touch on public.listings;
create trigger listings_touch before insert or update on public.listings
  for each row execute function public.touch_listing();

create or replace function public.limit_listings() returns trigger language plpgsql
security definer set search_path = '' as $$
declare n integer;
begin
  select count(*) into n from public.listings
   where seller_id = new.seller_id and status = 'active';
  if n >= 3000 then
    raise exception 'Listing limit reached (3000 active listings per seller)';
  end if;
  return new;
end $$;

drop trigger if exists listings_limit on public.listings;
create trigger listings_limit before insert on public.listings
  for each row execute function public.limit_listings();

create or replace function public.limit_reports() returns trigger language plpgsql
security definer set search_path = '' as $$
declare n integer;
begin
  select count(*) into n from public.reports
   where reporter_id = new.reporter_id and created_at > now() - interval '1 day';
  if n >= 20 then
    raise exception 'Too many reports today';
  end if;
  return new;
end $$;

drop trigger if exists reports_limit on public.reports;
create trigger reports_limit before insert on public.reports
  for each row execute function public.limit_reports();

-- --------------------------------------------------------------------------
-- Row level security: who can read/write what
-- --------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.listings enable row level security;
alter table public.reports  enable row level security;

drop policy if exists "profiles are public"      on public.profiles;
drop policy if exists "users create own profile" on public.profiles;
drop policy if exists "users edit own profile"   on public.profiles;
create policy "profiles are public"      on public.profiles for select using (true);
create policy "users create own profile" on public.profiles for insert with check ((select auth.uid()) = id);
create policy "users edit own profile"   on public.profiles for update using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "live listings are public"  on public.listings;
drop policy if exists "sellers see own listings"  on public.listings;
drop policy if exists "sellers create listings"   on public.listings;
drop policy if exists "sellers edit own listings" on public.listings;
drop policy if exists "sellers delete own"        on public.listings;
create policy "live listings are public"  on public.listings for select using ((status = 'active' and expires_at > now()) or (select auth.uid()) = seller_id);
create policy "sellers create listings"   on public.listings for insert with check ((select auth.uid()) = seller_id);
create policy "sellers edit own listings" on public.listings for update using ((select auth.uid()) = seller_id) with check ((select auth.uid()) = seller_id);
create policy "sellers delete own"        on public.listings for delete using ((select auth.uid()) = seller_id);

drop policy if exists "logged in users report" on public.reports;
create policy "logged in users report" on public.reports for insert to authenticated with check ((select auth.uid()) = reporter_id);

-- --------------------------------------------------------------------------
-- Photo storage: public bucket, each seller writes only inside their own folder
-- --------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 1048576, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "photos are public"         on storage.objects;
drop policy if exists "sellers list own photos"   on storage.objects;
drop policy if exists "sellers upload own photos" on storage.objects;
drop policy if exists "sellers delete own photos" on storage.objects;
-- public bucket: files are served by URL without a policy; listing is limited to your own folder
create policy "sellers list own photos" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "sellers upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "sellers delete own photos" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- --------------------------------------------------------------------------
-- Delete my account: the app removes the user's photos through the Storage API first,
-- then calls this. Deleting the auth user cascades to profile, listings and reports.
-- --------------------------------------------------------------------------
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
-- trigger functions are never called directly
revoke execute on function public.limit_listings() from public, anon, authenticated;
revoke execute on function public.limit_reports() from public, anon, authenticated;
revoke execute on function public.touch_listing() from public, anon, authenticated;
grant execute on function public.delete_my_account() to authenticated;
