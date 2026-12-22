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
