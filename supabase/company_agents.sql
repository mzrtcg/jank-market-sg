-- Company agents: control room, hand-off bus, decision queue, finance ledger. Admin-only (RLS + RPC checks).
-- Edge functions: agenthub (passes hand-offs, answers on/off flag checks), finance (gatekeeper + weekly analysis).
-- Only the owner (Miau) can see or use the control room. is_admin() is for moderators; this is stricter.
create function public.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()) and user_id = '25f17ff7-89f1-4fec-a502-3290b5c841ec'::uuid)
$$;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;

create table public.agents (
  key text primary key, name text not null, dept text not null, kind text check (kind in ('ai','free')),
  cron_jobs text[] not null default '{}', fn text,
  enabled boolean not null default true, wired boolean not null default false, planned boolean not null default false,
  note text, est_cost text, sort int not null default 0,
  status text not null default 'idle', current_task text, last_run timestamptz, last_summary text, last_error text,
  updated_at timestamptz not null default now()
);
create table public.agent_bus (
  id bigserial primary key, at timestamptz not null default now(), from_agent text not null, to_agent text not null,
  topic text not null, payload jsonb not null default '{}', status text not null default 'new' check (status in ('new','done','failed')),
  result jsonb, done_at timestamptz
);
create index agent_bus_new on public.agent_bus (to_agent) where status = 'new';
create table public.decisions (
  id bigserial primary key, at timestamptz not null default now(), agent text not null, title text not null,
  detail jsonb not null default '{}', finance jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','declined')),
  decided_at timestamptz
);
create table public.fin_ledger (
  id bigserial primary key, at timestamptz not null default now(),
  kind text not null check (kind in ('float','sale','buy','supplies','fee','adjust')),
  amount numeric not null, lot text, note text,
  check ((kind in ('float','sale') and amount > 0) or (kind in ('buy','supplies','fee') and amount < 0) or kind = 'adjust')
);
create table public.fin_settings (key text primary key check (key in ('lot_cap','monthly_cap','min_margin','reserve')), value numeric not null check (value >= 0), updated_at timestamptz not null default now());

alter table public.agents enable row level security; alter table public.agent_bus enable row level security;
alter table public.decisions enable row level security; alter table public.fin_ledger enable row level security; alter table public.fin_settings enable row level security;
create policy admin_all on public.agents for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admin_all on public.agent_bus for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admin_all on public.decisions for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admin_all on public.fin_ledger for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admin_all on public.fin_settings for all to authenticated using (public.is_owner()) with check (public.is_owner());

insert into public.agents (key,name,dept,kind,cron_jobs,fn,wired,planned,note,est_cost,sort) values
('finance','Finance','Office','free','{finance-report}','finance',true,false,'Checks every purchase idea against the budget',null,10),
('ops','Ops agent','Office','free','{ops-agent}',null,true,false,'Weekly volume, bulk leads, costs',null,11),
('tg_reader','Telegram photo reader','Janks Market SG','ai','{}',null,true,false,'Reads seller photo posts and lists the cards','~US$4/month',20),
('tg_auto','Text-list auto-lister','Janks Market SG','ai','{}',null,false,false,'Stops when the photo reader is off','under US$0.5/month',21),
('tg_import','Telegram importer','Janks Market SG',null,'{tg-import}',null,true,false,null,null,22),
('scout','Carousell scout','Janks Market SG',null,'{carousell-scout}',null,true,false,null,null,23),
('thumbs','Photo thumbnails','Janks Market SG',null,'{photo-thumbs}',null,true,false,null,null,24),
('cardnames','Card names refresh','Janks Market SG',null,'{card-names-fetch,card-names-load}',null,true,false,null,null,25),
('digest','Daily digest','Janks Market SG',null,'{tg-digest}',null,true,false,null,null,26),
('donations','Donation check','Janks Market SG',null,'{donation-check}',null,true,false,null,null,27),
('watch','Agent watch','Janks Market SG','free','{agent-watch}',null,true,false,'Daily health report and trust tuning',null,28),
('radar','Jank Radar','Janks Market SG','free','{jank-radar}',null,true,false,'Weekly set and demand report',null,29),
('moderation','Moderation (scan and report)','Janks Market SG',null,'{}',null,false,false,'Has its own switch on the Moderation page',null,30),
('growth','Growth and SEO','Janks Market SG',null,'{}',null,false,true,'Planned',null,31),
('seller_success','Seller success','Janks Market SG',null,'{}',null,false,true,'Planned',null,32),
('sourcing','Sourcing','Buying and ops',null,'{}',null,false,true,'Planned',null,40),
('valuation','Valuation','Buying and ops',null,'{}',null,false,true,'Planned',null,41),
('procurement','Procurement','Buying and ops',null,'{}',null,false,true,'Planned',null,42),
('inventory','Inventory','Buying and ops',null,'{}',null,false,true,'Planned',null,43),
('listing','Listing','Buying and ops',null,'{}',null,false,true,'Planned',null,44),
('fulfilment','Fulfilment','Buying and ops',null,'{}',null,false,true,'Planned',null,45),
('social','Social media','Marketing',null,'{}',null,false,true,'Planned',null,50),
('community','Community manager','Marketing',null,'{}',null,false,true,'Planned',null,51);

