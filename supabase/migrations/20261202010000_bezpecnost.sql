-- =====================================================================
-- FAZA 0 – bezpecnostne opravy (viz AUDIT.md, body B1–B9)
-- Idempotentne, da sa spustit aj opakovane.
-- =====================================================================

-- ---------- B2: pristupove kody zamestnancov musia byt unikatne globalne ----------
-- Predtym unique (owner_id, access_code) => dvaja ludia z roznych firiem mohli mat
-- rovnaky kod a emp_* funkcie (where access_code = p_code limit 1) by pustili
-- zamestnanca firmy A do firmy B.
create unique index if not exists employees_access_code_uniq on public.employees (access_code);

-- ---------- B3: obmedzenie skusania kodov podla IP ----------
alter table public.emp_login_fails add column if not exists ip text;
create index if not exists emp_login_fails_ip_idx on public.emp_login_fails (ip, failed_at);

create or replace function public.req_ip() returns text
language sql stable set search_path = public as $$
  select coalesce(
    nullif(current_setting('request.headers', true), '')::json ->> 'cf-connecting-ip',
    nullif(current_setting('request.headers', true), '')::json ->> 'x-real-ip',
    nullif(split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1), ''),
    'lokalne')
$$;

create or replace function public.log_login_fail() returns void
language sql security definer set search_path = public as $$
  insert into public.emp_login_fails (ip) values (public.req_ip());
$$;

-- 20 zlych pokusov z jednej IP za 10 min => stop. Globalna poistka 3000 / 2 min.
create or replace function public.check_login_throttle() returns void
language plpgsql security definer set search_path = public as $$
declare v_ip text := public.req_ip(); v_n int;
begin
  delete from public.emp_login_fails where failed_at < now() - interval '15 minutes';
  select count(*) into v_n from public.emp_login_fails where ip = v_ip and failed_at > now() - interval '10 minutes';
  if v_n >= 20 then raise exception 'too_many_attempts'; end if;
  select count(*) into v_n from public.emp_login_fails where failed_at > now() - interval '2 minutes';
  if v_n >= 3000 then raise exception 'too_many_attempts'; end if;
end $$;

-- ---------- B6: predplatne sa kontroluje aj na serveri, nie len v prehliadaci ----------
-- Zamknute = platne_do + 3 dni odkladu < dnes. platne_do null = bez obmedzenia (free plan).
create or replace function public.firma_aktivna(p_owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select s.platne_do is null or s.platne_do + 3 >= current_date
                   from public.settings s where s.owner_id = p_owner), true)
$$;

-- Jedno miesto, kde sa overuje kod zamestnanca (throttle + log zlych pokusov).
create or replace function public._emp_by_code(p_code text) returns public.employees
language plpgsql security definer set search_path = public as $$
declare v public.employees;
begin
  perform public.check_login_throttle();
  if p_code is null or p_code !~ '^[0-9]{4,10}$' then
    perform public.log_login_fail(); raise exception 'zly_kod';
  end if;
  select * into v from public.employees e where e.access_code = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); raise exception 'zly_kod'; end if;
  return v;
end $$;

-- ---------- B5: QR plagat (?qr=) a stanica (?stanica=) maju rozne tokeny ----------
-- Token z plagatu na stene videl hocikto – a ten isty token odomykal biometricke
-- data (popisy tvari) cez station_face_data a pipanie za lubovolny kod.
alter table public.settings alter column qr_token set default encode(extensions.gen_random_bytes(9), 'hex');
update public.settings set qr_token = encode(extensions.gen_random_bytes(9), 'hex') where qr_token is null;
alter table public.settings add column if not exists station_token text default encode(extensions.gen_random_bytes(16), 'hex');
update public.settings set station_token = encode(extensions.gen_random_bytes(16), 'hex') where station_token is null;
create unique index if not exists settings_station_token_key on public.settings (station_token);

-- ---------- B1: majitel si nesmie sam menit predplatne / limit cez API ----------
create or replace function public.settings_chran_platby() returns trigger
language plpgsql set search_path = public as $$
begin
  -- len beznych pouzivatelov (anon/authenticated). Admin funkcie (security definer),
  -- webhook (service_role) a migracie bezia pod inou rolou.
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.people_limit := 3; new.platne_do := null; new.typ_predplatneho := 'mesacne';
    new.subscription_status := null; new.stripe_customer_id := null;
    new.stripe_subscription_id := null; new.plan_price_id := null;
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
     or new.owner_id is distinct from old.owner_id then
    raise exception 'chranene_pole' using hint = 'Predplatne meni len platobny system alebo admin.';
  end if;
  return new;
