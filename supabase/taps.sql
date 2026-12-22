-- Tap counter: how often visitors press Claim / a post link / a seller contact / Add to basket.
-- No IP or account is stored, only a salted hash that changes daily, so one person counts once per card per day.
-- The owner's own taps and sellers tapping their own cards are not counted. Read by admins only (tap_stats).
create table private.taps (
  id bigint generated always as identity primary key,
  day date not null default (now() at time zone 'Asia/Singapore')::date,
  who text not null,
  kind text not null check (kind in ('claim', 'post', 'contact', 'basket')),
  listing_id bigint,
  seller_id uuid
);
create unique index taps_once on private.taps (day, who, kind, coalesce(listing_id, 0), coalesce(seller_id, '00000000-0000-0000-0000-000000000000'::uuid));
create table private.tap_salt (s text not null);
insert into private.tap_salt values (gen_random_uuid()::text || gen_random_uuid()::text);
alter table private.taps enable row level security;
alter table private.tap_salt enable row level security;

create function public.log_tap(p_kind text, p_listing bigint default null, p_seller uuid default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare h json := nullif(current_setting('request.headers', true), '')::json;
  d date := (now() at time zone 'Asia/Singapore')::date; ip text; w text; s uuid;
begin
  if p_kind is null or p_kind not in ('claim', 'post', 'contact', 'basket') then return; end if;
  if p_listing is not null then select seller_id into s from public.listings where id = p_listing;
  else select id into s from public.profiles where id = p_seller; end if;
  if s is null or s = auth.uid() or coalesce(public.is_admin(), false) then return; end if;
  ip := coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1), 'unknown');
  select md5(t.s || ip || d::text) into w from private.tap_salt t;
  if (select count(*) from private.taps where day = d and who = w) >= 200 then return; end if;
  insert into private.taps (day, who, kind, listing_id, seller_id) values (d, w, p_kind, p_listing, s) on conflict do nothing;
end $$;

create function public.tap_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; since date := (now() at time zone 'Asia/Singapore')::date - (greatest(1, least(p_days, 365)) - 1);
begin
  if not coalesce(public.is_admin(), false) then raise exception 'admins only'; end if;
  with t as (select * from private.taps where day >= since)
  select jsonb_build_object(
    'total', (select count(*) from t),
    'people', (select count(distinct (day, who)) from t),
    'kinds', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from t group by kind) k),
    'cards', (select coalesce(jsonb_agg(x order by x.n desc), '[]') from (
        select l.id, l.card_name, l.set_code, l.card_number, l.price, coalesce(l.source_name, p.display_name) seller, count(*) n
        from t join public.listings l on l.id = t.listing_id left join public.profiles p on p.id = l.seller_id
        group by l.id, p.display_name order by count(*) desc limit 25) x),
    'sellers', (select coalesce(jsonb_agg(x order by x.n desc), '[]') from (
        select coalesce(l.source_name, p.display_name) seller, count(*) n
        from t left join public.listings l on l.id = t.listing_id left join public.profiles p on p.id = t.seller_id
        group by 1 order by count(*) desc limit 15) x)) into r;
  return r;
end $$;

revoke all on function public.log_tap(text, bigint, uuid), public.tap_stats(integer) from public, anon, authenticated;
grant execute on function public.log_tap(text, bigint, uuid) to anon, authenticated;
grant execute on function public.tap_stats(integer) to authenticated;
