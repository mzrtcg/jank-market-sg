-- Applied as migration `seo_targets`: keyword targets the Growth/SEO agent refines each week.
create table if not exists public.seo_targets (
  slug text primary key, card_name text, listed int, alerts int, score int,
  sets text[], gaps text[], page_title text, page_desc text,
  first_seen timestamptz default now(), checked_at timestamptz default now());
alter table public.seo_targets enable row level security;  -- no policies: service role only
-- Also applied: price_cards_tolerate_set_typos (first 4 letters of a set word match, so "shinning" finds Shining).
