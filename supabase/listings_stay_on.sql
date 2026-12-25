-- Listings stay on: no more expiry. NOT APPLIED YET. Run it once, by hand, in the Supabase SQL editor (running it again does no harm).
-- Everything that decides what buyers see (site, bots, price pages, the read rule) checks "expires_at is still ahead". Rather than take that
-- check out of every place, each listing's date is now the end of the year 9999, whatever the site or a function sends.
-- A listing then comes down only when it's marked sold, hidden, deleted, held, replaced by a repost, or its Telegram post is deleted or crossed out.
-- Listings that have ALREADY expired when this runs stay off: they become hidden, with a note saying why. Their seller can relist them.
-- More expire every day, so the sooner this runs, the fewer are left off.
begin;

create or replace function public.touch_listing() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.expires_at := '9999-12-31 00:00:00+00';   -- not 'infinity': browsers can't read that as a date
  return new;
end $$;
alter table public.listings alter column expires_at set default '9999-12-31 00:00:00+00';

-- the old dates, kept only so this can be undone (private: nobody can read it through the site)
create table if not exists private.listings_old_expiry (id bigint primary key, expires_at timestamptz not null, was_off boolean not null default false);
alter table private.listings_old_expiry enable row level security;
revoke all on private.listings_old_expiry from public, anon, authenticated;
insert into private.listings_old_expiry (id, expires_at, was_off)
  select id, expires_at, expires_at <= now() from public.listings where status = 'active' and expires_at < '9999-01-01' on conflict (id) do nothing;

-- triggers off for these two updates, so listings don't all look freshly edited or go to the AI scan
alter table public.listings disable trigger user;
update public.listings set status = 'hidden', mod_note = 'Hidden: it had expired before listings were set to stay on'
  where status = 'active' and expires_at <= now();
update public.listings set expires_at = '9999-12-31 00:00:00+00' where status = 'active' and expires_at < '9999-01-01';
alter table public.listings enable trigger user;

update public.agents set note = 'Weekly: sellers with no contact' where key = 'seller_success';
commit;

-- To undo (listings go back to their old dates, and the ones hidden above to expired; ones added or relisted since get 60 days from now), run this, without the dashes:
-- begin;
-- create or replace function public.touch_listing() returns trigger language plpgsql set search_path = '' as $$
-- begin
--   new.updated_at := now();
--   if new.expires_at > now() + interval '61 days' then new.expires_at := now() + interval '60 days'; end if;
--   return new;
-- end $$;
-- alter table public.listings alter column expires_at set default now() + interval '60 days';
-- alter table public.listings disable trigger user;
-- update public.listings l set status = 'active', mod_note = null, expires_at = o.expires_at from private.listings_old_expiry o
--   where o.id = l.id and o.was_off and l.status = 'hidden' and l.mod_note like 'Hidden: it had expired before%';
-- update public.listings l set expires_at = coalesce((select o.expires_at from private.listings_old_expiry o where o.id = l.id and not o.was_off), now() + interval '60 days') where l.expires_at >= '9999-01-01';
-- alter table public.listings enable trigger user;
-- commit;
