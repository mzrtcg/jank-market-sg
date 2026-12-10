-- Carousell listings brought over from the Sell form belong to a "Carousell listings" system account (like "Telegram claims").
-- The server (cardread) creates that account on first use and stores its id here as import_settings key 'carousell_id'.
-- posted_by keeps who on the site brought the listing over, for moderation.
alter table public.listings add column if not exists posted_by uuid references auth.users(id) on delete set null;

create or replace function private.imported_owner() returns trigger language plpgsql security definer set search_path = '' as $$
declare imp uuid;
begin
  if new.source is not null and new.source <> 'site' then
    select value::uuid into imp from public.import_settings
      where key = case when new.source = 'carousell' then 'carousell_id' else 'importer_id' end;
    if imp is not null then new.seller_id := imp; end if;
  end if;
  return new;
end $$;

-- the auto-moderator's extra checks (links, payment talk, high prices, new photos) cover Carousell listings too, since site users post them
do $$ declare d text := pg_get_functiondef('private.scan_listing'::regproc);
begin
  if position($q$coalesce(new.source, 'site') = 'site'$q$ in d) > 0 then
    execute replace(d, $q$coalesce(new.source, 'site') = 'site'$q$, $q$coalesce(new.source, 'site') in ('site', 'carousell')$q$);
  end if;
end $$;
