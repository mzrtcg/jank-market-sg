-- Applied as migration card_linking (23 Dec 2026). Links unlinked listings to a catalogue card id, hourly (cron 'link-cards'),
-- only when name, set and number agree. private.card_links records every link, so one can be undone.
-- The lookup data is loaded once and is not in this file: private.cat_cards (TCGdex English sets) and private.species
-- (PokeAPI English/Japanese species names). Japanese and Chinese sets come from public.src_cache (filled by cardsrc).
-- A brand-new English set needs its cards added to private.cat_cards before this job can link it.
create table private.cat_cards (ext text primary key, set_name text not null, num text not null, name text not null);
create index on private.cat_cards (lower(set_name), num);
create table private.species (en text not null, ja text not null, primary key (en, ja));
create table private.card_links (listing_id bigint not null, ext_card_id text not null, how text not null, at timestamptz not null default now(), primary key (listing_id, at));
alter table private.cat_cards enable row level security;
alter table private.species enable row level security;
alter table private.card_links enable row level security;

create function private.card_matches() returns table(id bigint, verdict text, ext text) language sql stable security definer set search_path = '' as $$
with a as (select l.id, l.lang, l.card_name, l.set_name, l.set_code, lower(ltrim(split_part(l.card_number,'/',1),'0')) num from public.listings l
   where l.status = 'active' and l.mod_hold = false and l.expires_at > now() and l.claim_state is distinct from 'gone' and l.price > 0 and l.ext_card_id is null),
jpi as (select x->>'code' code, x->>'name' name from public.src_cache s, jsonb_array_elements(s.body) x where s.key = 'jp:index'),
cni as (select x->>'code' code, x->>'name' name, x->>'tid' tid from public.src_cache s, jsonb_array_elements(s.body) x where s.key = 'cn:index'),
jal(a,c) as (values ('Japanese Pokémon 30th Celebration','M6a'),('30th Celebration','M6a'),('SV-M2a','M2a'),('MEGA Dream','M2a'),('SM Promo','SMP'),('S-P Promo','SP'),('SV Promo','SVP'),('DPBP','DPBP')),
jpc as (select a.id, coalesce(
   (select jpi.code from jpi where lower(replace(jpi.code,'-','')) = lower(replace(coalesce(a.set_code,''),'-','')) limit 1),
   (select jal.c from jal where jal.a = a.set_name),
   (select jpi.code from jpi where lower(replace(jpi.code,'-','')) = lower(replace(coalesce(a.set_name,''),' ','')) limit 1),
   (select jpi.code from jpi where lower(jpi.name) = lower(coalesce(a.set_name,'')) limit 1)) code from a where a.lang = 'JP'),
eal(a,n) as (values ('MEG','Mega Evolution'),('ASC','Ascended Heroes'),('CRI','Chaos Rising'),('DLR','Delta Reign'),('PBL','Pitch Black'),('DRI','Destined Rivals'),('PRE','Prismatic Evolutions'),('LO','Lost Origin'),('JTG','Journey Together'),('PAR','Paradox Rift'),('HS Call of Legends','Call of Legends'),('EX Hidden Legends','Hidden Legends'),('SM Unified Minds','Unified Minds'),('EX FireRed & LeafGreen','FireRed & LeafGreen'),('EX Ruby & Sapphire','Ruby & Sapphire'),('30th Celebration: Illustration Rare','30th Celebration'),('Generations: Radiant Collection','Generations'),('Generations Radiant Collection','Generations'),('Pokemon GO','Pokémon GO')),
hit as (
  select a.id, 'jp/' || j.code || '-' || regexp_replace(x->>'num', '^0+(?=\d)', '') ext, x->>'name' cat
    from a join jpc j on j.id = a.id join public.src_cache s on s.key = 'jp:set:' || j.code, jsonb_array_elements(s.body) x where lower(ltrim(x->>'num','0')) = a.num
  union all
  select a.id, 'cn/' || c.code || '-' || regexp_replace(x->>'num', '^0+(?=\d)', ''), x->>'name'
    from a join lateral (select * from cni where upper(cni.code) = upper(coalesce(a.set_code, a.set_name)) or lower(cni.name) = lower(a.set_name) limit 1) c on true
    join public.src_cache s on s.key = 'cn:set:' || c.tid, jsonb_array_elements(s.body) x where a.lang = 'CN' and lower(ltrim(x->>'num','0')) = a.num
  union all
  select a.id, e.ext, e.name from a left join eal on eal.a = coalesce(a.set_name, a.set_code)
    join private.cat_cards e on lower(e.set_name) = lower(coalesce(eal.n, a.set_name, a.set_code)) and e.num = a.num where a.lang = 'EN'),
v as (select a.id, a.num, h.ext, h.cat, case
    when h.ext is null then null
    when coalesce(h.cat,'') ~ '[^\x01-\x7FéÉ’]' then
      case when exists (select 1 from private.species sp where strpos(h.cat, sp.ja) > 0 and strpos(lower(a.card_name), sp.en) > 0) then 'sure'
           when exists (select 1 from private.species sp where strpos(h.cat, sp.ja) > 0) then 'name differs' else 'unchecked' end
    when regexp_replace(regexp_replace(lower(translate(a.card_name,'éÉ’','ee''')), '\(.*?\)|\[.*?\]|\m(sar|sir|ar|sr|ur|reverse holo|holo|151|full art)\M', '', 'g'), '[^a-z0-9]', '', 'g')
       = regexp_replace(lower(translate(h.cat,'éÉ’','ee''')), '[^a-z0-9]', '', 'g') then 'sure'
    else 'name differs' end verdict
  from a left join hit h on h.id = a.id)
select v.id,
  case when count(v.ext) = 0 then case when coalesce(max(v.num),'') = '' then 'no card number' else 'not found' end
       when count(distinct v.ext) filter (where v.verdict = 'sure') = 1 then 'sure'
       when bool_or(v.verdict = 'name differs') then 'name differs' else 'unchecked' end,
  case when count(distinct v.ext) filter (where v.verdict = 'sure') = 1 then max(v.ext) filter (where v.verdict = 'sure') else max(v.ext) end
from v group by v.id
$$;

create function private.link_cards() returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  with m as (select * from private.card_matches() c where c.verdict = 'sure' and char_length(c.ext) <= 40),
  u as (update public.listings l set ext_card_id = m.ext from m where l.id = m.id and l.ext_card_id is null returning l.id, l.ext_card_id)
  insert into private.card_links (listing_id, ext_card_id, how) select u.id, u.ext_card_id, 'auto: name, set and number agree' from u;
  get diagnostics n = row_count;
  return n;
end $$;

select cron.schedule('link-cards', '37 * * * *', 'select private.link_cards()');
