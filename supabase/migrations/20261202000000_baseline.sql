-- =====================================================================
-- TURNO – baseline schemy, presne podla produkcie (ezdphdwdqyhcgwfoiivj)
-- stav k 2.12.2026. Vytiahnute cez pg_catalog (read-only).
-- Na produkcii uz existuje – NESPUSTAT tam. Sluzi na zalozenie
-- testovacieho / lokalneho projektu, na ktory potom idu dalsie migracie.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_cron;

create schema if not exists admin;
create table if not exists admin.config (k text primary key, v text);
alter table admin.config enable row level security;

-- ---------------- tabulky ----------------
create table public.settings (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  punch_mode text not null default 'owner',
  updated_at timestamptz not null default now(),
  invite_code text default upper(substr(md5(((random())::text || (clock_timestamp())::text)), 1, 6)),
  people_limit integer not null default 3,
  stripe_customer_id text,
  stripe_subscription_id text,
  subscription_status text,
  plan_price_id text,
  platne_do date,
  typ_predplatneho text not null default 'mesacne',
  geo_lat double precision,
  geo_lon double precision,
  geo_radius integer not null default 100,
  geo_on boolean not null default false,
  qr_token text,
  geo_mode text not null default 'circle',
  geo_polygon jsonb,
  constraint settings_geo_mode_check check (geo_mode = any (array['circle','polygon'])),
  constraint settings_punch_mode_chk check (punch_mode = any (array['owner','self','stanica'])),
  constraint settings_typ_predplatneho_check check (typ_predplatneho = any (array['mesacne','rocne']))
);
create unique index settings_invite_code_key on public.settings (invite_code) where invite_code is not null;

create table public.employees (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  hourly_rate numeric not null default 0,
  access_code text not null,
  last_login timestamptz,
  created_at timestamptz not null default now(),
  position text,
  face_descriptors jsonb,
  face_consent_at timestamptz,
  removed_at timestamptz,
  constraint employees_owner_id_access_code_key unique (owner_id, access_code)
);

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  date date not null,
  plan_start time,
  plan_end time,
  arrival timestamptz,
  departure timestamptz,
  breaks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index shifts_owner_date_idx on public.shifts (owner_id, date);
create index shifts_employee_idx on public.shifts (employee_id);

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  details text,
  price numeric,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  dates jsonb not null default '[]'::jsonb,
  amount numeric not null default 0,
  note text,
  created_at timestamptz not null default now()
);
create index payments_employee_id_idx on public.payments (employee_id);

create table public.emp_login_fails (
  id bigserial primary key,
  failed_at timestamptz not null default now()
);

create table public.punch_log (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid,
  employee_id uuid,
  shift_id uuid,
  action text,
  at timestamptz not null default now(),
  lat double precision,
  lon double precision,
  acc double precision,
  dist_m integer,
  via text
);

-- ---------------- RLS ----------------
alter table public.settings enable row level security;
alter table public.employees enable row level security;
alter table public.shifts enable row level security;
alter table public.notes enable row level security;
alter table public.payments enable row level security;
alter table public.emp_login_fails enable row level security;
alter table public.punch_log enable row level security;

create policy "owner manages settings" on public.settings for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner manages employees" on public.employees for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner manages shifts" on public.shifts for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "Owners manage their own notes" on public.notes for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner manages payments" on public.payments for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ---------------- funkcie ----------------
create or replace function public.geo_dist_m(a_lat double precision, a_lon double precision, b_lat double precision, b_lon double precision)
returns double precision language sql immutable as $$
  select 2*6371000*asin(sqrt(
    power(sin(radians(b_lat-a_lat)/2),2) +
    cos(radians(a_lat))*cos(radians(b_lat))*power(sin(radians(b_lon-a_lon)/2),2)))
$$;

create or replace function public.je_admin() returns boolean language sql stable security definer set search_path to 'public','auth' as $$
  select coalesce((select u.email = 'filiplazur89@gmail.com' from auth.users u where u.id = auth.uid()), false);
$$;

create or replace function public.log_login_fail() returns void language sql security definer set search_path to 'public' as $$
  insert into public.emp_login_fails default values;
$$;

create or replace function public.check_login_throttle() returns void language plpgsql security definer set search_path to 'public' as $$
declare v_recent int;
begin
  delete from public.emp_login_fails where failed_at < now() - interval '2 minutes';
  select count(*) into v_recent from public.emp_login_fails;
  if v_recent > 30 then raise exception 'too many attempts, try again later'; end if;
