-- Listings mirrored from a seller's price-list spreadsheet (source = 'sheet') belong to the "Price-list sellers" system account.
-- The sheetimport function creates that account on first use and stores its id as import_settings key 'sheet_id'.
create or replace function private.imported_owner() returns trigger language plpgsql security definer set search_path = '' as $$
declare imp uuid;
begin
  if new.source is not null and new.source <> 'site' then
    select value::uuid into imp from public.import_settings
      where key = case new.source when 'carousell' then 'carousell_id' when 'sheet' then 'sheet_id' else 'importer_id' end;
    if imp is not null then new.seller_id := imp; end if;
  end if;
  return new;
end $$;
