-- Meetup info lives on each listing, so the Browse "meetup" filter works for listings that aren't tied to one seller's profile
-- (Carousell listings carry the meetup spots from their own description).
-- Ordinary listings copy their seller's profile meetups and follow it when the seller edits their profile.
alter table public.listings
  add column if not exists meet_lines text[],
  add column if not exists meet_region text,
  add column if not exists meet_spots text;
alter table public.listings drop constraint if exists listings_meet_fmt;
alter table public.listings add constraint listings_meet_fmt check (
  (meet_lines is null or (cardinality(meet_lines) <= 6 and meet_lines <@ array['EW','NS','NE','CC','DT','TE']))
  and (meet_region is null or meet_region in ('North','North-East','East','West','Central'))
  and (meet_spots is null or char_length(meet_spots) <= 120));

-- new listings: copy the seller's meetups unless the listing brought its own (Carousell)
create or replace function private.listing_meetups() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.source, 'site') <> 'carousell' then
    select p.mrt_lines, p.region, p.meet_spots into new.meet_lines, new.meet_region, new.meet_spots from public.profiles p where p.id = new.seller_id;
  end if;
  return new;
end $$;
drop trigger if exists listings_meetups on public.listings;
create trigger listings_meetups before insert on public.listings for each row execute function private.listing_meetups();

-- a seller edits their meetups: their own listings follow
create or replace function private.profile_meetups() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.mrt_lines is distinct from old.mrt_lines or new.region is distinct from old.region or new.meet_spots is distinct from old.meet_spots then
    update public.listings set meet_lines = new.mrt_lines, meet_region = new.region, meet_spots = new.meet_spots
     where seller_id = new.id and coalesce(source, 'site') <> 'carousell';
  end if;
  return new;
end $$;
drop trigger if exists profiles_meetups on public.profiles;
create trigger profiles_meetups after update on public.profiles for each row execute function private.profile_meetups();

-- backfill
update public.listings l set meet_lines = p.mrt_lines, meet_region = p.region, meet_spots = p.meet_spots
  from public.profiles p where p.id = l.seller_id and coalesce(l.source, 'site') <> 'carousell';
create index if not exists listings_meet_lines_idx on public.listings using gin (meet_lines);

-- saved-search alerts match on the listing's own meetup lines
do $$ declare d text := pg_get_functiondef('private.match_alerts'::regproc);
begin
  if position('select mrt_lines into lines from public.profiles where id = new.seller_id;' in d) > 0 then
    execute replace(d, 'select mrt_lines into lines from public.profiles where id = new.seller_id;', 'lines := new.meet_lines;   -- the listing''s own meetup lines (Carousell listings carry their own)');
  end if;
end $$;