end; $$;

create or replace function public.enforce_people_limit() returns trigger language plpgsql security definer as $$
DECLARE lim integer; cnt integer;
BEGIN
  SELECT people_limit INTO lim FROM settings WHERE owner_id = NEW.owner_id;
  IF lim IS NULL THEN lim := 3; END IF;
  SELECT count(*) INTO cnt FROM employees WHERE owner_id = NEW.owner_id;
  IF cnt >= lim THEN RAISE EXCEPTION 'people_limit_reached'; END IF;
  RETURN NEW;
END; $$;
create trigger trg_enforce_people_limit before insert on public.employees for each row execute function public.enforce_people_limit();

create or replace function public.admin_prehlad()
returns table(kod text, plati_do date, typ text, limit_ludi integer, pocet_ludi integer, email text, dni integer)
language plpgsql security definer set search_path to 'public','auth' as $$
begin
  if not public.je_admin() then raise exception 'nemas opravnenie'; end if;
  return query
    select s.invite_code::text, s.platne_do, s.typ_predplatneho::text, s.people_limit::int,
           (select count(*)::int from public.employees e where e.owner_id = s.owner_id),
           u.email::text, (s.platne_do - current_date)::int
    from public.settings s left join auth.users u on u.id = s.owner_id
    order by s.platne_do nulls last;
end $$;

create or replace function public.admin_predlz(p_kod text, p_typ text, p_pocet integer default 1)
returns table(kod text, plati_do date, typ text)
language plpgsql security definer set search_path to 'public','auth' as $$
declare v_zaklad date; v_mes int;
begin
  if not public.je_admin() then raise exception 'nemas opravnenie'; end if;
  if p_typ not in ('mesacne','rocne') then raise exception 'zly typ predplatneho'; end if;
  if p_pocet is null or p_pocet < 1 or p_pocet > 24 then raise exception 'zly pocet obdobi'; end if;
  select greatest(coalesce(s.platne_do, current_date), current_date) into v_zaklad from public.settings s where s.invite_code = p_kod;
  if v_zaklad is null then raise exception 'firma s tymto kodom sa nenasla'; end if;
  v_mes := case when p_typ = 'rocne' then 12 * p_pocet else p_pocet end;
  return query
    with zmena as (
      update public.settings s set platne_do = (v_zaklad + (v_mes || ' months')::interval)::date, typ_predplatneho = p_typ
       where s.invite_code = p_kod returning s.invite_code, s.platne_do, s.typ_predplatneho)
    select z.invite_code::text, z.platne_do, z.typ_predplatneho::text from zmena z;
end $$;

create or replace function public.admin_limit(p_kod text, p_limit integer)
returns table(kod text, limit_ludi integer)
language plpgsql security definer set search_path to 'public','auth' as $$
begin
  if not public.je_admin() then raise exception 'nemas opravnenie'; end if;
  if p_limit is null or p_limit < 1 or p_limit > 100000 then raise exception 'zly limit'; end if;
  return query
    with zmena as (update public.settings s set people_limit = p_limit where s.invite_code = p_kod returning s.invite_code, s.people_limit)
    select z.invite_code::text, z.people_limit::int from zmena z;
end $$;

create or replace function public.admin_nastav(p_kod text, p_datum date, p_typ text)
returns table(kod text, plati_do date, typ text)
language plpgsql security definer set search_path to 'public','auth' as $$
begin
  if not public.je_admin() then raise exception 'nemas opravnenie'; end if;
  if p_typ not in ('mesacne','rocne') then raise exception 'zly typ predplatneho'; end if;
  return query
    with zmena as (update public.settings s set platne_do = p_datum, typ_predplatneho = p_typ where s.invite_code = p_kod returning s.invite_code, s.platne_do, s.typ_predplatneho)
    select z.invite_code::text, z.platne_do, z.typ_predplatneho::text from zmena z;
end $$;

create or replace function public.sub_prehlad(p_kluc text)
returns table(kod text, plati_do date, typ text, limit_ludi integer, email text, dni integer)
language plpgsql security definer set search_path to 'public','admin','auth' as $$
begin
  if p_kluc is null or p_kluc <> (select v from admin.config where k = 'kluc') then raise exception 'zly kluc'; end if;
  return query
    select s.invite_code::text, s.platne_do, s.typ_predplatneho::text, s.people_limit::int, u.email::text, (s.platne_do - current_date)::int
    from public.settings s left join auth.users u on u.id = s.owner_id order by s.platne_do nulls last;
