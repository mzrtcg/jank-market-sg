-- Verified shops. A separate table so a seller can't verify themselves by editing their profile: only an admin can write.
create table public.verified_shops (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  shop_name text not null check (char_length(shop_name) between 2 and 60),
  uen text not null check (uen ~ '^[0-9A-Z]{9,10}$'),
  address text check (char_length(address) <= 160),
  hours text check (char_length(hours) <= 120),
  website text check (website ~ '^https://[^\s<>"]{3,180}$'),
  instagram text check (instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  verified_at timestamptz not null default now()
);
alter table public.verified_shops enable row level security;
create policy "verified shops are public" on public.verified_shops for select using (true);
create policy "admins manage verified shops" on public.verified_shops for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.verified_shops from anon, authenticated;
grant select on public.verified_shops to anon, authenticated;
grant insert, update, delete on public.verified_shops to authenticated;
