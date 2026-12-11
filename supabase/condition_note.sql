-- Listings whose condition isn't stated (UNK) show no condition label; instead their notes start with this line.
-- Added / removed automatically whenever a listing is saved, so every path (Telegram, Carousell, Sell form, admin edits) gets it.
create or replace function private.condition_note() returns trigger language plpgsql set search_path = '' as $$
declare tag constant text := 'Condition not stated by the seller';
begin
  if new.condition = 'UNK' then
    if position(tag in coalesce(new.notes, '')) = 0 then
      new.notes := left(case when coalesce(new.notes, '') = '' then tag || '.' else tag || ' · ' || new.notes end, 300);
    end if;
  elsif new.notes like tag || '%' then
    new.notes := nullif(regexp_replace(new.notes, '^' || tag || '(\.| · )?', ''), '');
  end if;
  return new;
end $$;
drop trigger if exists listings_cond_note on public.listings;
create trigger listings_cond_note before insert or update on public.listings for each row execute function private.condition_note();

-- existing listings: add the line without re-running the moderator on them
set local session_replication_role = replica;
update public.listings set notes = left(case when coalesce(notes, '') = '' then 'Condition not stated by the seller.' else 'Condition not stated by the seller · ' || notes end, 300)
 where condition = 'UNK' and position('Condition not stated by the seller' in coalesce(notes, '')) = 0;
