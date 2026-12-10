-- Listing sources + import inbox (applied live). See README "Imports".
alter table public.listings add column if not exists source text not null default 'site';
alter table public.listings add constraint listings_source_fmt check (source ~ '^[a-z0-9_-]{1,20}$');
alter table public.listings add column if not exists source_url text;
alter table public.listings add constraint listings_source_url_fmt check (source_url is null or (source_url ~ '^https://' and char_length(source_url) <= 300));
alter table public.listings add column if not exists source_name text;
alter table public.listings add constraint listings_source_name_len check (char_length(source_name) <= 60);
create table if not exists public.import_sources (
  id bigint generated always as identity primary key, kind text not null default 'telegram' check (kind ~ '^[a-z0-9_-]{1,20}$'),
  handle text not null check (handle ~ '^[A-Za-z0-9_]{3,64}$'), label text, active boolean not null default true, created_at timestamptz not null default now(), unique (kind, handle));
alter table public.import_sources enable row level security;
create policy "admins manage import sources" on public.import_sources for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.import_sources to authenticated;
create table if not exists public.import_inbox (
  id bigint generated always as identity primary key, source text not null, source_name text, source_url text not null unique,
  posted_at timestamptz, text text, price numeric(10,2), qty int, images text[] not null default '{}',
  status text not null default 'new' check (status in ('new', 'published', 'skipped')),
  listing_id bigint references public.listings(id) on delete set null, created_at timestamptz not null default now());
alter table public.import_inbox enable row level security;
create policy "admins manage import inbox" on public.import_inbox for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, update, delete on public.import_inbox to authenticated;
-- AI reading of each imported photo + run tokens for scheduled/test runs
alter table public.import_inbox add column if not exists ai jsonb;
create table if not exists private.run_tokens (token text primary key, note text, expires_at timestamptz not null default now() + interval '1 hour');
create or replace function public.check_run_token(t text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.run_tokens where token = t and expires_at > now()) $$;
revoke all on function public.check_run_token(text) from public, anon, authenticated;
grant execute on function public.check_run_token(text) to service_role;