end $$;
drop trigger if exists trg_settings_chran_platby on public.settings;
create trigger trg_settings_chran_platby before insert or update on public.settings
  for each row execute function public.settings_chran_platby();

-- ---------- B4: zmena / vyplata sa nesmie odkazovat na zamestnanca inej firmy ----------
create or replace function public.over_vlastneho_zamestnanca() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.employees e where e.id = new.employee_id and e.owner_id = new.owner_id) then
    raise exception 'cudzi_zamestnanec';
  end if;
  return new;
end $$;
drop trigger if exists trg_shifts_vlastny on public.shifts;
create trigger trg_shifts_vlastny before insert or update of employee_id, owner_id on public.shifts
  for each row execute function public.over_vlastneho_zamestnanca();
drop trigger if exists trg_payments_vlastny on public.payments;
create trigger trg_payments_vlastny before insert or update of employee_id, owner_id on public.payments
  for each row execute function public.over_vlastneho_zamestnanca();

-- ---------- B6 pokr.: zapisy majitela len pri platnom predplatnom ----------
-- (citanie ide vzdy – data sa nikdy neschovavaju ani nemazu)
do $$
declare t text;
begin
  foreach t in array array['employees','shifts','notes','payments'] loop
    execute format('drop policy if exists "owner manages %1$s" on public.%1$I', t);
    execute format('drop policy if exists "Owners manage their own notes" on public.%1$I', t);
    execute format('drop policy if exists "%1$s_citanie" on public.%1$I', t);
    execute format('drop policy if exists "%1$s_zapis" on public.%1$I', t);
    execute format('drop policy if exists "%1$s_uprava" on public.%1$I', t);
    execute format('drop policy if exists "%1$s_mazanie" on public.%1$I', t);
    execute format('create policy "%1$s_citanie" on public.%1$I for select to authenticated using (owner_id = (select auth.uid()))', t);
    execute format('create policy "%1$s_zapis" on public.%1$I for insert to authenticated with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())))', t);
    execute format('create policy "%1$s_uprava" on public.%1$I for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())))', t);
    execute format('create policy "%1$s_mazanie" on public.%1$I for delete to authenticated using (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())))', t);
  end loop;
end $$;
drop policy if exists "owner manages settings" on public.settings;
create policy "owner manages settings" on public.settings for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- ---------- B7: admin len s overenym e-mailom ----------
create or replace function public.je_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select coalesce((select u.email = 'filiplazur89@gmail.com' and u.email_confirmed_at is not null
                   from auth.users u where u.id = auth.uid()), false);
$$;

