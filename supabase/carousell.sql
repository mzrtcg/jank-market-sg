-- Carousell cross-posting (applied as migration carousell_crosspost)
alter table public.listings add column if not exists carousell_url text;
alter table public.listings drop constraint if exists listings_carousell_url_check;
alter table public.listings add constraint listings_carousell_url_check check (carousell_url is null or (char_length(carousell_url) <= 300
  and carousell_url ~ '^https://(www\.)?carousell\.(sg|com\.my|com\.hk|ph|com)/p/[A-Za-z0-9._~%-]+/?(\?[A-Za-z0-9._~%&=-]*)?$'));
create table if not exists public.card_reads (id bigint generated always as identity primary key, user_id uuid not null, at timestamptz not null default now());
alter table public.card_reads enable row level security;
create index if not exists card_reads_user_at on public.card_reads (user_id, at desc);
