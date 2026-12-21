-- AI moderator coverage (applied as migrations scan_suspicious_listings + scan_listing_edits):
-- site listings with links / payment talk in the notes, uploaded photos, or a price over S$3000 go to the AI moderator,
-- and edits are re-checked too (listings_ai_scan_upd). See private.scan_listing() in the database for the full rules.
drop trigger if exists listings_ai_scan_upd on public.listings;
create trigger listings_ai_scan_upd after update on public.listings referencing new table as new_rows for each statement execute function private.notify_scan();

-- migration ai_scan_only_on_content_change: the update trigger now passes old and new rows, and private.notify_scan()
-- re-checks an edited listing only when name, set, notes, price or photos changed (or it just became unverified).
drop trigger if exists listings_ai_scan_upd on public.listings;
create trigger listings_ai_scan_upd after update on public.listings referencing old table as old_rows new table as new_rows for each statement execute function private.notify_scan();
