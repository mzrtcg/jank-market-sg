-- What a shop run from this site pays and whether it is buying. Anyone can read it; only an admin can change it.
create table public.shop_settings (
  id text primary key check (id ~ '^[a-z0-9-]{2,40}$'),
  open boolean not null default true,
  rate_en numeric(8,2) not null check (rate_en between 0 and 1000),    -- S$ per 1,000 English commons/uncommons
  rate_jp numeric(8,2) not null check (rate_jp between 0 and 1000),    -- S$ per 1,000 Japanese
  rate_holo numeric(6,2) not null check (rate_holo between 0 and 100), -- S$ each, holo or reverse holo
  rate_ex numeric(6,2) not null check (rate_ex between 0 and 100),     -- S$ each, bulk ex
  note text check (char_length(note) <= 200),
  updated_at timestamptz not null default now()
);
alter table public.shop_settings enable row level security;
create policy "shop settings are public" on public.shop_settings for select using (true);
create policy "admins manage shop settings" on public.shop_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.shop_settings from anon, authenticated;
grant select on public.shop_settings to anon, authenticated;
grant insert, update on public.shop_settings to authenticated;
insert into public.shop_settings (id, rate_en, rate_jp, rate_holo, rate_ex) values ('janks-tcg', 15, 7, 0.05, 0.20);

-- 24 Dec 2026: shop profile fields (applied as migration shop_profile_fields)
alter table public.shop_settings
  add column if not exists tagline text check (char_length(tagline) <= 90),
  add column if not exists about text check (char_length(about) <= 600),
  add column if not exists colour text check (colour ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists banner_url text check (banner_url ~ '^https://zxbnbssnxctzyghhwjxx\.supabase\.co/storage/v1/object/public/photos/[A-Za-z0-9/._-]+$'),
  add column if not exists avatar_url text check (avatar_url ~ '^https://zxbnbssnxctzyghhwjxx\.supabase\.co/storage/v1/object/public/photos/[A-Za-z0-9/._-]+$'),
  add column if not exists telegram text check (telegram ~ '^[A-Za-z0-9_]{4,32}$'),
  add column if not exists postage text check (char_length(postage) <= 200),
  add column if not exists payment text check (char_length(payment) <= 200);

-- 24 Dec 2026: a listing can belong to the shop instead of the person who manages it (migration listings_shop_id).
alter table public.listings add column if not exists shop_id text check (shop_id in ('janks-tcg'));
create index if not exists listings_shop_idx on public.listings (shop_id) where shop_id is not null;
-- only the admin can list as the shop
create or replace function private.listings_shop_guard() returns trigger
language plpgsql set search_path to '' as $$
begin
  if new.shop_id is not null and auth.role() = 'authenticated' and not public.is_admin() then
    new.shop_id := null;
  end if;
  return new;
end $$;
drop trigger if exists listings_shop_guard on public.listings;
create trigger listings_shop_guard before insert or update of shop_id on public.listings
  for each row execute function private.listings_shop_guard();
