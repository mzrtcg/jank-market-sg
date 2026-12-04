-- Jank Market SG - account activity log + no stored passwords (run after moderation.sql)

-- sign-ups, first logins, deletions and new seller profiles -> agent_log (admin-only)
create or replace function private.log_auth_event() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('system', 'account', case when new.invited_at is not null then 'invited' else 'signup' end,
            'New account: ' || coalesce(new.email, '?'), jsonb_build_object('user_id', new.id));
  elsif old.last_sign_in_at is null and new.last_sign_in_at is not null then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('system', 'account', 'first_login', 'First login: ' || coalesce(new.email, '?'), jsonb_build_object('user_id', new.id));
  end if;
  return null;
end $$;
drop trigger if exists auth_activity on auth.users;
create trigger auth_activity after insert or update of last_sign_in_at on auth.users for each row execute function private.log_auth_event();

create or replace function private.log_account_delete() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.agent_log(actor, kind, action, summary, detail)
  values ('system', 'account', 'deleted', 'Account deleted: ' || coalesce(old.email, '?'), jsonb_build_object('user_id', old.id));
  return null;
end $$;
drop trigger if exists auth_deleted on auth.users;
create trigger auth_deleted after delete on auth.users for each row execute function private.log_account_delete();

create or replace function private.log_profile() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.agent_log(actor, kind, action, summary, detail)
  values ('system', 'account', 'profile_created', 'Seller profile created: ' || new.display_name, jsonb_build_object('user_id', new.id));
  return null;
end $$;
drop trigger if exists profiles_log on public.profiles;
create trigger profiles_log after insert on public.profiles for each row execute function private.log_profile();

-- admin list of accounts (email, joined, last login)
create or replace function public.admin_accounts() returns table (id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz, display_name text, listings bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return query select u.id, u.email::text, u.created_at, u.last_sign_in_at, p.display_name,
    (select count(*) from public.listings l where l.seller_id = u.id)
    from auth.users u left join public.profiles p on p.id = u.id order by u.created_at desc;
end $$;
revoke all on function public.admin_accounts() from public, anon;
grant execute on function public.admin_accounts() to authenticated;

-- email codes only: no password hashes are kept
update auth.users set encrypted_password = '' where coalesce(encrypted_password, '') <> '';
create or replace function private.no_passwords() returns trigger language plpgsql security definer set search_path = '' as $$
begin new.encrypted_password := ''; return new; end $$;
drop trigger if exists auth_no_passwords on auth.users;
create trigger auth_no_passwords before insert or update of encrypted_password on auth.users for each row execute function private.no_passwords();

revoke execute on function private.log_auth_event(), private.log_account_delete(), private.log_profile(), private.no_passwords() from public, anon, authenticated;

-- Standard playables (card type + regulation mark recorded when listing)
alter table public.listings add column if not exists supertype text check (supertype in ('Pokémon','Trainer','Energy'));
alter table public.listings add column if not exists regulation_mark text check (regulation_mark ~ '^[A-Z]$');
alter table public.listings add column if not exists playable boolean not null default false;
create index if not exists listings_playable_idx on public.listings (playable) where playable;
create index if not exists listings_supertype_idx on public.listings (supertype);
