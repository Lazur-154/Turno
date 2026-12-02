-- =====================================================================
-- FAZA 2 – platby cez Whop
--  * plany:  konfiguracia cien (meni sa tu, nie v kode)
--  * platby: log kazdeho webhooku (firma, event, suma, mena, whop_id, raw JSON, cas)
--  * whop_spracuj(): idempotentne spracovanie udalosti (vola len Edge Function whop-webhook)
-- =====================================================================

-- ---------------- plany ----------------
create table if not exists public.plany (
  kluc          text primary key,                       -- napr. 't10_m'
  do_ludi       integer not null check (do_ludi > 0),   -- limit zamestnancov (9999 = bez limitu)
  obdobie       text not null check (obdobie in ('mesacne', 'rocne')),
  cena          numeric(10,2) not null check (cena >= 0),
  mena          text not null default 'EUR',
  whop_plan_id  text unique,                            -- plan_... z Whop (sandbox v teste, ostry na produkcii)
  aktivny       boolean not null default true,
  poradie       integer not null default 0,
  upravene      timestamptz not null default now()
);
alter table public.plany enable row level security;
drop policy if exists plany_citanie on public.plany;
create policy plany_citanie on public.plany for select to anon, authenticated using (aktivny);

-- Ceny z doterajsieho cennika v appke (PLAN_TIERS). Rocne = 10x mesacne.
-- Zmena ceny: update public.plany set cena = ... where kluc = '...';
-- Whop plan: update public.plany set whop_plan_id = 'plan_...' where kluc = '...';
insert into public.plany (kluc, do_ludi, obdobie, cena, poradie) values
  ('t4_m',    4, 'mesacne',   1, 10), ('t4_r',    4, 'rocne',   10, 11),
  ('t5_m',    5, 'mesacne',   6, 20), ('t5_r',    5, 'rocne',   60, 21),
  ('t10_m',  10, 'mesacne',  12, 30), ('t10_r',  10, 'rocne',  120, 31),
  ('t20_m',  20, 'mesacne',  22, 40), ('t20_r',  20, 'rocne',  220, 41),
  ('t50_m',  50, 'mesacne',  40, 50), ('t50_r',  50, 'rocne',  400, 51),
  ('t100_m',100, 'mesacne',  70, 60), ('t100_r',100, 'rocne',  700, 61),
  ('t999_m',9999,'mesacne', 120, 70), ('t999_r',9999,'rocne', 1200, 71)
on conflict (kluc) do nothing;

-- ---------------- stav predplatneho vo firme ----------------
alter table public.settings add column if not exists predplatne_stav text
  check (predplatne_stav in ('aktivne', 'zrusene', 'neuspesna_platba', 'vyprsane'));
alter table public.settings add column if not exists predplatne_plan text;
alter table public.settings add column if not exists whop_membership_id text;
alter table public.settings add column if not exists whop_manage_url text;
create index if not exists settings_whop_membership_idx on public.settings (whop_membership_id);

-- ochrana: tieto stlpce meni len webhook / admin (rozsirenie triggera z fazy 0)
create or replace function public.settings_chran_platby() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.people_limit := 3; new.platne_do := null; new.typ_predplatneho := 'mesacne';
    new.subscription_status := null; new.stripe_customer_id := null;
    new.stripe_subscription_id := null; new.plan_price_id := null;
    new.predplatne_stav := null; new.predplatne_plan := null;
    new.whop_membership_id := null; new.whop_manage_url := null;
    new.station_token := encode(extensions.gen_random_bytes(16), 'hex');
    return new;
  end if;
  if new.people_limit is distinct from old.people_limit
     or new.platne_do is distinct from old.platne_do
     or new.typ_predplatneho is distinct from old.typ_predplatneho
     or new.subscription_status is distinct from old.subscription_status
     or new.stripe_customer_id is distinct from old.stripe_customer_id
     or new.stripe_subscription_id is distinct from old.stripe_subscription_id
     or new.plan_price_id is distinct from old.plan_price_id
     or new.predplatne_stav is distinct from old.predplatne_stav
     or new.predplatne_plan is distinct from old.predplatne_plan
     or new.whop_membership_id is distinct from old.whop_membership_id
     or new.whop_manage_url is distinct from old.whop_manage_url
     or new.owner_id is distinct from old.owner_id then
    raise exception 'chranene_pole' using hint = 'Predplatne meni len platobny system alebo admin.';
  end if;
  return new;
end $$;

