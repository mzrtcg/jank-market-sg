-- Applied as migration security_hardening (23 Dec 2026).
-- Price lookups are rate limited per visitor (120 a minute, 1500 a day); the service role (bot) is exempt.
-- The real queries now live in private.price_cards / private.price_detail. Edit them there: re-running
-- price_checker.sql would overwrite the limited public wrappers.
create table if not exists private.price_hits (who text not null, win timestamptz not null, n int not null default 1, primary key (who, win));
alter table private.price_hits enable row level security;

create or replace function private.price_limit() returns void language plpgsql security definer set search_path = '' as $$
declare h json := nullif(current_setting('request.headers', true), '')::json;
  role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json->>'role', '');
  ip text; w text; m int; d int;
begin
  if h is null or role = 'service_role' then return; end if;
  ip := coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1), 'unknown');
  w := md5(ip || to_char(now(), 'YYYY-MM-DD'));
  insert into private.price_hits as p (who, win) values ('m' || w, date_trunc('minute', now()))
    on conflict (who, win) do update set n = p.n + 1 returning n into m;
  insert into private.price_hits as p (who, win) values ('d' || w, date_trunc('day', now()))
    on conflict (who, win) do update set n = p.n + 1 returning n into d;
  if m > 120 or d > 1500 then
    raise sqlstate 'PT429' using message = 'Too many price lookups. Please try again later.';
  end if;
  if random() < 0.01 then delete from private.price_hits where win < now() - interval '2 days'; end if;
end $$;

alter function public.price_cards(text, text, integer, integer, text) set schema private;
alter function public.price_detail(text, text, text) set schema private;

create function public.price_cards(q text default '', sort text default 'listed', lim integer default 48, off integer default 0, lang_f text default null)
returns table(card_key text, card_name text, set_name text, num text, lang text, ext_card_id text, image_url text, active_n bigint, lo numeric, med numeric, hi numeric, sold_n bigint, tcg jsonb, total bigint)
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.price_limit();
  return query select * from private.price_cards(q, sort, lim, least(off, 480), lang_f);
end $$;

create function public.price_detail(p_key text, p_num text, p_lang text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.price_limit();
  return private.price_detail(p_key, p_num, p_lang);
end $$;

revoke all on function public.price_cards(text, text, integer, integer, text), public.price_detail(text, text, text) from public;
grant execute on function public.price_cards(text, text, integer, integer, text), public.price_detail(text, text, text) to anon, authenticated, service_role;

revoke execute on function public.active_sanction(uuid) from authenticated;
alter function public.set_sold_reason() set search_path = '';
