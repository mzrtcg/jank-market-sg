-- Research agent (Dec 2026). Weekly: refresh which artists / Pokémon / playable commons collectors want,
-- check the owner's personal collection (research only, never listed) and live listings against it,
-- feed picks to the grading watch, and leave one note in bot_log for the 9:40 PM evening digest.

-- Live reference list. gradewatch reads it on top of its built-in lists. kind: artist (key = lower-case name),
-- species (key = National Dex number), playable (key = lower-case card name).
create table if not exists public.research_ref (
  kind text not null check (kind in ('artist', 'species', 'playable')),
  key text not null,
  weight int not null default 2,
  note text,
  source text not null default 'seed',
  updated_at timestamptz not null default now(),
  primary key (kind, key)
);
alter table public.research_ref enable row level security;

-- Owner's personal collection (Dex TCG export). Research only: nothing reads this to list or sell.
create table if not exists public.owner_collection (
  dex_id text not null,
  variant text not null,          -- n normal, h holo, r reverse, p poke ball, f 1st edition
  lang text,                      -- en / ja / null when TCGdex has no matching id
  tcgdex_id text,                 -- id on TCGdex in that language, e.g. sv03.5-025, M6-001
  rarity_class text,              -- c common/uncommon, R plain rare, H hit
  loaded_at timestamptz not null default now(),
  primary key (dex_id, variant)
);
alter table public.owner_collection enable row level security;

-- What the Research agent picked and when, so it only reports new picks.
create table if not exists public.research_picks (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  source text not null check (source in ('owned', 'listing')),
  ext_card_id text not null,
  name text,
  score int,
  reasons text[],
  raw_usd numeric,
  unique (source, ext_card_id)
);
alter table public.research_picks enable row level security;

-- Seed: the artists gradewatch already knows plus the Dec 2026 additions, top-tier and fan-favourite species,
-- and the playable commons TCGplayer's July 2026 "most expensive bulk" list named.
insert into public.research_ref (kind, key, weight, note) select 'artist', a, 2, null from unnest(array[
  'mitsuhiro arita','yuu nishida','atsushi furusawa','narumi sato','kouki saitou','akira komayama','5ban graphics','shigenori negishi',
  'aky cg works','sanosuke sakuma','ryuta fuse','tomokazu komiya','naoki saito','sowsow','saya tsuruta','mizue','kawayoo','you iribi',
  'hideki ishikawa','midori harada','ken sugimori','planeta tsuji','teeziro','shin nagasawa','oswaluigi','anesaki dynamic','gidora',
  'jerky','eske yoshinob','toyste beach','kirisaki','nelnal','nagimiso','satoshi shirai','kagemaru himeno','takumi wada',
  'souichirou gunjima','tika matsuno','hasuno','ayaka yoshida','shinji kanda','danciao','akira egawa','yoroyuki echigawa','kantaro',
  'atsuko nishida','yuka morii','tokiya']) a on conflict do nothing;
insert into public.research_ref (kind, key, weight) select 'species', d::text, 3 from unnest(array[6,25,133,150,151,197,249,384,94,448,282,658,143,243]) d on conflict do nothing;
insert into public.research_ref (kind, key, weight) select 'species', d::text, 2 from unnest(array[1,3,4,5,7,9,38,39,54,59,104,130,131,134,135,136,149,155,175,196,244,245,250,380,381,445,470,471,487,493,570,700,745,778,1007,1008,79,92,93,131]) d on conflict do nothing;
insert into public.research_ref (kind, key, weight) select 'playable', p, 2 from unnest(array['slowpoke','dunsparce','hilda','mist energy','night stretcher','metang']) p on conflict do nothing;

insert into public.agents (key, name, dept, kind, cron_jobs, fn, enabled, wired, planned, note, est_cost, sort, status)
values ('research', 'Research', 'Shared tools', 'ai', array['research-weekly'], 'research', true, true, false,
  'Weekly: refreshes popular artists and Pokémon, checks your collection and live listings, feeds picks to the grading watch',
  'about US$1/month (one short Claude call with 3 web searches a week)', 30, 'idle')
on conflict (key) do update set name = excluded.name, dept = excluded.dept, kind = excluded.kind, cron_jobs = excluded.cron_jobs,
  fn = excluded.fn, wired = true, planned = false, note = excluded.note, est_cost = excluded.est_cost, updated_at = now();

-- Sundays 8:30 PM Singapore (12:30 UTC), before the 9:40 PM evening note.
select cron.unschedule('research-weekly') where exists (select 1 from cron.job where jobname = 'research-weekly');
select cron.schedule('research-weekly', '30 12 * * 0', $$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/research', headers:=jsonb_build_object('x-hook-secret',(select hook_secret from private.agent_config where id=1),'content-type','application/json'), body:='{}'::jsonb, timeout_milliseconds:=150000)$$);
