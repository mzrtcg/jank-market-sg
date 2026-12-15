-- Card name check: fill public.card_names from TCGdex's English card list and use it in known_card().
-- base form: drop owner/region/mechanic prefixes and ex/V/VMAX/GX-style suffixes, so "Snorlax VMAX", "Mega Dragalge ex"
-- and "Erika's Oddish" all also count as their Pokémon ("snorlax", "dragalge", "oddish").
create or replace function public.card_base(k text) returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(coalesce(k, ''),
    '^((mega|radiant|shiny|dark|light|ancient|hisuian|galarian|alolan|paldean|team rocket s|team aqua s|team magma s|[a-z]+ s) )+', ''),
    '( (ex|gx|v|vmax|vstar|v union|break|lv x|prime|legend|star|delta|tag team|sp|fb|gl|g|c|4|e))+$', ''))
$$;
create or replace function public.known_card(k text) returns boolean language sql stable set search_path = '' as $$
  select coalesce(k, '') <> '' and exists (select 1 from public.card_names where name_key in (k, public.card_base(k)))
$$;
-- load names from a finished pg_net request (the TCGdex list: [{id, localId, name, image}, ...])
create or replace function private.load_card_names(req bigint) returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  with r as (select content::jsonb j from net._http_response where id = req and status_code = 200),
  k as (select distinct public.norm_key(e->>'name') k from r, jsonb_array_elements(r.j) e where coalesce(e->>'name', '') <> ''),
  b as (select k from k union select public.card_base(k) from k)
  insert into public.card_names(name_key) select k from b where k <> '' on conflict do nothing;
  get diagnostics n = row_count; return n;
end $$;
-- weekly refresh for new sets: fetch at 03:00 SGT Monday, load ten minutes later
create or replace function private.fetch_card_names() returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.import_settings(key, value) values ('card_names_req', net.http_get('https://api.tcgdex.net/v2/en/cards', timeout_milliseconds => 60000)::text)
  on conflict (key) do update set value = excluded.value;
end $$;
select cron.schedule('card-names-fetch', '0 19 * * 0', $$select private.fetch_card_names()$$);
select cron.schedule('card-names-load', '10 19 * * 0', $$select private.load_card_names((select value::bigint from public.import_settings where key = 'card_names_req'))$$);