-- Switch an agent on/off: flips its pg_cron jobs (the Telegram reader checks the flag itself via agenthub).
create function public.set_agent(p_key text, p_on boolean) returns boolean language plpgsql security definer set search_path = '' as $$
declare a public.agents; j text;
begin
  if not public.is_owner() then raise exception 'admins only'; end if;
  select * into a from public.agents where key = p_key; if not found then raise exception 'unknown agent'; end if;
  if a.planned then raise exception 'not built yet'; end if;
  if not a.wired then raise exception 'this agent cannot be switched from here yet'; end if;
  foreach j in array a.cron_jobs loop
    perform cron.alter_job((select jobid from cron.job where jobname = j), active := p_on);
  end loop;
  update public.agents set enabled = p_on, updated_at = now() where key = p_key;
  insert into public.agent_log (actor, kind, action, summary) values ('admin', 'settings', case when p_on then 'agent_on' else 'agent_off' end, a.name || ' switched ' || case when p_on then 'on' else 'off' end);
  return true;
end $$;

create function public.set_all_agents(p_on boolean) returns int language plpgsql security definer set search_path = '' as $$
declare a record; n int := 0;
begin
  if not public.is_owner() then raise exception 'admins only'; end if;
  for a in select key from public.agents where wired and not planned loop perform public.set_agent(a.key, p_on); n := n + 1; end loop;
  return n;
end $$;

create function public.agent_overview() returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_owner() then raise exception 'admins only'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.sort), '[]'::jsonb) into r from (
    select a.key, a.name, a.dept, a.kind, a.enabled, a.wired, a.planned, a.note, a.est_cost, a.sort, a.status, a.current_task, a.last_summary, a.last_error,
      greatest(a.last_run,
        (select max(d.end_time) from cron.job_run_details d join cron.job j on j.jobid = d.jobid where j.jobname = any(a.cron_jobs)),
        case a.key when 'tg_reader' then (select max(at) from public.agent_log where summary like 'Read % Telegram groups%')
                   when 'tg_auto' then (select max(at) from public.agent_log where action = 'auto_list') end) as last_run
    from public.agents a) x;
  return r;
end $$;

create function public.bus_send(p_from text, p_to text, p_topic text, p_payload jsonb) returns bigint language plpgsql security definer set search_path = '' as $$
declare i bigint;
begin
  if not public.is_owner() then raise exception 'admins only'; end if;
  insert into public.agent_bus (from_agent, to_agent, topic, payload) values (p_from, p_to, p_topic, coalesce(p_payload, '{}')) returning id into i;
  perform net.http_post(url := 'https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/agenthub',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (select hook_secret from private.agent_config where id = 1)),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
  return i;
end $$;

create function public.decide(p_id bigint, p_status text) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'admins only'; end if;
  if p_status not in ('pending','approved','rejected') then raise exception 'bad status'; end if;
  update public.decisions set status = p_status, decided_at = case when p_status = 'pending' then null else now() end where id = p_id;
  return true;
end $$;

revoke all on function public.set_agent(text,boolean), public.set_all_agents(boolean), public.agent_overview(), public.bus_send(text,text,text,jsonb), public.decide(bigint,text) from public, anon;
grant execute on function public.set_agent(text,boolean), public.set_all_agents(boolean), public.agent_overview(), public.bus_send(text,text,text,jsonb), public.decide(bigint,text) to authenticated;

-- Hub wakes only when an enabled agent with a function has a message waiting; finance report is weekly (Mon 10:00 SGT).
select cron.schedule('agent-hub', '*/5 * * * *', $c$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/agenthub', headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',(select hook_secret from private.agent_config where id=1)), body:='{}'::jsonb, timeout_milliseconds:=30000) where exists (select 1 from public.agent_bus b join public.agents a on a.key=b.to_agent where b.status='new' and a.fn is not null and a.enabled and not a.planned)$c$);
select cron.schedule('finance-report', '0 2 * * 1', $c$select net.http_post(url:='https://zxbnbssnxctzyghhwjxx.supabase.co/functions/v1/finance', headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',(select hook_secret from private.agent_config where id=1)), body:='{"report":true}'::jsonb, timeout_milliseconds:=30000)$c$);
