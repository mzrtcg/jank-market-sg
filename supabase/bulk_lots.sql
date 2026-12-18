-- Bulk-lot leads: Sourcing (lotintake) logs "WTS ... bulk/jank/lot" posts the Telegram reader forwards; Valuation (valuation) prices them
-- per 100 cards and asks Finance. sourcing_examples holds your good/bad verdicts so the agents can learn what a good deal looks like.
create table public.lots (
  id bigserial primary key, at timestamptz not null default now(),
  chat_id bigint, msg_id bigint, topic int, chat_title text, seller text, link text, post_text text,
  price numeric, est_low int, est_high int, confidence text, lang text, contents text,
  status text not null default 'new' check (status in ('new','valued','proposed','skipped')),
  valuation jsonb, decision_id bigint,
  unique (chat_id, msg_id)
);
create table public.sourcing_examples (
  id bigserial primary key, at timestamptz not null default now(), lot_id bigint references public.lots(id) on delete set null,
  title text not null, price numeric, est_count int, verdict text not null check (verdict in ('good','bad','unsure')), note text
);
alter table public.lots enable row level security; alter table public.sourcing_examples enable row level security;
create policy admin_all on public.lots for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admin_all on public.sourcing_examples for all to authenticated using (public.is_owner()) with check (public.is_owner());

update public.agents set planned = false, wired = true, note = 'Finds bulk-lot posts and logs them as leads (runs inside the Telegram reader)' where key = 'sourcing';
update public.agents set planned = false, wired = true, fn = 'valuation', kind = 'free', note = 'Price per 100 cards vs local bulk prices, then asks Finance' where key = 'valuation';
