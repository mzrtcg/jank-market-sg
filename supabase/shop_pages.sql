-- What a verified shop may customise on its own public page. Who is verified (name, UEN, hours, links) stays in
-- verified_shops, which only an admin can write.
create table public.shop_pages (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  tagline text check (char_length(tagline) <= 90),
  about text check (char_length(about) <= 600),
  note text check (char_length(note) <= 200),
  colour text check (colour ~ '^#[0-9a-f]{6}$'),
  banner_url text,
  avatar_url text,
  postage text check (char_length(postage) <= 200),
  payment text check (char_length(payment) <= 200),
  updated_at timestamptz not null default now(),
  -- pictures must be the shop's own uploads, never a link to somewhere else
  check (banner_url is null or banner_url like 'https://zxbnbssnxctzyghhwjxx.supabase.co/storage/v1/object/public/photos/' || user_id::text || '/%'),
  check (avatar_url is null or avatar_url like 'https://zxbnbssnxctzyghhwjxx.supabase.co/storage/v1/object/public/photos/' || user_id::text || '/%')
);
alter table public.shop_pages enable row level security;
create policy "verified shop pages are public" on public.shop_pages for select
  using (exists (select 1 from public.verified_shops v where v.user_id = shop_pages.user_id));
create policy "a verified shop adds its own page" on public.shop_pages for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.verified_shops v where v.user_id = (select auth.uid())));
create policy "a verified shop edits its own page" on public.shop_pages for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.verified_shops v where v.user_id = (select auth.uid())));
create policy "admins manage shop pages" on public.shop_pages for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.shop_pages from anon, authenticated;
grant select on public.shop_pages to anon, authenticated;
grant insert, update, delete on public.shop_pages to authenticated;

-- Bulk buying is optional per shop (off unless the shop switches it on).
alter table public.shop_pages
  add column bulk boolean not null default false,
  add column rate_en numeric(8,2) check (rate_en >= 0),
  add column rate_jp numeric(8,2) check (rate_jp >= 0),
  add column rate_holo numeric(8,2) check (rate_holo >= 0),
  add column rate_ex numeric(8,2) check (rate_ex >= 0);

-- A shop's own list of what it buys: [{n: name, p: price, u: "each"|"100"|"1000"|"kg", c: condition}].
alter table public.shop_settings add column buy_options jsonb
  check (buy_options is null or case when jsonb_typeof(buy_options) = 'array' then jsonb_array_length(buy_options) <= 20 and length(buy_options::text) <= 4000 else false end);
alter table public.shop_pages add column buy_options jsonb
  check (buy_options is null or case when jsonb_typeof(buy_options) = 'array' then jsonb_array_length(buy_options) <= 20 and length(buy_options::text) <= 4000 else false end);
