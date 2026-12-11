-- 'UNK' = condition not stated by the seller (imported / Carousell listings). Shown as "Cond. ?" / "Condition not stated".
alter table public.listings drop constraint listings_condition_check;
alter table public.listings add constraint listings_condition_check check (condition = any (array['NM','LP','MP','HP','DMG','UNK']));
-- Telegram imports that defaulted to NM although the post never mentions a condition
update public.listings set condition = 'UNK'
 where source = 'telegram' and condition = 'NM'
   and coalesce(notes, '') !~* '(near[ -]?mint|\mmint\M|\mn[ .-]?m\M|pack fresh|psa|bgs|cgc|graded)';
