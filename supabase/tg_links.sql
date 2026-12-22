-- Public @usernames of the Telegram groups the reader reads, so a listing can link to its original post. Written by the tggroups function only.
create table if not exists public.tg_chats (chat_id bigint primary key, username text not null check (username ~ '^[A-Za-z][A-Za-z0-9_]{4,31}$'), at timestamptz not null default now());
alter table public.tg_chats enable row level security;
drop policy if exists tg_chats_read on public.tg_chats;
create policy tg_chats_read on public.tg_chats for select to anon, authenticated using (true);
revoke all on public.tg_chats from anon, authenticated;
grant select on public.tg_chats to anon, authenticated;

-- listings.post_url: the Telegram message a mirrored (tgphoto) listing came from
alter table public.listings add column if not exists post_url text;
alter table public.listings drop constraint if exists listings_post_url_fmt;
alter table public.listings add constraint listings_post_url_fmt check (post_url is null or post_url ~ '^https://t\.me/(c/[0-9]+|[A-Za-z][A-Za-z0-9_]{3,31})/[0-9]+$');
create or replace function private.tg_post_url(src_name text, card text, pics text[]) returns text language plpgsql stable security definer set search_path = '' as $$
declare m text[]; who text := lower(ltrim(coalesce(src_name, ''), '@'));
begin
  m := regexp_match(coalesce(pics[1], ''), '/photos/tgphoto/[^/]+/-100([0-9]+)-([0-9]+)-[0-9]+\.jpg');
  if m is not null then return 'https://t.me/c/' || m[1] || '/' || m[2]; end if;
  if who = '' then return null; end if;
  -- newest list by this poster that names the card; else their newest list
  select regexp_match(s.key, '^textlist_text_-100([0-9]+)_([0-9]+)$') into m
    from public.import_settings s
   where s.key ~ '^textlist_text_-100[0-9]+_[0-9]+$' and s.value like '{%' and lower(s.value::jsonb->>'user') = who
   order by (position(lower(card) in lower(s.value::jsonb->>'text')) > 0) desc, split_part(s.key, '_', 4)::bigint desc
   limit 1;
  if m is null then return null; end if;
  return 'https://t.me/c/' || m[1] || '/' || m[2];
end $$;
create or replace function private.set_post_url() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'tgphoto' and new.post_url is null then
    begin new.post_url := private.tg_post_url(new.source_name, new.card_name, new.photos); exception when others then null; end;
  end if;
  return new;
end $$;
drop trigger if exists listings_post_url on public.listings;
create trigger listings_post_url before insert on public.listings for each row execute function private.set_post_url();
update public.listings set post_url = private.tg_post_url(source_name, card_name, photos) where source = 'tgphoto' and post_url is null;

-- text price lists: give each card the post's own photo(s) on insert, only when the list text names the card
create or replace function private.tg_list_photos(post text, card text) returns text[] language sql stable security definer set search_path = '' as $$
  select array(select jsonb_array_elements_text(s.value::jsonb->'imgs'))
    from public.import_settings s
   where post ~ '^https://t\.me/c/[0-9]+/[0-9]+$'
     and s.key = 'textlist_text_-100' || split_part(post, '/', 5) || '_' || split_part(post, '/', 6)
     and s.value like '{%' and jsonb_typeof(s.value::jsonb->'imgs') = 'array' and jsonb_array_length(s.value::jsonb->'imgs') > 0
     and position(lower(card) in lower(s.value::jsonb->>'text')) > 0
$$;
create or replace function private.set_post_url() returns trigger language plpgsql security definer set search_path = '' as $$
declare pics text[];
begin
  if new.source = 'tgphoto' then
    begin
      if new.post_url is null then new.post_url := private.tg_post_url(new.source_name, new.card_name, new.photos); end if;
      if cardinality(coalesce(new.photos, '{}')) = 0 then
        pics := private.tg_list_photos(new.post_url, new.card_name);
        if cardinality(pics) > 0 then new.photos := pics; new.image_url := coalesce(new.image_url, pics[1]); end if;
      end if;
    exception when others then null; end;
  end if;
  return new;
end $$;