-- ---------------- log platieb ----------------
create table if not exists public.platby (
  id             uuid primary key default gen_random_uuid(),
  firma_id       uuid,                    -- settings.owner_id; bez FK – zaznam ostava aj po zmazani firmy
  event          text not null,           -- payment.succeeded, membership.updated, ...
  whop_event_id  text not null unique,    -- hlavicka webhook-id => idempotencia
  whop_id        text,                    -- pay_... / mem_...
  suma           numeric(12,2),
  mena           text,
  plan_kluc      text,
  predlzene_do   date,                    -- vyplnene, ak udalost predlzila predplatne
  vysledok       text,                    -- co sa s firmou stalo (pre ladenie)
  raw            jsonb not null,
  cas            timestamptz not null default now()
);
-- jedna uspesna platba = jedno predlzenie, aj keby Whop poslal udalost s inym webhook-id
create unique index if not exists platby_uspesna_platba_uniq on public.platby (whop_id) where event = 'payment.succeeded';
create index if not exists platby_firma_idx on public.platby (firma_id, cas desc);
alter table public.platby enable row level security;
drop policy if exists platby_citanie on public.platby;
create policy platby_citanie on public.platby for select to authenticated using (firma_id = (select auth.uid()));
-- raw JSON nevidi nikto okrem servera (obsahuje e-mail platitela a pod.)
revoke select on public.platby from anon, authenticated;
grant select (id, firma_id, event, suma, mena, plan_kluc, predlzene_do, cas) on public.platby to authenticated;

