-- Admin login without a real inbox (Dec 24 2026, Amzar: "Yes, allow that login").
-- Step 1 (applied as migration admin_password_exception): passwords stay wiped for every account except admin@janksmarket.sg.
create or replace function private.no_passwords() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if lower(coalesce(new.email, '')) = 'admin@janksmarket.sg' then return new; end if;
  new.encrypted_password := '';
  return new;
end $$;
-- Step 2: Amzar creates the account in the Supabase dashboard (Authentication > Users > Add user, auto-confirm).
-- Step 3 (not applied yet): admins row + that account's id added to is_owner().
