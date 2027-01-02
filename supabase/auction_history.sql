-- What auctions ended on (edge function auctions). Kept apart from price_history on purpose: a top bid isn't proof anyone paid,
-- graded slabs sit next to raw cards here, and nothing on the site reads this table. Service role only.
create table if not exists public.auction_posts (
  id bigint generated always as identity primary key,
  chat text not null,            -- channel handle, or a group's chat id
  msg_id bigint not null,
  url text,
  seller text,                   -- @channel or @poster
  title text not null,           -- as the post names it
  grade text,                    -- 'PSA 9'; null = raw or not said
  post_text text not null,
  start_bid numeric,
  posted_at timestamptz not null,
  ends_at timestamptz not null,  -- pushed back by anti-snipe bids
  next_check_at timestamptz not null,
  state text not null default 'open' check (state in ('open','ended','no_bids','unclear','gone')),
  final_price numeric check (final_price > 0),
  bids integer,                  -- counted from comments; 0 when the price came from the post alone
  confirmed boolean,             -- the seller replied "yours" / "sold" after the end
  card_name text, card_number text, set_code text, set_name text, ext_card_id text, lang text, card_confidence numeric,
  in_tok integer, out_tok integer,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (chat, msg_id)
);
create index if not exists auction_posts_due on public.auction_posts (next_check_at) where state = 'open';
alter table public.auction_posts enable row level security;

-- Run after the function is deployed: every 30 minutes, the same run token the other importers use.
-- select cron.schedule('auction-prices', '9,39 * * * *', $cron$
--   select net.http_post('https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/auctions', '{}'::jsonb,
--     headers := jsonb_build_object('Content-Type', 'application/json', 'x-run-token', (select token from private.run_tokens where note = 'cron claim check' limit 1)),
--     timeout_milliseconds := 145000);
-- $cron$);
