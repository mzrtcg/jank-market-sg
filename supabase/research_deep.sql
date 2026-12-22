-- Deep research (Dec 2026). Applied as migration `research_deep`. Service role only.
-- The competitor watchlist, kept and compared run to run.
create table if not exists public.research_watch (
  name text primary key,
  url text,
  sells text, buys text, shipping text, offers text, gets_customers text, weak_spots text,
  page_meta text,
  page_prices text,
  checked_at timestamptz,
  changed_at timestamptz,
  added_at timestamptz not null default now()
);
alter table public.research_watch enable row level security;
-- One row per stage of a deep run: what was gathered or written, and what it cost.
create table if not exists public.research_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  run text not null, stage text not null,
  data jsonb, in_tok int, out_tok int, searches int, usd numeric,
  unique (run, stage)
);
alter table public.research_runs enable row level security;
insert into public.research_watch (name, url) values
  ('Bulk Supplies TCG', 'https://bulksuppliestcg.com/pokemon/set/surging-sparks/'),
  ('Cardian', 'https://cardian.sg/')
on conflict do nothing;
