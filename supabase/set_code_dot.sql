-- Chinese set codes have a dot (CSV9.5C, CSV10.5C)
alter table public.listings drop constraint if exists listings_set_code_check;
alter table public.listings add constraint listings_set_code_check check (set_code ~ '^[A-Za-z0-9.-]{1,12}$');
