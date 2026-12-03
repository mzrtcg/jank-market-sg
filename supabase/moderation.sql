-- Jank Market SG - profiles (photo + bio), automatic content rules, mute/ban + appeals.
-- Run AFTER schema.sql and agent.sql.

-- ---------------------------------------------------------------- profiles
alter table public.profiles add column if not exists bio text check (char_length(bio) <= 300);
alter table public.profiles add column if not exists avatar_url text check (avatar_url ~ '^https://');
alter table public.profiles add column if not exists avatar_review text not null default 'ok' check (avatar_review in ('ok','pending','removed'));

-- ---------------------------------------------------------------- listings review state
alter table public.listings add column if not exists review_state text not null default 'ok' check (review_state in ('ok','unverified','held'));
alter table public.listings add column if not exists review_reason text check (char_length(review_reason) <= 200);
create index if not exists listings_review_idx on public.listings (review_state) where review_state <> 'ok';

-- sellers can't touch moderation fields (extends guard_mod_fields from agent.sql)
create or replace function public.guard_mod_fields() returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role','') <> 'service_role' and not public.is_admin() then
    new.mod_hold := old.mod_hold; new.mod_note := old.mod_note;
    new.review_state := old.review_state; new.review_reason := old.review_reason;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- card-name dictionary (filled by the sync-card-names function)
create table if not exists public.card_names (name_key text primary key);
alter table public.card_names enable row level security;
drop policy if exists "card names are public" on public.card_names;
create policy "card names are public" on public.card_names for select using (true);