-- ---------------- spracovanie udalosti ----------------
-- Vstup = presne to, co poslal Whop (overeny podpis robi Edge Function).
-- Pravidla:
--  payment.succeeded  -> predlzi platne_do o 1 mesiac / 1 rok (od dnes, alebo od konca, ak este plati),
--                        nastavi limit ludi podla planu, stav 'aktivne'
--  payment.failed     -> stav 'neuspesna_platba'; NEZAMYKA – platne_do ostava, po nom 3 dni odklad
--  membership.activated -> stav 'aktivne', ulozi membership a odkaz na spravu
--  membership.updated -> zrusene / expirovane: stav 'zrusene'. Ak Whop pristup odobral hned,
--                        platne_do sa skrati na dnes => este 3 dni odklad, potom zamknutie.
--  ostatne            -> len zapis do logu
create or replace function public.whop_spracuj(p_event_id text, p_type text, p_data jsonb, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row_id   uuid;
  v_firma    uuid;
  v_plan     public.plany%rowtype;
  v_obj_id   text := p_data ->> 'id';
  v_mem_id   text := coalesce(p_data ->> 'membership_id', case when p_type like 'membership.%' then p_data ->> 'id' end);
  v_variant  text := coalesce(p_data ->> 'variant_id', p_data ->> 'plan_id', p_data -> 'plan' ->> 'id', p_data -> 'variant' ->> 'id');
  v_meta     jsonb := coalesce(p_data -> 'metadata', '{}'::jsonb);
  v_suma     numeric;
  v_mena     text;
  v_status   text := p_data ->> 'status';
  v_nove_do  date;
  v_vysl     text := 'zapisane';
  v_set      public.settings%rowtype;
begin
  if p_event_id is null or p_event_id = '' then raise exception 'chyba_event_id'; end if;

  -- 1) idempotencia: rovnaky webhook-id druhy raz = nic
  insert into public.platby (event, whop_event_id, whop_id, raw)
    values (p_type, p_event_id, v_obj_id, coalesce(p_raw, p_data))
    on conflict (whop_event_id) do nothing
    returning id into v_row_id;
  if v_row_id is null then return jsonb_build_object('duplicita', true); end if;

  -- 2) firma: z metadata (checkout), inak podla membership
  begin v_firma := nullif(v_meta ->> 'firma_id', '')::uuid; exception when others then v_firma := null; end;
  if v_firma is null and v_mem_id is not null then
    select s.owner_id into v_firma from public.settings s where s.whop_membership_id = v_mem_id limit 1;
  end if;
  if v_firma is not null and not exists (select 1 from public.settings s where s.owner_id = v_firma) then
    v_firma := null;
  end if;

  -- 3) plan: podla Whop planu, inak z metadata
  if v_variant is not null then select * into v_plan from public.plany where whop_plan_id = v_variant; end if;
  if v_plan.kluc is null and (v_meta ->> 'plan_kluc') is not null then
    select * into v_plan from public.plany where kluc = v_meta ->> 'plan_kluc';
  end if;

  -- suma: Money objekt {"amount":"10.00","currency":"eur"} alebo cislo
  v_suma := coalesce(
    nullif(p_data -> 'amount_charged' ->> 'amount', '')::numeric,
    nullif(p_data -> 'total' ->> 'amount', '')::numeric,
    case when jsonb_typeof(p_data -> 'total') = 'number' then (p_data ->> 'total')::numeric end,
    case when jsonb_typeof(p_data -> 'final_amount') = 'number' then (p_data ->> 'final_amount')::numeric end,
    case when jsonb_typeof(p_data -> 'subtotal') = 'number' then (p_data ->> 'subtotal')::numeric end);
  v_mena := upper(coalesce(p_data -> 'amount_charged' ->> 'currency', p_data -> 'total' ->> 'currency', p_data ->> 'currency'));

  if v_firma is null then
    v_vysl := 'firma_nenajdena';
  else
    perform pg_advisory_xact_lock(hashtext('turno_firma_' || v_firma::text));
    select * into v_set from public.settings where owner_id = v_firma for update;

    if p_type = 'payment.succeeded' then
      if v_plan.kluc is null then
        v_vysl := 'plan_nenajdeny';
      else
        v_nove_do := (greatest(coalesce(v_set.platne_do, current_date), current_date)
                      + case when v_plan.obdobie = 'rocne' then interval '1 year' else interval '1 month' end)::date;
        update public.settings set
          platne_do = v_nove_do, people_limit = v_plan.do_ludi, typ_predplatneho = v_plan.obdobie,
          predplatne_stav = 'aktivne', predplatne_plan = v_plan.kluc,
          whop_membership_id = coalesce(v_mem_id, whop_membership_id)
        where owner_id = v_firma;
        v_vysl := 'predlzene';
      end if;

    elsif p_type = 'payment.failed' then
      update public.settings set predplatne_stav = 'neuspesna_platba' where owner_id = v_firma;
      v_vysl := 'neuspesna_platba';

    elsif p_type in ('membership.activated', 'membership.went_valid') then
      update public.settings set predplatne_stav = 'aktivne',
        whop_membership_id = coalesce(v_mem_id, whop_membership_id),
        whop_manage_url = coalesce(p_data ->> 'manage_url', whop_manage_url),
        predplatne_plan = coalesce(v_plan.kluc, predplatne_plan)
      where owner_id = v_firma;
      v_vysl := 'aktivne';

    elsif p_type in ('membership.updated', 'membership.deactivated', 'membership.went_invalid', 'membership.cancel_at_period_end_changed') then
      update public.settings set
        whop_membership_id = coalesce(v_mem_id, whop_membership_id),
        whop_manage_url = coalesce(p_data ->> 'manage_url', whop_manage_url)
      where owner_id = v_firma;
      if v_status in ('canceled', 'cancelled', 'expired', 'completed') or p_type in ('membership.deactivated', 'membership.went_invalid') then
        -- pristup skoncil: najneskor dnes, potom 3 dni odklad (firma_aktivna)
        update public.settings set predplatne_stav = 'zrusene',
          platne_do = least(coalesce(platne_do, current_date), current_date)
        where owner_id = v_firma;
        v_vysl := 'zrusene';
      elsif v_status = 'past_due' then
        update public.settings set predplatne_stav = 'neuspesna_platba' where owner_id = v_firma;
        v_vysl := 'neuspesna_platba';
      elsif coalesce((p_data ->> 'cancel_at_period_end')::boolean, false) then
        -- zrusene k  koncu obdobia: platne_do sa nemeni, uz sa len neobnovi
        update public.settings set predplatne_stav = 'zrusene' where owner_id = v_firma;
        v_vysl := 'zrusene_ku_koncu';
      elsif v_status in ('active', 'trialing') then
        update public.settings set predplatne_stav = 'aktivne' where owner_id = v_firma;
        v_vysl := 'aktivne';
      end if;
    end if;
  end if;

  update public.platby set firma_id = v_firma, suma = v_suma, mena = v_mena,
    plan_kluc = v_plan.kluc, predlzene_do = v_nove_do, vysledok = v_vysl
  where id = v_row_id;
  return jsonb_build_object('ok', true, 'firma', v_firma, 'vysledok', v_vysl, 'platne_do', v_nove_do);
exception when unique_violation then
  -- ta ista platba (pay_...) uz bola spracovana pod inym webhook-id
  return jsonb_build_object('duplicita', true, 'platba', v_obj_id);
end $$;
revoke execute on function public.whop_spracuj(text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.whop_spracuj(text, text, jsonb, jsonb) to service_role;

-- Ktory plan ma predaj zapnuty (ma Whop plan) – pre checkout Edge Function
create or replace function public.plan_pre_checkout(p_kluc text)
returns table(kluc text, whop_plan_id text, do_ludi integer, obdobie text)
language sql stable security definer set search_path = public as $$
  select p.kluc, p.whop_plan_id, p.do_ludi, p.obdobie from public.plany p
  where p.kluc = p_kluc and p.aktivny and p.whop_plan_id is not null;
$$;
revoke execute on function public.plan_pre_checkout(text) from public, anon;
grant execute on function public.plan_pre_checkout(text) to authenticated, service_role;
