-- Cache for the cardsrc edge function (Japanese set lists from limitlesstcg.com). Only the function (service role) can read it.
create table if not exists public.src_cache (key text primary key, body jsonb not null, at timestamptz not null default now());
alter table public.src_cache enable row level security;
revoke all on public.src_cache from anon, authenticated;
