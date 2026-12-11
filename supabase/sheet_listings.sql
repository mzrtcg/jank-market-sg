-- Listings mirrored from a seller's price-list spreadsheet (source = 'sheet') sit under that seller's own system account
-- (profile has their Telegram handle), so buyers fill a basket and copy the message to DM them. The function sets seller_id itself.
create or replace function private.imported_owner() returns trigger language plpgsql security definer set search_path = '' as $$
declare imp uuid;
begin
  if new.source is not null and new.source not in ('site', 'sheet') then
    select value::uuid into imp from public.import_settings
      where key = case new.source when 'carousell' then 'carousell_id' else 'importer_id' end;
    if imp is not null then new.seller_id := imp; end if;
  end if;
  return new;
end $$;