end $$;

create or replace function public.sub_predlz(p_kluc text, p_kod text, p_typ text, p_pocet integer default 1)
returns table(kod text, plati_do date, typ text)
language plpgsql security definer set search_path to 'public','admin' as $$
declare v_zaklad date; v_mes int;
begin
  if p_kluc is null or p_kluc <> (select v from admin.config where k = 'kluc') then raise exception 'zly kluc'; end if;
  if p_typ not in ('mesacne','rocne') then raise exception 'zly typ predplatneho'; end if;
  if p_pocet is null or p_pocet < 1 or p_pocet > 24 then raise exception 'zly pocet obdobi'; end if;
  select greatest(coalesce(s.platne_do, current_date), current_date) into v_zaklad from public.settings s where s.invite_code = p_kod;
  if v_zaklad is null then raise exception 'firma s tymto kodom sa nenasla'; end if;
  v_mes := case when p_typ = 'rocne' then 12 * p_pocet else p_pocet end;
  return query
    with zmena as (update public.settings s set platne_do = (v_zaklad + (v_mes || ' months')::interval)::date, typ_predplatneho = p_typ where s.invite_code = p_kod returning s.invite_code, s.platne_do, s.typ_predplatneho)
    select z.invite_code::text, z.platne_do, z.typ_predplatneho::text from zmena z;
end $$;

create or replace function public.emp_me(p_code text)
returns table(id uuid, name text, hourly_rate numeric, "position" text, punch_mode text, platne_do date, geo_on boolean, geo_radius integer, geo_lat double precision, geo_lon double precision, geo_mode text, geo_polygon jsonb)
language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.check_login_throttle();
  update public.employees e set last_login = now() where e.access_code::text = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); return; end if;
  return query select e.id, e.name, e.hourly_rate, e."position", s.punch_mode::text, s.platne_do, coalesce(s.geo_on,false), coalesce(s.geo_radius,100), s.geo_lat, s.geo_lon, coalesce(s.geo_mode,'circle'), s.geo_polygon
    from public.employees e left join public.settings s on s.owner_id = e.owner_id where e.access_code::text = p_code and e.removed_at is null;
end $$;

