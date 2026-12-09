-- Extra listing photos (back of the card, high-quality scans): up to 4 uploaded image URLs per listing.
alter table public.listings add column if not exists photos text[] not null default '{}';
alter table public.listings drop constraint if exists listings_photos_max;
alter table public.listings add constraint listings_photos_max check (cardinality(photos) <= 4);

-- Bug reports / feedback. Anyone can send one (logged in or not); only admins can read them.
create table if not exists public.feedback (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid() references auth.users(id) on delete set null,
  kind text not null default 'bug' check (kind in ('bug', 'idea', 'other')),
  message text not null check (char_length(message) between 5 and 2000),
  contact text check (char_length(contact) <= 200),
  page text check (char_length(page) <= 300),
  device text check (char_length(device) <= 300),
  status text not null default 'new' check (status in ('new', 'done'))
);
alter table public.feedback enable row level security;
drop policy if exists "anyone can send feedback" on public.feedback;
create policy "anyone can send feedback" on public.feedback for insert to anon, authenticated
  with check (status = 'new' and (user_id is null or user_id = (select auth.uid())));
drop policy if exists "admins read feedback" on public.feedback;
create policy "admins read feedback" on public.feedback for select to authenticated using (public.is_admin());
drop policy if exists "admins update feedback" on public.feedback;
create policy "admins update feedback" on public.feedback for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admins delete feedback" on public.feedback;
create policy "admins delete feedback" on public.feedback for delete to authenticated using (public.is_admin());
grant insert on public.feedback to anon, authenticated;
grant select, update, delete on public.feedback to authenticated;

-- light spam brake: 10 per account per day, 60 anonymous per hour site-wide
create or replace function private.feedback_limit() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null and (select count(*) from public.feedback where user_id = new.user_id and created_at > now() - interval '1 day') >= 10 then
    raise exception 'Thanks! That''s plenty of feedback for today - try again tomorrow.';
  end if;
  if new.user_id is null and (select count(*) from public.feedback where user_id is null and created_at > now() - interval '1 hour') >= 60 then
    raise exception 'Lots of feedback right now - please try again in a bit.';
  end if;
  return new;
end $$;
drop trigger if exists feedback_limit on public.feedback;
create trigger feedback_limit before insert on public.feedback for each row execute function private.feedback_limit();
