-- the "Telegram claims" account that imported listings belong to has no contact of its own (buyers claim on Telegram)
alter table public.profiles add column if not exists is_system boolean not null default false;
alter table public.profiles drop constraint has_contact;
alter table public.profiles add constraint has_contact check (is_system or telegram is not null or carousell is not null or whatsapp is not null);
-- only the server (service role) can mark an account as a system account
create or replace function private.guard_is_system() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if session_user in ('authenticator') and coalesce(auth.role(), 'anon') in ('anon', 'authenticated') and new.is_system and (tg_op = 'INSERT' or not old.is_system) then
    raise exception 'not allowed';
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_system on public.profiles;
create trigger profiles_guard_system before insert or update on public.profiles for each row execute function private.guard_is_system();
insert into public.profiles (id, display_name, bio, is_system)
select value::uuid, 'Telegram claims', 'Cards spotted in Singapore Telegram claim channels. Tap Claim on Telegram to buy from the seller there - first to claim gets it.', true
from public.import_settings where key = 'importer_id'
on conflict (id) do update set is_system = true, display_name = excluded.display_name, bio = excluded.bio;
-- imported listings published earlier under the admin move to the Telegram claims account
update public.listings set seller_id = (select value::uuid from public.import_settings where key = 'importer_id')
where source = 'telegram' and seller_id <> (select value::uuid from public.import_settings where key = 'importer_id');
