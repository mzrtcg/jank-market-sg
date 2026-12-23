-- Admin login without a real inbox (Dec 24 2026, Amzar: "Yes, allow that login").
-- Step 1 (applied as migration admin_password_exception): passwords stay wiped for every account except admin@janksmarket.sg.
create or replace function private.no_passwords() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if lower(coalesce(new.email, '')) = 'admin@janksmarket.sg' then return new; end if;
  new.encrypted_password := '';
  return new;
end $$;
-- Step 2: Amzar creates the account in the Supabase dashboard (Authentication > Users > Add user, auto-confirm).
-- Step 3 (applied as migration admin_login_owner_access, Amzar: "Yes, both"): that account (created 23 Dec 19:04 UTC) gets owner access.
insert into public.admins (user_id) values ('d1170f7f-cceb-47e7-b9fb-cb2ec98e1d7c') on conflict do nothing;
create or replace function public.is_owner() returns boolean language sql stable security definer set search_path = '' as $function$
  select exists (select 1 from public.admins where user_id = (select auth.uid())
    and user_id in ('25f17ff7-89f1-4fec-a502-3290b5c841ec'::uuid, 'd1170f7f-cceb-47e7-b9fb-cb2ec98e1d7c'::uuid))
$function$;