create or replace function public.emp_shifts(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.check_login_throttle();
  return query
  select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks
  from public.shifts s join public.employees e on e.id = s.employee_id
  where e.access_code = p_code and s.date >= (current_date - interval '400 days')
  order by s.date desc;
end; $$;

create or replace function public.emp_start(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path to 'public' as $$
declare v_emp uuid; v_own uuid; v_mode text; v_new uuid;
begin
  perform public.check_login_throttle();
  select e.id, e.owner_id, coalesce(st.punch_mode,'owner') into v_emp, v_own, v_mode from public.employees e left join public.settings st on st.owner_id = e.owner_id where e.access_code = p_code and e.removed_at is null limit 1;
  if v_emp is null then perform public.log_login_fail(); raise exception 'unknown code'; end if;
  if v_mode <> 'self' then raise exception 'not allowed'; end if;
  if exists (select 1 from public.shifts s where s.employee_id = v_emp and s.date = current_date and s.arrival is not null and s.departure is null) then raise exception 'already on shift'; end if;
  insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (v_own, v_emp, current_date, now(), '[]'::jsonb) returning shifts.id into v_new;
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = v_new;
end; $$;

create or replace function public.emp_punch(p_code text, p_shift uuid, p_action text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path to 'public' as $$
declare v_emp uuid; v_mode text; v_sh public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open boolean; v_now timestamptz := now(); v_cutoff interval := interval '90 minutes'; v_last_s timestamptz; v_new_id uuid;
begin
  perform public.check_login_throttle();
  select e.id, coalesce(st.punch_mode,'owner') into v_emp, v_mode from public.employees e left join public.settings st on st.owner_id = e.owner_id where e.access_code = p_code and e.removed_at is null limit 1;
  if v_emp is null then perform public.log_login_fail(); raise exception 'unknown code'; end if;
  if v_mode <> 'self' then raise exception 'not allowed'; end if;
  select * into v_sh from public.shifts s where s.id = p_shift;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v_emp then raise exception 'not your shift'; end if;
  if v_sh.date <> current_date then raise exception 'only today'; end if;
  v_brk := coalesce(v_sh.breaks, '[]'::jsonb);
  v_last := case when jsonb_array_length(v_brk) > 0 then v_brk -> (jsonb_array_length(v_brk)-1) else null end;
  v_open := v_last is not null and (v_last ->> 'e') is null;
  if v_open then v_last_s := (v_last ->> 's')::timestamptz; end if;
  if p_action = 'in' and v_sh.arrival is null then
    update public.shifts set arrival = v_now where shifts.id = p_shift;
  elsif p_action = 'out' and v_sh.arrival is not null and v_sh.departure is null then
    if v_open and (v_now - v_last_s) > v_cutoff then
      v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text,'e'], to_jsonb(v_last_s + v_cutoff));
      update public.shifts set departure = v_last_s + v_cutoff, breaks = v_brk where shifts.id = p_shift;
    else
      if v_open then v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text,'e'], to_jsonb(v_now)); end if;
      update public.shifts set departure = v_now, breaks = v_brk where shifts.id = p_shift;
    end if;
  elsif p_action = 'break_start' and v_sh.arrival is not null and v_sh.departure is null and not v_open then
    update public.shifts set breaks = v_brk || jsonb_build_array(jsonb_build_object('s', to_jsonb(v_now), 'e', null)) where shifts.id = p_shift;
  elsif p_action = 'break_end' and v_open then
    if (v_now - v_last_s) > v_cutoff then
      v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text,'e'], to_jsonb(v_last_s + v_cutoff));
      update public.shifts set departure = v_last_s + v_cutoff, breaks = v_brk where shifts.id = p_shift;
      insert into public.shifts(owner_id, employee_id, date, arrival, breaks) select owner_id, v_emp, current_date, v_now, '[]'::jsonb from public.shifts where id = p_shift returning shifts.id into v_new_id;
    else
      v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text,'e'], to_jsonb(v_now));
      update public.shifts set breaks = v_brk where shifts.id = p_shift;
    end if;
  end if;
  if v_new_id is not null then
    return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id in (p_shift, v_new_id) order by (s.id=p_shift) desc;
  else
    return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
  end if;
end; $$;

create or replace function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_emp public.employees%rowtype; v_set public.settings%rowtype; v_dist double precision := null; v_via text := 'gps'; v_res json; v_poly polygon;
begin
  select * into v_emp from public.employees e where e.access_code::text = p_code and e.removed_at is null;
  if not found then raise exception 'zly_kod'; end if;
  select * into v_set from public.settings s where s.owner_id = v_emp.owner_id;
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
    v_via := 'qr';
  elsif coalesce(v_set.geo_on,false) then
    if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
    if coalesce(v_set.geo_mode,'circle') = 'polygon' then
      if v_set.geo_polygon is null or jsonb_array_length(v_set.geo_polygon) < 3 then raise exception 'miesto_nenastavene'; end if;
      select ('(' || string_agg('(' || (pt->>'lon') || ',' || (pt->>'lat') || ')', ',') || ')')::polygon into v_poly from jsonb_array_elements(v_set.geo_polygon) pt;
      if not (point(p_lon, p_lat) <@ v_poly) then raise exception 'mimo_oblasti'; end if;
    else
      if v_set.geo_lat is null or v_set.geo_lon is null then raise exception 'miesto_nenastavene'; end if;
      v_dist := public.geo_dist_m(v_set.geo_lat, v_set.geo_lon, p_lat, p_lon);
      if v_dist > coalesce(v_set.geo_radius,100) + least(coalesce(p_acc,0), 100) then raise exception 'prilis_daleko:%', round(v_dist)::int; end if;
    end if;
  end if;
  select json_agg(to_json(x)) into v_res from public.emp_punch(p_code, p_shift, p_action) x;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, lat, lon, acc, dist_m, via) values (v_emp.owner_id, v_emp.id, p_shift, p_action, p_lat, p_lon, p_acc, round(v_dist)::int, v_via);
  return v_res;
end $$;

