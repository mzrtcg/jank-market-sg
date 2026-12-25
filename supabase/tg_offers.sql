-- Answer offers from the public Telegram bot: accept, decline, counter, withdraw. NOT APPLIED YET. Safe to run again.
-- The bot has already checked who is writing (Telegram says so, and the account is tied with /link). This acts AS that person, so the site's
-- own rules (private.offer_rules) decide what they may do, and the other side is notified the same way. Only the server can call it.
-- p_price: for 'countered' the new price; for 'accepted' the price they were shown, so nobody accepts one that changed in the meantime.
create or replace function public.tg_offer(p_user uuid, p_offer bigint, p_do text, p_price numeric default null) returns void language plpgsql security definer set search_path = '' as $$
declare o public.offers; prev text := current_setting('request.jwt.claims', true);
begin
  if p_do is null or p_do not in ('accepted','declined','countered','withdrawn') then raise exception 'Not allowed'; end if;
  select * into o from public.offers where id = p_offer and p_user in (buyer_id, seller_id) for update;
  if o.id is null then raise exception 'I couldn''t find that offer on your account.'; end if;
  if o.status not in ('open','countered') then raise exception 'That offer is already closed (%).', o.status; end if;
  if p_do = 'accepted' and p_price is distinct from coalesce(o.counter_price, o.price) then raise exception 'The price on that offer has changed. Have another look first.'; end if;
  if p_do = 'countered' and (p_price is null or p_price <= 0 or p_price > 100000) then raise exception 'Give a counter price above S$0.'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  update public.offers set status = p_do, counter_price = case when p_do = 'countered' then round(p_price, 2) else counter_price end where id = p_offer;
  perform set_config('request.jwt.claims', coalesce(nullif(prev, ''), '{}'), true);
end $$;
revoke execute on function public.tg_offer(uuid, bigint, text, numeric) from public, anon, authenticated;
grant execute on function public.tg_offer(uuid, bigint, text, numeric) to service_role;
