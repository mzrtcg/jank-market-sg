-- Applied as migration `seo_ranking`: the searches the Growth/SEO agent watches, and the page copy it writes.
create table if not exists public.seo_keywords (
  phrase text primary key, path text not null, kind text not null, words text[] not null default '{}',
  gaps text[] not null default '{}', page_title text, checked_at timestamptz not null default now());
alter table public.seo_keywords enable row level security;  -- no policies: service role only
create table if not exists public.seo_copy (
  path text primary key, title text, description text, intro text, updated_at timestamptz not null default now());
alter table public.seo_copy enable row level security;
-- the site build reads it with the public key: it is text that goes on public pages. Only the service role writes.
create policy seo_copy_read on public.seo_copy for select to anon, authenticated using (true);