create or replace function public.emp_undo_departure(p_code text, p_shift uuid)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path to 'public' as $$
declare v_emp uuid; v_mode text; v_sh public.shifts%rowtype; v_max_arrival timestamptz;
begin
  select e.id, coalesce(st.punch_mode,'owner') into v_emp, v_mode from public.employees e left join public.settings st on st.owner_id = e.owner_id where e.access_code = p_code and e.removed_at is null limit 1;
  if v_emp is null then raise exception 'unknown code'; end if;
  if v_mode <> 'self' then raise exception 'not allowed'; end if;
  select * into v_sh from public.shifts s where s.id = p_shift;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v_emp then raise exception 'not your shift'; end if;
  if v_sh.date <> current_date then raise exception 'only today'; end if;
  if v_sh.departure is null then raise exception 'not departed'; end if;
  select max(arrival) into v_max_arrival from public.shifts s where s.employee_id = v_emp and s.date = current_date and s.arrival is not null;
  if v_sh.arrival is distinct from v_max_arrival then raise exception 'not latest shift'; end if;
  update public.shifts set departure = null where shifts.id = p_shift;
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
end; $$;

create or replace function public.emp_self_register(p_invite text, p_name text)
returns table(id uuid, name text, access_code text)
language plpgsql security definer set search_path to 'public' as $$
declare v_owner uuid; v_code text; v_name text := trim(p_name); v_invite text := upper(trim(p_invite)); v_limit int; v_count int;
begin
  if v_invite is null or length(v_invite) < 4 then raise exception 'invalid invite'; end if;
  if v_name is null or length(v_name) < 2 then raise exception 'invalid name'; end if;
  select s.owner_id into v_owner from public.settings s where s.invite_code = v_invite;
  if v_owner is null then raise exception 'invalid invite'; end if;
  select coalesce(s.people_limit,3) into v_limit from public.settings s where s.owner_id = v_owner;
  select count(*) into v_count from public.employees e where e.owner_id = v_owner;
  if v_count >= v_limit then raise exception 'limit_reached'; end if;
  for i in 1..8 loop
    v_code := lpad(floor(random()*1000000)::int::text, 6, '0');
    begin
      insert into public.employees (owner_id, name, access_code) values (v_owner, v_name, v_code);
      exit;
    exception when unique_violation then if i = 8 then raise; end if;
    end;
  end loop;
  return query select e.id, e.name, e.access_code from public.employees e where e.owner_id = v_owner and e.access_code = v_code;
end; $$;

-- stanica (QR / tvar): spolocna logika prichod / prestavka / navrat / novy prichod
create or replace function public.emp_punch_station(p_code text, p_station text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_emp public.employees%rowtype; v_set public.settings%rowtype; v_sh public.shifts%rowtype; v_planned public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open_brk boolean; v_last_s timestamptz; v_now timestamptz := now(); v_action text; v_cutoff interval := interval '90 minutes';
begin
  select * into v_emp from public.employees e where e.access_code::text = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); raise exception 'zly_kod'; end if;
  select * into v_set from public.settings s where s.owner_id = v_emp.owner_id;
  if v_set.qr_token is null or p_station is null or p_station = '' or p_station <> v_set.qr_token then raise exception 'zla_stanica'; end if;
  select * into v_sh from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is not null and s.departure is null order by s.arrival desc limit 1;
  if v_sh.id is null then
    select * into v_planned from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is null order by s.id limit 1;
    if v_planned.id is null then insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (v_emp.owner_id, v_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
    else update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh; end if;
    v_action := 'in';
  else
    v_brk := coalesce(v_sh.breaks, '[]'::jsonb);
    v_last := case when jsonb_array_length(v_brk) > 0 then v_brk -> (jsonb_array_length(v_brk)-1) else null end;
    v_open_brk := v_last is not null and (v_last ->> 'e') is null;
    if not v_open_brk then
      update public.shifts set breaks = v_brk || jsonb_build_array(jsonb_build_object('s', to_jsonb(v_now), 'e', null)) where shifts.id = v_sh.id returning * into v_sh;
      v_action := 'break';
    else
      v_last_s := (v_last ->> 's')::timestamptz;
      if v_now - v_last_s <= v_cutoff then
        v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text, 'e'], to_jsonb(v_now));
        update public.shifts set breaks = v_brk where shifts.id = v_sh.id returning * into v_sh;
        v_action := 'back';
      else
        update public.shifts set departure = v_last_s + v_cutoff where shifts.id = v_sh.id;
        select * into v_planned from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is null order by s.id limit 1;
        if v_planned.id is null then insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (v_emp.owner_id, v_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
        else update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh; end if;
        v_action := 'in';
      end if;
    end if;
  end if;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, via) values (v_emp.owner_id, v_emp.id, v_sh.id, v_action, 'stanica');
  return json_build_object('action', v_action, 'name', v_emp.name, 'shift', to_json(v_sh));
