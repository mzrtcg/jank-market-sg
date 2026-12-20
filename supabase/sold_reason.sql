-- Why and when a listing went sold (20 Dec 2026): a real sale at the source vs the post just being deleted.
-- Applied live as migrations listings_sold_reason + listings_sold_reason_infer. The one-off backfill of the 52 listings
-- already sold is not repeated here.
alter table public.listings
  add column if not exists sold_reason text,
  add column if not exists sold_note text,
  add column if not exists sold_at timestamptz;
alter table public.listings drop constraint if exists listings_sold_reason_check;
alter table public.listings add constraint listings_sold_reason_check check (sold_reason is null or sold_reason = any (array[
  'source_deleted',   -- the source post / page was deleted (may or may not be a sale)
  'marked_sold',      -- the seller edited the post to SOLD / claimed, or Carousell shows it sold
  'claim_confirmed',  -- a buyer commented claim and the seller confirmed
  'struck_out',       -- price crossed out in the post or photo
  'seller_on_site',   -- the seller marked it sold on janksmarket.sg
  'unknown']));
alter table public.listings drop constraint if exists listings_sold_note_check;
alter table public.listings add constraint listings_sold_note_check check (char_length(sold_note) <= 200);

-- every path into 'sold' gets a date and a reason. Importers (service role) say why; when they don't, it's inferred from
-- claim_state (gone = deleted, sold = marked sold) or the source (tgphoto only takes listings down when the post is deleted
-- or crossed out). Anyone else counts as the seller on the site and can't edit the reason.
create or replace function public.set_sold_reason() returns trigger language plpgsql as $$
declare svc boolean := coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role','') = 'service_role' or public.is_admin();
begin
  if new.status = 'sold' and old.status is distinct from 'sold' then
    new.sold_at := coalesce(case when svc then new.sold_at end, now());
    if not svc then new.sold_reason := 'seller_on_site'; new.sold_note := null;
    elsif new.sold_reason is null then
      new.sold_reason := case when new.claim_state = 'gone' then 'source_deleted' when new.claim_state = 'sold' then 'marked_sold'
                              when new.source = 'tgphoto' then 'source_deleted' else 'unknown' end;
      new.sold_note := coalesce(new.sold_note, case when new.source = 'tgphoto' then 'Telegram group post deleted (or crossed out)' end);
    end if;
  elsif new.status <> 'sold' and old.status = 'sold' then
    new.sold_reason := null; new.sold_note := null; new.sold_at := null;   -- relisted
  elsif not svc then
    new.sold_reason := old.sold_reason; new.sold_note := old.sold_note; new.sold_at := old.sold_at;
  end if;
  return new;
end $$;
drop trigger if exists listings_sold_reason on public.listings;
create trigger listings_sold_reason before update on public.listings for each row execute function public.set_sold_reason();