-- same normalisation as listings.card_key (generated columns aren't filled in yet inside BEFORE triggers)
create or replace function public.norm_key(t text) returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(lower(translate(coalesce(t, ''), 'éÉ’‘', 'ee''''')), '[^a-z0-9]+', ' ', 'g'))
$$;
-- Non-AI "is it a Pokémon card?" check is switched off: anything not matched to the card database is
-- marked 'unverified' for the AI agent / an admin. (To turn a dictionary check back on, fill public.card_names
-- and make this return true for known names.)
create or replace function public.known_card(k text) returns boolean language sql stable set search_path = '' as $$ select false $$;

-- ---------------------------------------------------------------- rules (word lists; admins can add more)
create table if not exists public.mod_rules (
  id serial primary key,
  pattern text not null,            -- Postgres regex, matched case-insensitively against normalised text
  kind text not null check (kind in ('obscene','off_topic','scam')),
  note text
);
alter table public.mod_rules enable row level security;
drop policy if exists "admins manage rules" on public.mod_rules;
create policy "admins manage rules" on public.mod_rules for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
-- Word-list rules are empty by default (AI agent does content checks). Admins can add rows, e.g.
-- insert into public.mod_rules(pattern, kind, note) values ('\m(porn|nsfw)\M', 'obscene', 'sexual');

create or replace function public.rule_hit(t text) returns text language sql stable security definer set search_path = '' as $$
  select r.kind || ': ' || coalesce(r.note, r.kind) from public.mod_rules r
  where lower(coalesce(t, '')) ~* r.pattern order by case r.kind when 'obscene' then 0 when 'scam' then 1 else 2 end limit 1
$$;
revoke all on function public.rule_hit(text) from public, anon;

-- ---------------------------------------------------------------- sanctions (mute / ban) + appeals
create table if not exists public.sanctions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('mute','ban')),
  reason text not null check (char_length(reason) between 3 and 300),
  until timestamptz,                -- null = until lifted
  created_by text not null default 'admin',
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by text
);
create index if not exists sanctions_user_idx on public.sanctions (user_id);
alter table public.sanctions enable row level security;
drop policy if exists "see own or admin" on public.sanctions;
drop policy if exists "admins create sanctions" on public.sanctions;
drop policy if exists "admins update sanctions" on public.sanctions;
create policy "see own or admin" on public.sanctions for select to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "admins create sanctions" on public.sanctions for insert to authenticated with check ((select public.is_admin()));
create policy "admins update sanctions" on public.sanctions for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.active_sanction(uid uuid) returns text language sql stable security definer set search_path = '' as $$
  select kind from public.sanctions where user_id = uid and lifted_at is null and (until is null or until > now())
  order by case kind when 'ban' then 0 else 1 end limit 1
$$;
revoke all on function public.active_sanction(uuid) from public, anon;
grant execute on function public.active_sanction(uuid) to authenticated, service_role;

create table if not exists public.appeals (
  id bigint generated always as identity primary key,
  sanction_id bigint not null references public.sanctions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (char_length(message) between 10 and 1000),
  status text not null default 'open' check (status in ('open','accepted','rejected')),
  response text check (char_length(response) <= 500),
  created_at timestamptz not null default now(),
  handled_at timestamptz
);
create unique index if not exists appeals_one_open on public.appeals (sanction_id) where status = 'open';
create index if not exists appeals_user_idx on public.appeals (user_id);
alter table public.appeals enable row level security;
drop policy if exists "see own appeals or admin" on public.appeals;
drop policy if exists "appeal own sanction" on public.appeals;
drop policy if exists "admins decide appeals" on public.appeals;
create policy "see own appeals or admin" on public.appeals for select to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "appeal own sanction" on public.appeals for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'open'
    and exists (select 1 from public.sanctions s where s.id = sanction_id and s.user_id = (select auth.uid())));
create policy "admins decide appeals" on public.appeals for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- a ban hides all the seller's listings; lifting it brings them back
create or replace function private.on_sanction() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.kind = 'ban' then
    update public.listings set mod_hold = true, mod_note = 'Seller account suspended' where seller_id = new.user_id and not mod_hold;
  elsif tg_op = 'UPDATE' and new.kind = 'ban' and old.lifted_at is null and new.lifted_at is not null then
    update public.listings set mod_hold = false, mod_note = null where seller_id = new.user_id and mod_note = 'Seller account suspended';
  end if;
  insert into public.agent_log(actor, kind, action, summary, detail)
  values (new.created_by, 'sanction', case when tg_op = 'INSERT' then new.kind else 'lift ' || new.kind end,
          case when tg_op = 'INSERT' then new.reason else 'Lifted by ' || coalesce(new.lifted_by, '?') end,
          jsonb_build_object('user_id', new.user_id, 'until', new.until, 'sanction_id', new.id));
  return new;
end $$;
drop trigger if exists sanctions_effects on public.sanctions;
create trigger sanctions_effects after insert or update of lifted_at on public.sanctions for each row execute function private.on_sanction();

-- accepting an appeal lifts the sanction
create or replace function private.on_appeal() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'accepted' and old.status = 'open' then
    update public.sanctions set lifted_at = now(), lifted_by = 'appeal' where id = new.sanction_id and lifted_at is null;
  end if;
  if new.status <> old.status then
    insert into public.agent_log(actor, kind, action, summary, detail)
    values ('admin', 'appeal', new.status, coalesce(new.response, 'Appeal ' || new.status), jsonb_build_object('appeal_id', new.id, 'sanction_id', new.sanction_id));
  end if;
  return new;
end $$;
drop trigger if exists appeals_effects on public.appeals;
create trigger appeals_effects after update of status on public.appeals for each row execute function private.on_appeal();

-- ---------------------------------------------------------------- enforcement + scanning
create or replace function private.is_staff() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role','') = 'service_role' or public.is_admin()
$$;

-- listings: muted/banned users can't add or edit (they can still mark sold / hide / delete)
create or replace function private.scan_listing() returns trigger language plpgsql security definer set search_path = '' as $$
declare s text; hit text; holds int;
begin
  if not private.is_staff() then
    s := public.active_sanction(new.seller_id);
    if s is not null and (tg_op = 'INSERT' or new.card_name is distinct from old.card_name or new.notes is distinct from old.notes
                          or new.price is distinct from old.price or (new.status = 'active' and old.status <> 'active')) then
      raise exception 'Your account is %d - you can''t add or change listings right now. See My listings to appeal.', case s when 'ban' then 'suspende' else 'mute' end;
    end if;
  end if;
  if tg_op = 'INSERT' or new.card_name is distinct from old.card_name or new.notes is distinct from old.notes
     or new.set_name is distinct from old.set_name or new.image_url is distinct from old.image_url then
    hit := public.rule_hit(concat_ws(' ', new.card_name, new.set_name, new.notes));
    if hit is not null then
      new.mod_hold := true; new.mod_note := 'Paused automatically: this doesn''t look like a Pokémon card listing.';
      new.review_state := 'held'; new.review_reason := 'Rule - ' || hit;
      insert into public.agent_log(actor, kind, listing_id, action, confidence, summary)
      values ('rules', 'listing', new.id, 'hold_listing', 1, format('"%s" matched %s', left(new.card_name, 60), hit));
      -- three automatic holds in a day -> 7-day mute
      select count(*) into holds from public.agent_log al join public.listings l on l.id = al.listing_id
       where al.actor = 'rules' and al.action = 'hold_listing' and l.seller_id = new.seller_id and al.at > now() - interval '1 day';
      if holds >= 2 and public.active_sanction(new.seller_id) is null then
        insert into public.sanctions(user_id, kind, reason, until, created_by)
        values (new.seller_id, 'mute', 'Several listings in a day were automatically paused as not Pokémon-related or obscene.', now() + interval '7 days', 'rules');
      end if;
    elsif new.ext_card_id is null and not public.known_card(public.norm_key(new.card_name)) then
      if new.review_state <> 'held' then new.review_state := 'unverified'; new.review_reason := 'Card name not found in the card database'; end if;
    elsif new.review_state = 'unverified' then
      new.review_state := 'ok'; new.review_reason := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists listings_scan on public.listings;
create trigger listings_scan before insert or update on public.listings for each row execute function private.scan_listing();

-- profiles: banned users can't edit; obscene names/bios are refused with a clear message; new photos go to review
create or replace function private.scan_profile() returns trigger language plpgsql security definer set search_path = '' as $$
declare hit text;
begin
  if not private.is_staff() then
    if public.active_sanction(new.id) = 'ban' then raise exception 'Your account is suspended - see My listings to appeal.'; end if;
    hit := public.rule_hit(concat_ws(' ', new.display_name, new.bio, new.area, new.delivery));
    if hit is not null then raise exception 'Your name or bio contains words that aren''t allowed here. Please change it.'; end if;
    if new.avatar_url is not null and (tg_op = 'INSERT' or new.avatar_url is distinct from old.avatar_url) then new.avatar_review := 'pending'; end if;
    if tg_op = 'UPDATE' and new.avatar_url is not distinct from old.avatar_url then new.avatar_review := old.avatar_review; end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_scan on public.profiles;
create trigger profiles_scan before insert or update on public.profiles for each row execute function private.scan_profile();

-- reports: muted / banned users can't file reports
create or replace function private.guard_reports() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.active_sanction(new.reporter_id) is not null then raise exception 'Your account is restricted - you can''t file reports right now.'; end if;
  return new;
end $$;
drop trigger if exists reports_guard on public.reports;
create trigger reports_guard before insert on public.reports for each row execute function private.guard_reports();

-- admins can delete any listing
drop policy if exists "admins delete listings" on public.listings;
create policy "admins delete listings" on public.listings for delete to authenticated using ((select public.is_admin()));
-- admins can review profile photos
drop policy if exists "admins moderate profiles" on public.profiles;
create policy "admins moderate profiles" on public.profiles for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- ---------------------------------------------------------------- AI scan hand-off (only while the agent is on)
create or replace function private.notify_scan() returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.agent_config; ids bigint[];
begin
  select * into c from private.agent_config where id = 1;
  if not c.enabled then return null; end if;
  if tg_table_name = 'listings' then
    select array_agg(id) into ids from (select id from new_rows where review_state = 'unverified' limit 50) x;
    if ids is null then return null; end if;
    perform net.http_post(url := c.base_url || '/functions/v1/agent-scan',
      headers := jsonb_build_object('Content-Type','application/json','x-hook-secret', c.hook_secret),
      body := jsonb_build_object('listing_ids', ids));
  end if;
  return null;
end $$;
alter table private.agent_config add column if not exists base_url text;
drop trigger if exists listings_ai_scan on public.listings;
create trigger listings_ai_scan after insert on public.listings referencing new table as new_rows for each statement execute function private.notify_scan();

create or replace function private.notify_profile_scan() returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.agent_config;
begin
  select * into c from private.agent_config where id = 1;
  if c.enabled and (new.avatar_review = 'pending' or new.bio is distinct from (case when tg_op = 'UPDATE' then old.bio end)) then
    perform net.http_post(url := c.base_url || '/functions/v1/agent-scan',
      headers := jsonb_build_object('Content-Type','application/json','x-hook-secret', c.hook_secret),
      body := jsonb_build_object('profile_id', new.id));
  end if;
  return null;
end $$;
drop trigger if exists profiles_ai_scan on public.profiles;
create trigger profiles_ai_scan after insert or update of bio, avatar_url on public.profiles for each row execute function private.notify_profile_scan();

revoke execute on function private.scan_listing(), private.scan_profile(), private.guard_reports(), private.on_sanction(), private.on_appeal(),
  private.notify_scan(), private.notify_profile_scan() from public, anon, authenticated;

-- secret check for maintenance functions (works even while the agent is off)
create or replace function public.hook_secret_ok(s text) returns boolean language sql stable security definer set search_path = '' as
$$ select exists(select 1 from private.agent_config where id = 1 and hook_secret = s) $$;
revoke all on function public.hook_secret_ok(text) from public, anon, authenticated;
grant execute on function public.hook_secret_ok(text) to service_role;
-- set this to your project URL:  update private.agent_config set base_url = 'https://YOUR-PROJECT-REF.supabase.co';
