-- Applied as migration price_split_sets (23 Dec 2026).
-- Cards sharing a name, number and language are shown separately when their catalogue ids prove they are different cards.
create function private.ext_norm(e text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(regexp_replace(replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(lower(e), '^30th-', 'me55-'), '^sv10\.5b-', 'zsv10pt5-'), '^sv10\.5w-', 'rsv10pt5-'), '^swsh10\.5-', 'pgo-'), '^swsh4\.5-', 'swsh45-'),
    'pt5', '.5'), '^(sv|me|swsh)0+', '\1'), '-0+(?=\d)', '-')
$$;

drop function public.price_cards(text, text, integer, integer, text), public.price_detail(text, text, text),
  private.price_cards(text, text, integer, integer, text), private.price_detail(text, text, text);

create function private.price_cards(q text, sort text, lim integer, off integer, lang_f text)
returns table(card_key text, card_name text, set_name text, num text, lang text, ext_card_id text, image_url text, active_n bigint, lo numeric, med numeric, hi numeric, sold_n bigint, tcg jsonb, total bigint, split_key text)
language sql stable security definer set search_path = '' as $$
  with n as (select btrim(regexp_replace(lower(translate(left(coalesce(q,''), 60), 'éÉ’‘', 'ee''''')), '[^a-z0-9]+', ' ', 'g')) k),
  nw as (select n.k, coalesce(array(select w from unnest(string_to_array(n.k, ' ')) w where w <> '' and w not in ('sir','sar','ar','sr','ur','hr','rr','rare','holo','full','art','special','illustration')), '{}') w from n),
  sa as (select lower(s.set_name) sn, array_agg(distinct regexp_replace(lower(s.set_code), '[^a-z0-9]+', '', 'g')) codes
    from public.listings s where s.set_code is not null and s.set_name is not null and lower(s.set_code) <> lower(s.set_name) group by 1),
  act as (select l.*, coalesce(ltrim(split_part(l.card_number,'/',1),'0'),'') cnum from public.listings l
    where l.status = 'active' and l.mod_hold = false and l.expires_at > now() and l.claim_state is distinct from 'gone' and l.price > 0),
  his as (select ph.card_key, ph.lang, ph.card_name, coalesce(ltrim(split_part(ph.card_number,'/',1),'0'),'') cnum, x.ext_card_id, x.set_name
    from public.price_history ph left join public.listings x on x.id = ph.listing_id where ph.outcome in ('sold','gone')),
  multi as (select a.card_key, a.lang, a.cnum from act a group by 1,2,3 having count(distinct private.ext_norm(a.ext_card_id)) > 1),
  lg as (select a.card_key, a.lang, a.cnum num,
      case when m.card_key is null then '' else coalesce(private.ext_norm(a.ext_card_id), 'set:' || lower(coalesce(a.set_name,''))) end sk,
      max(a.card_name) card_name, (array_agg(a.set_name order by length(a.set_name) desc nulls last))[1] set_name, max(a.ext_card_id) ext,
      count(*) active_n, min(a.price) lo, percentile_cont(0.5) within group (order by a.price) med, max(a.price) hi
    from act a left join multi m on m.card_key = a.card_key and m.lang = a.lang and m.cnum = a.cnum group by 1,2,3,4),
  h as (select s.card_key, s.lang, s.cnum num,
      case when m.card_key is null then '' else coalesce(private.ext_norm(s.ext_card_id), 'set:' || lower(coalesce(s.set_name,''))) end sk,
      max(s.card_name) card_name, count(*) sold_n
    from his s left join multi m on m.card_key = s.card_key and m.lang = s.lang and m.cnum = s.cnum group by 1,2,3,4),
  j as (select coalesce(lg.card_key, h.card_key) card_key, coalesce(lg.card_name, h.card_name) card_name, lg.set_name, coalesce(lg.num, h.num) num, coalesce(lg.lang, h.lang) lang,
      lg.ext ext_card_id, coalesce(lg.active_n,0) active_n, lg.lo, lg.med, lg.hi, coalesce(h.sold_n,0) sold_n, coalesce(lg.sk, h.sk) sk
    from lg full join h on h.card_key = lg.card_key and h.lang = lg.lang and h.num = lg.num and h.sk = lg.sk),
  f as (select j.*, t.image image_url, case when t.ext_card_id is null then null else jsonb_build_object('prices', t.prices, 'url', t.url, 'cm', t.cm) end tcg
    from j left join public.tcg_prices t on t.ext_card_id = j.ext_card_id
      left join sa on sa.sn = lower(coalesce(j.set_name,'')), nw n
    where (n.k = '' or j.card_key like n.k || '%' or j.card_key like '% ' || n.k || '%'
           or (cardinality(n.w) > 0 and not exists (select 1 from unnest(n.w) x where not ((' ' || j.card_key) like '% ' || x || '%' or (' ' || lower(coalesce(j.set_name,''))) like '% ' || x || '%' or j.num = x or x = any(coalesce(sa.codes, '{}')) or (length(x) >= 5 and (' ' || lower(coalesce(j.set_name,''))) like '% ' || left(x,4) || '%')))))
      and (lang_f is null or j.lang = lang_f))
  select f.card_key, f.card_name, f.set_name, f.num, f.lang, f.ext_card_id, f.image_url, f.active_n, f.lo, f.med, f.hi, f.sold_n, f.tcg, count(*) over () total, f.sk
  from f order by
    case when sort = 'high' then f.med end desc nulls last, case when sort = 'low' then f.med end asc nulls last,
    case when sort = 'sold' then f.sold_n end desc nulls last, case when sort = 'name' then f.card_name end asc,
    f.active_n desc, f.card_name
  limit least(greatest(lim,1),96) offset greatest(off,0)
$$;

create function private.price_detail(p_key text, p_num text, p_lang text, p_ext text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with act as (select l.id, l.price, l.condition, l.variant, l.created_at, l.source, nullif(btrim(l.source_name),'') seller from public.listings l where l.card_key = p_key and l.lang = p_lang and coalesce(ltrim(split_part(l.card_number,'/',1),'0'),'') = coalesce(p_num,'')
      and l.status = 'active' and l.mod_hold = false and l.expires_at > now() and l.claim_state is distinct from 'gone' and l.price > 0
      and (coalesce(p_ext,'') = '' or coalesce(private.ext_norm(l.ext_card_id), 'set:' || lower(coalesce(l.set_name,''))) = p_ext)),
  his as (select h.* from public.price_history h left join public.listings x on x.id = h.listing_id where h.card_key = p_key and h.lang = p_lang and coalesce(ltrim(split_part(h.card_number,'/',1),'0'),'') = coalesce(p_num,'') and h.outcome in ('sold','gone')
      and (coalesce(p_ext,'') = '' or coalesce(private.ext_norm(x.ext_card_id), 'set:' || lower(coalesce(x.set_name,''))) = p_ext))
  select jsonb_build_object(
    'active', (select jsonb_build_object('n', count(*), 'min', min(price), 'p25', percentile_cont(0.25) within group (order by price), 'median', percentile_cont(0.5) within group (order by price), 'p75', percentile_cont(0.75) within group (order by price), 'max', max(price)) from act),
    'conds', coalesce((select jsonb_agg(jsonb_build_object('c', c, 'n', n, 'min', mn, 'median', md) order by array_position(array['NM','LP','MP','HP','DMG'], c)) from
        (select condition c, count(*) n, min(price) mn, percentile_cont(0.5) within group (order by price) md from act where condition in ('NM','LP','MP','HP','DMG') group by condition) x), '[]'::jsonb),
    'sold_conds', coalesce((select jsonb_agg(jsonb_build_object('c', c, 'n', n, 'median', md)) from
        (select condition c, count(*) n, percentile_cont(0.5) within group (order by price) md from his where condition in ('NM','LP','MP','HP','DMG') group by condition) y), '[]'::jsonb),
    'listings', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'price', price, 'condition', condition, 'variant', variant, 'seller', seller, 'where', case when source in ('tgphoto','telegram') then 'Telegram' when source = 'carousell' then 'Carousell' else 'Janks Market' end) order by price) from (select * from act order by price limit 8) a), '[]'::jsonb),
    'sold', (select jsonb_build_object('n', count(*), 'median', percentile_cont(0.5) within group (order by price)) from his),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('price', price, 'condition', condition, 'variant', variant, 'at', at,
        'where', case when source in ('tgphoto','telegram') then 'Telegram' when source = 'carousell' then 'Carousell' else 'Janks Market' end) order by at desc) from (select * from his order by at desc limit 10) r), '[]'::jsonb),
    'act_rows', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'price', price, 'condition', condition, 'variant', variant, 'seller', seller,
        'where', case when source in ('tgphoto','telegram') then 'Telegram' when source = 'carousell' then 'Carousell' else 'Janks Market' end) order by price) from (select * from act order by price limit 200) a2), '[]'::jsonb),
    'sold_rows', coalesce((select jsonb_agg(jsonb_build_object('price', price, 'condition', condition, 'variant', variant, 'at', at,
        'where', case when source in ('tgphoto','telegram') then 'Telegram' when source = 'carousell' then 'Carousell' else 'Janks Market' end) order by at desc) from (select * from his order by at desc limit 100) r2), '[]'::jsonb))
$$;

create function public.price_cards(q text default '', sort text default 'listed', lim integer default 48, off integer default 0, lang_f text default null)
returns table(card_key text, card_name text, set_name text, num text, lang text, ext_card_id text, image_url text, active_n bigint, lo numeric, med numeric, hi numeric, sold_n bigint, tcg jsonb, total bigint, split_key text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.price_limit();
  return query select * from private.price_cards(q, sort, lim, least(off, 480), lang_f);
end $$;

create function public.price_detail(p_key text, p_num text, p_lang text, p_ext text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.price_limit();
  return private.price_detail(p_key, p_num, p_lang, p_ext);
end $$;

revoke all on function public.price_cards(text, text, integer, integer, text), public.price_detail(text, text, text, text) from public;
grant execute on function public.price_cards(text, text, integer, integer, text), public.price_detail(text, text, text, text) to anon, authenticated, service_role;