end $$;

create or replace function public.emp_punch_station_face(p_employee_id uuid, p_station text)
returns json language plpgsql security definer set search_path to 'public' as $$
declare v_emp public.employees%rowtype; v_set public.settings%rowtype; v_sh public.shifts%rowtype; v_planned public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open_brk boolean; v_last_s timestamptz; v_now timestamptz := now(); v_action text; v_cutoff interval := interval '90 minutes';
begin
  select * into v_emp from public.employees e where e.id = p_employee_id and e.removed_at is null;
  if not found then raise exception 'zly_kod'; end if;
  select * into v_set from public.settings s where s.owner_id = v_emp.owner_id;
  if v_set.qr_token is null or p_station is null or p_station = '' or p_station <> v_set.qr_token then raise exception 'zla_stanica'; end if;
  if coalesce(v_set.punch_mode,'owner') <> 'stanica' then raise exception 'not allowed'; end if;
  select * into v_sh from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is not null and s.departure is null order by s.arrival desc limit 1;
  if v_sh.id is null then
    select * into v_planned from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is null order by s.id limit 1;
    if v_planned.id is null then insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (v_emp.owner_id, v_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
    else update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh; end if;
    v_action := 'in';
  else
    v_brk := coalesce(v_sh.breaks, '[]'::jsonb);
    v_last := case when jsonb_array_length(v_brk) > 0 then v_brk -> (jsonb_array_length(v_brk)-1) else null end;
    v_open_brk := v_last is not null and (v_last ->> 'e') is null;
    if not v_open_brk then
      update public.shifts set breaks = v_brk || jsonb_build_array(jsonb_build_object('s', to_jsonb(v_now), 'e', null)) where shifts.id = v_sh.id returning * into v_sh;
      v_action := 'break';
    else
      v_last_s := (v_last ->> 's')::timestamptz;
      if v_now - v_last_s <= v_cutoff then
        v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text, 'e'], to_jsonb(v_now));
        update public.shifts set breaks = v_brk where shifts.id = v_sh.id returning * into v_sh;
        v_action := 'back';
      else
        update public.shifts set departure = v_last_s + v_cutoff where shifts.id = v_sh.id;
        select * into v_planned from public.shifts s where s.employee_id = v_emp.id and s.date = current_date and s.arrival is null order by s.id limit 1;
        if v_planned.id is null then insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (v_emp.owner_id, v_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
        else update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh; end if;
        v_action := 'in';
      end if;
    end if;
  end if;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, via) values (v_emp.owner_id, v_emp.id, v_sh.id, v_action, 'stanica_tvar');
  return json_build_object('action', v_action, 'name', v_emp.name, 'shift', to_json(v_sh));
end $$;

create or replace function public.station_face_data(p_station text)
returns table(id uuid, name text, face_descriptors jsonb)
language plpgsql security definer set search_path to 'public' as $$
declare v_set public.settings%rowtype;
begin
  select * into v_set from public.settings s where s.qr_token = p_station;
  if not found or p_station is null or p_station = '' then raise exception 'zla_stanica'; end if;
  return query select e.id, e.name, e.face_descriptors from public.employees e where e.owner_id = v_set.owner_id and e.face_descriptors is not null and e.removed_at is null;
end $$;

-- pg_cron poistka: otvorena prestavka na stanici dlhsia ako 90 min = koniec zmeny
select cron.schedule('turno-close-stale-station-breaks', '*/5 * * * *', $cron$
  update public.shifts s set departure = ((s.breaks -> (jsonb_array_length(s.breaks)-1) ->> 's')::timestamptz + interval '90 minutes')
  from public.employees e join public.settings st on st.owner_id = e.owner_id
  where s.employee_id = e.id and st.punch_mode = 'stanica' and s.arrival is not null and s.departure is null
    and jsonb_array_length(s.breaks) > 0 and (s.breaks -> (jsonb_array_length(s.breaks)-1) ->> 'e') is null
    and ((s.breaks -> (jsonb_array_length(s.breaks)-1) ->> 's')::timestamptz + interval '90 minutes') < now();
$cron$);
