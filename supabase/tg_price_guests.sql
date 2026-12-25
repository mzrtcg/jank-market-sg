-- /price on the public Telegram bot without a linked account, a few times a day. NOT APPLIED YET. Safe to run again.
-- Until this is run, the bot asks for a linked account before /price, as it always has.
-- Keeps only a Telegram account number and a count, for the current day.
create table if not exists private.tg_price_guests (tg_id bigint primary key, day date not null, n integer not null);
alter table private.tg_price_guests enable row level security;
revoke all on private.tg_price_guests from public, anon, authenticated;

-- counts one price check; true while this Telegram account is within p_max for today (Singapore time)
create or replace function public.tg_price_guest(p_tg bigint, p_max integer) returns boolean language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Asia/Singapore')::date; used integer;
begin
  if p_tg is null then return false; end if;
  delete from private.tg_price_guests where day < today;
  insert into private.tg_price_guests as g (tg_id, day, n) values (p_tg, today, 1)
    on conflict (tg_id) do update set day = today, n = case when g.day = today then g.n + 1 else 1 end
    returning n into used;
  return used <= p_max;
end $$;
revoke execute on function public.tg_price_guest(bigint, integer) from public, anon, authenticated;
grant execute on function public.tg_price_guest(bigint, integer) to service_role;