-- ---------- prepisane funkcie zamestnanca (pouzivaju _emp_by_code) ----------
create or replace function public.emp_shifts(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees;
begin
  v := public._emp_by_code(p_code);
  return query
    select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks
    from public.shifts s where s.employee_id = v.id and s.date >= (current_date - interval '400 days')
    order by s.date desc;
end $$;

create or replace function public.emp_start(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_mode text; v_new uuid;
begin
  v := public._emp_by_code(p_code);
  select coalesce(st.punch_mode, 'owner') into v_mode from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  -- zamok na zamestnanca: dve sucasne volania (dvojklik, 2 zariadenia) nevytvoria 2 zmeny
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  if exists (select 1 from public.shifts s where s.employee_id = v.id and s.date = current_date and s.arrival is not null and s.departure is null) then
    raise exception 'already on shift';
  end if;
  insert into public.shifts (owner_id, employee_id, date, arrival, breaks)
    values (v.owner_id, v.id, current_date, now(), '[]'::jsonb) returning shifts.id into v_new;
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = v_new;
end $$;

create or replace function public.emp_punch(p_code text, p_shift uuid, p_action text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_mode text; v_sh public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open boolean; v_now timestamptz := now(); v_cutoff interval := interval '90 minutes'; v_last_s timestamptz; v_new_id uuid;
begin
  v := public._emp_by_code(p_code);
  select coalesce(st.punch_mode, 'owner') into v_mode from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  if v_sh.date <> current_date then raise exception 'only today'; end if;
  v_brk := coalesce(v_sh.breaks, '[]'::jsonb);
  v_last := case when jsonb_array_length(v_brk) > 0 then v_brk -> (jsonb_array_length(v_brk)-1) else null end;
  v_open := v_last is not null and (v_last ->> 'e') is null;
  if v_open then v_last_s := (v_last ->> 's')::timestamptz; end if;
  if p_action = 'in' and v_sh.arrival is null then
    -- ak uz ma inu otvorenu zmenu, druhu nezacneme (2 zariadenia naraz)
    if exists (select 1 from public.shifts s where s.employee_id = v.id and s.date = current_date and s.arrival is not null and s.departure is null and s.id <> p_shift) then
      raise exception 'already on shift';
    end if;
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
      insert into public.shifts(owner_id, employee_id, date, arrival, breaks) values (v.owner_id, v.id, current_date, v_now, '[]'::jsonb) returning shifts.id into v_new_id;
    else
      v_brk := jsonb_set(v_brk, array[(jsonb_array_length(v_brk)-1)::text,'e'], to_jsonb(v_now));
      update public.shifts set breaks = v_brk where shifts.id = p_shift;
    end if;
  end if;
  if v_new_id is not null then
    return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id in (p_shift, v_new_id) order by (s.id = p_shift) desc;
  else
    return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
  end if;
end $$;

create or replace function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_via text := 'gps'; v_res json; v_poly polygon;
begin
  v := public._emp_by_code(p_code);
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
    v_via := 'qr';
  elsif coalesce(v_set.geo_on, false) and p_action in ('in', 'out') then
    if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
    if coalesce(v_set.geo_mode, 'circle') = 'polygon' then
      if v_set.geo_polygon is null or jsonb_array_length(v_set.geo_polygon) < 3 then raise exception 'miesto_nenastavene'; end if;
      select ('(' || string_agg('(' || (pt->>'lon') || ',' || (pt->>'lat') || ')', ',') || ')')::polygon into v_poly from jsonb_array_elements(v_set.geo_polygon) pt;
      if not (point(p_lon, p_lat) <@ v_poly) then raise exception 'mimo_oblasti'; end if;
    else
      if v_set.geo_lat is null or v_set.geo_lon is null then raise exception 'miesto_nenastavene'; end if;
      v_dist := public.geo_dist_m(v_set.geo_lat, v_set.geo_lon, p_lat, p_lon);
      if v_dist > coalesce(v_set.geo_radius, 100) + least(coalesce(p_acc, 0), 100) then raise exception 'prilis_daleko:%', round(v_dist)::int; end if;
    end if;
  end if;
  select json_agg(to_json(x)) into v_res from public.emp_punch(p_code, p_shift, p_action) x;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, lat, lon, acc, dist_m, via)
    values (v.owner_id, v.id, p_shift, p_action, p_lat, p_lon, p_acc, round(v_dist)::int, v_via);
  return v_res;
end $$;

-- Pre poziadavku na GPS v appke: geo-start (prichod bez naplanovanej zmeny) tiez overi polohu.
create or replace function public.emp_start_geo(p_code text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_poly polygon; v_res json;
begin
  v := public._emp_by_code(p_code);
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
  elsif coalesce(v_set.geo_on, false) then
    if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
    if coalesce(v_set.geo_mode, 'circle') = 'polygon' then
      if v_set.geo_polygon is null or jsonb_array_length(v_set.geo_polygon) < 3 then raise exception 'miesto_nenastavene'; end if;
      select ('(' || string_agg('(' || (pt->>'lon') || ',' || (pt->>'lat') || ')', ',') || ')')::polygon into v_poly from jsonb_array_elements(v_set.geo_polygon) pt;
      if not (point(p_lon, p_lat) <@ v_poly) then raise exception 'mimo_oblasti'; end if;
    else
      if v_set.geo_lat is null or v_set.geo_lon is null then raise exception 'miesto_nenastavene'; end if;
      v_dist := public.geo_dist_m(v_set.geo_lat, v_set.geo_lon, p_lat, p_lon);
      if v_dist > coalesce(v_set.geo_radius, 100) + least(coalesce(p_acc, 0), 100) then raise exception 'prilis_daleko:%', round(v_dist)::int; end if;
    end if;
  end if;
  select json_agg(to_json(x)) into v_res from public.emp_start(p_code) x;
  insert into public.punch_log(owner_id, employee_id, action, lat, lon, acc, dist_m, via)
    values (v.owner_id, v.id, 'start', p_lat, p_lon, p_acc, round(v_dist)::int, case when coalesce(p_qr,'') <> '' then 'qr' else 'gps' end);
  return v_res;
end $$;

create or replace function public.emp_undo_departure(p_code text, p_shift uuid)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_mode text; v_sh public.shifts%rowtype; v_max_arrival timestamptz;
begin
  v := public._emp_by_code(p_code);
  select coalesce(st.punch_mode, 'owner') into v_mode from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  if v_sh.date <> current_date then raise exception 'only today'; end if;
  if v_sh.departure is null then raise exception 'not departed'; end if;
  select max(s.arrival) into v_max_arrival from public.shifts s where s.employee_id = v.id and s.date = current_date and s.arrival is not null;
  if v_sh.arrival is distinct from v_max_arrival then raise exception 'not latest shift'; end if;
  update public.shifts set departure = null where shifts.id = p_shift;
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
end $$;

-- emp_me: zachovava povodne spravanie (prazdny vysledok pri zlom kode), ale s throttlingom
create or replace function public.emp_me(p_code text)
returns table(id uuid, name text, hourly_rate numeric, "position" text, punch_mode text, platne_do date, geo_on boolean, geo_radius integer, geo_lat double precision, geo_lon double precision, geo_mode text, geo_polygon jsonb)
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_login_throttle();
  if p_code is null or p_code !~ '^[0-9]{4,10}$' then perform public.log_login_fail(); return; end if;
  update public.employees e set last_login = now() where e.access_code = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); return; end if;
  return query select e.id, e.name, e.hourly_rate, e."position", s.punch_mode::text, s.platne_do, coalesce(s.geo_on, false), coalesce(s.geo_radius, 100), s.geo_lat, s.geo_lon, coalesce(s.geo_mode, 'circle'), s.geo_polygon
    from public.employees e left join public.settings s on s.owner_id = e.owner_id
    where e.access_code = p_code and e.removed_at is null;
end $$;

create or replace function public.emp_self_register(p_invite text, p_name text)
returns table(id uuid, name text, access_code text)
language plpgsql security definer set search_path = public as $$
declare v_owner uuid; v_code text; v_name text := trim(p_name); v_invite text := upper(trim(p_invite)); v_limit int; v_count int;
begin
  perform public.check_login_throttle();
  if v_invite is null or length(v_invite) < 4 then perform public.log_login_fail(); raise exception 'invalid invite'; end if;
  if v_name is null or length(v_name) < 2 or length(v_name) > 80 then raise exception 'invalid name'; end if;
  select s.owner_id, coalesce(s.people_limit, 3) into v_owner, v_limit from public.settings s where s.invite_code = v_invite;
  if v_owner is null then perform public.log_login_fail(); raise exception 'invalid invite'; end if;
  if not public.firma_aktivna(v_owner) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_firma_' || v_owner::text));
  select count(*) into v_count from public.employees e where e.owner_id = v_owner and e.removed_at is null;
  if v_count >= v_limit then raise exception 'limit_reached'; end if;
  for i in 1..12 loop
    v_code := lpad(floor(random() * 1000000)::int::text, 6, '0');
    begin
      insert into public.employees (owner_id, name, access_code) values (v_owner, v_name, v_code);
      exit;
    exception when unique_violation then if i = 12 then raise; end if;
    end;
  end loop;
  return query select e.id, e.name, e.access_code from public.employees e where e.access_code = v_code;
end $$;

-- limit ludi: archivovani (removed_at) sa nepocitaju, ako v klientovi
create or replace function public.enforce_people_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; cnt integer;
begin
  select people_limit into lim from public.settings where owner_id = new.owner_id;
  if lim is null then lim := 3; end if;
  select count(*) into cnt from public.employees where owner_id = new.owner_id and removed_at is null;
  if cnt >= lim then raise exception 'people_limit_reached'; end if;
  return new;
end $$;

-- stanica: spolocne jadro pre QR aj tvar
create or replace function public._station_punch(p_emp public.employees, p_via text) returns json
language plpgsql security definer set search_path = public as $$
declare v_sh public.shifts%rowtype; v_planned public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open_brk boolean; v_last_s timestamptz; v_now timestamptz := now(); v_action text; v_cutoff interval := interval '90 minutes';
begin
  if not public.firma_aktivna(p_emp.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || p_emp.id::text));
  -- rychle dvojite priloženie toho isteho kodu (do 20 s) neurobi prichod + prestavku
  if exists (select 1 from public.punch_log pl where pl.employee_id = p_emp.id and pl.via like 'stanica%' and pl.at > v_now - interval '20 seconds') then
    raise exception 'prilis_rychlo';
  end if;
  select * into v_sh from public.shifts s where s.employee_id = p_emp.id and s.date = current_date and s.arrival is not null and s.departure is null order by s.arrival desc limit 1;
  if v_sh.id is null then
    select * into v_planned from public.shifts s where s.employee_id = p_emp.id and s.date = current_date and s.arrival is null order by s.plan_start nulls last, s.id limit 1;
    if v_planned.id is null then
      insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (p_emp.owner_id, p_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
    else
      update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh;
    end if;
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
        select * into v_planned from public.shifts s where s.employee_id = p_emp.id and s.date = current_date and s.arrival is null order by s.plan_start nulls last, s.id limit 1;
        if v_planned.id is null then
          insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (p_emp.owner_id, p_emp.id, current_date, v_now, '[]'::jsonb) returning * into v_sh;
        else
          update public.shifts set arrival = v_now where shifts.id = v_planned.id returning * into v_sh;
        end if;
        v_action := 'in';
      end if;
    end if;
  end if;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, via) values (p_emp.owner_id, p_emp.id, v_sh.id, v_action, p_via);
  return json_build_object('action', v_action, 'name', p_emp.name, 'shift', to_json(v_sh));
end $$;

create or replace function public.emp_punch_station(p_code text, p_station text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype;
begin
  v := public._emp_by_code(p_code);
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if v_set.station_token is null or coalesce(p_station, '') = '' or p_station <> v_set.station_token then
    perform public.log_login_fail(); raise exception 'zla_stanica';
  end if;
  return public._station_punch(v, 'stanica');
end $$;

create or replace function public.emp_punch_station_face(p_employee_id uuid, p_station text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype;
begin
  perform public.check_login_throttle();
  select * into v_set from public.settings s where s.station_token = p_station and coalesce(p_station, '') <> '';
  if not found then perform public.log_login_fail(); raise exception 'zla_stanica'; end if;
  select * into v from public.employees e where e.id = p_employee_id and e.owner_id = v_set.owner_id and e.removed_at is null;
  if not found then raise exception 'zly_kod'; end if;
  if coalesce(v_set.punch_mode, 'owner') <> 'stanica' then raise exception 'not allowed'; end if;
  return public._station_punch(v, 'stanica_tvar');
end $$;

create or replace function public.station_face_data(p_station text)
returns table(id uuid, name text, face_descriptors jsonb)
language plpgsql security definer set search_path = public as $$
declare v_set public.settings%rowtype;
begin
  perform public.check_login_throttle();
  select * into v_set from public.settings s where s.station_token = p_station and coalesce(p_station, '') <> '';
  if not found then perform public.log_login_fail(); raise exception 'zla_stanica'; end if;
  return query select e.id, e.name, e.face_descriptors from public.employees e
    where e.owner_id = v_set.owner_id and e.face_descriptors is not null and e.removed_at is null;
end $$;

-- Overenie tokenu stanice bez pipnutia (stanica pri starte zisti, ci je odkaz platny)
create or replace function public.station_check(p_station text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_login_throttle();
  if exists (select 1 from public.settings s where s.station_token = p_station and coalesce(p_station, '') <> '') then return true; end if;
  perform public.log_login_fail();
  return false;
end $$;

alter function public.geo_dist_m(double precision, double precision, double precision, double precision) set search_path = public;

-- ---------- B8: pomocne funkcie nesmu byt volatelne zvonka ----------
-- (anon cez log_login_fail() vedel 31x zavolat a zablokovat prihlasenie vsetkym)
revoke execute on function public.log_login_fail() from public, anon, authenticated;
revoke execute on function public.check_login_throttle() from public, anon, authenticated;
revoke execute on function public.enforce_people_limit() from public, anon, authenticated;
revoke execute on function public._emp_by_code(text) from public, anon, authenticated;
revoke execute on function public._station_punch(public.employees, text) from public, anon, authenticated;
revoke execute on function public.over_vlastneho_zamestnanca() from public, anon, authenticated;
revoke execute on function public.req_ip() from public, anon, authenticated;
revoke execute on function public.admin_prehlad() from public, anon;
revoke execute on function public.admin_predlz(text, text, integer) from public, anon;
revoke execute on function public.admin_limit(text, integer) from public, anon;
revoke execute on function public.admin_nastav(text, date, text) from public, anon;
-- emp_punch je vnutorna (vola ju emp_punch_geo, ktora overuje polohu) – priame volanie
-- by GPS kontrolu obislo
revoke execute on function public.emp_punch(text, uuid, text) from public, anon, authenticated;
-- emp_start bez polohy obchadzal GPS – klient pouziva emp_start_geo
revoke execute on function public.emp_start(text) from public, anon, authenticated;
grant execute on function public.emp_start_geo(text, double precision, double precision, double precision, text) to anon, authenticated;
grant execute on function public.station_check(text) to anon, authenticated;
