-- =====================================================================
-- Oprava: zaznam zleho pokusu (emp_login_fails) sa pri "raise exception" vratil
-- spat spolu s celou transakciou => obmedzenie skusania kodov nikdy nezabralo.
-- Funkcie preto pri zlom kode / zlej stanici NEHADZU vynimku, ale vratia
-- prazdny vysledok (table) alebo {"error": "..."} (json). Zaznam ostane ulozeny.
-- =====================================================================

create or replace function public._emp_by_code(p_code text) returns public.employees
language plpgsql security definer set search_path = public as $$
declare v public.employees;
begin
  perform public.check_login_throttle();
  if p_code is not null and p_code ~ '^[0-9]{4,10}$' then
    select * into v from public.employees e where e.access_code = p_code and e.removed_at is null;
  end if;
  if v.id is null then perform public.log_login_fail(); end if;
  return v;   -- volajuci kontroluje v.id is null
end $$;
revoke execute on function public._emp_by_code(text) from public, anon, authenticated;

create or replace function public.emp_shifts(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return; end if;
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
  if v.id is null then return; end if;
  select coalesce(st.punch_mode, 'owner') into v_mode from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  if exists (select 1 from public.shifts s where s.employee_id = v.id and s.arrival is not null and s.departure is null) then
    raise exception 'already on shift';
  end if;
  insert into public.shifts (owner_id, employee_id, date, arrival, breaks)
    values (v.owner_id, v.id, (now() at time zone 'Europe/Bratislava')::date, now(), '[]'::jsonb) returning shifts.id into v_new;
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = v_new;
end $$;
revoke execute on function public.emp_start(text) from public, anon, authenticated;

create or replace function public.emp_start_geo(p_code text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_poly polygon; v_res json;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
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

create or replace function public.emp_punch(p_code text, p_shift uuid, p_action text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_mode text; v_sh public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open boolean; v_now timestamptz := now(); v_cutoff interval := interval '90 minutes'; v_last_s timestamptz; v_new_id uuid;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return; end if;
  select coalesce(st.punch_mode, 'owner') into v_mode from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  -- nocna zmena: odchod / prestavka aj po polnoci (zmena z vcera, stale otvorena)
  if v_sh.date <> (v_now at time zone 'Europe/Bratislava')::date and not (v_sh.arrival is not null and v_sh.departure is null and v_sh.date >= (v_now at time zone 'Europe/Bratislava')::date - 1) then
    raise exception 'only today';
  end if;
  v_brk := coalesce(v_sh.breaks, '[]'::jsonb);
  v_last := case when jsonb_array_length(v_brk) > 0 then v_brk -> (jsonb_array_length(v_brk)-1) else null end;
  v_open := v_last is not null and (v_last ->> 'e') is null;
  if v_open then v_last_s := (v_last ->> 's')::timestamptz; end if;
  if p_action = 'in' and v_sh.arrival is null then
    if exists (select 1 from public.shifts s where s.employee_id = v.id and s.arrival is not null and s.departure is null and s.id <> p_shift) then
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
      insert into public.shifts(owner_id, employee_id, date, arrival, breaks) values (v.owner_id, v.id, (v_now at time zone 'Europe/Bratislava')::date, v_now, '[]'::jsonb) returning shifts.id into v_new_id;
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
revoke execute on function public.emp_punch(text, uuid, text) from public, anon, authenticated;

create or replace function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_via text := 'gps'; v_res json; v_poly polygon;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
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

create or replace function public.emp_undo_departure(p_code text, p_shift uuid)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_sh public.shifts%rowtype; v_max_arrival timestamptz;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return; end if;
  select * into v_set from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_set.punch_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if coalesce(v_set.emp_opravy, 'vratit') = 'nic' then raise exception 'oprava_zakazana'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null then raise exception 'no shift'; end if;
  if v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  if v_sh.departure is null then raise exception 'not departed'; end if;
  if v_sh.departure < now() - make_interval(mins => coalesce(v_set.emp_oprava_min, 10)) then raise exception 'oprava_neskoro'; end if;
  select max(s.arrival) into v_max_arrival from public.shifts s where s.employee_id = v.id and s.arrival is not null;
  if v_sh.arrival is distinct from v_max_arrival then raise exception 'not latest shift'; end if;
  if exists (select 1 from public.shifts s where s.employee_id = v.id and s.arrival is not null and s.departure is null) then
    raise exception 'already on shift';
  end if;
  update public.shifts set departure = null where shifts.id = p_shift;
  insert into public.opravy_log (owner_id, employee_id, shift_id, akcia, povodne, nove)
    values (v.owner_id, v.id, p_shift, 'vratenie_odchodu', jsonb_build_object('departure', v_sh.departure), jsonb_build_object('departure', null));
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
end $$;

create or replace function public.emp_uprav_cas(p_code text, p_shift uuid, p_arrival timestamptz, p_departure timestamptz)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_sh public.shifts%rowtype; v_today date := (now() at time zone 'Europe/Bratislava')::date;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return; end if;
  select * into v_set from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_set.punch_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if coalesce(v_set.emp_opravy, 'vratit') <> 'upravit' then raise exception 'oprava_zakazana'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null or v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  if v_sh.date < v_today - 1 or (v_sh.date = v_today - 1 and coalesce(v_sh.departure, now()) < (v_today::timestamp at time zone 'Europe/Bratislava')) then
    raise exception 'oprava_neskoro';
  end if;
  if p_arrival is null or p_arrival > now() + interval '1 minute' then raise exception 'zly_cas'; end if;
  if p_departure is not null and (p_departure <= p_arrival or p_departure > now() + interval '1 minute') then raise exception 'zly_cas'; end if;
  if coalesce(p_departure, now()) - p_arrival > interval '16 hours' then raise exception 'zly_cas'; end if;
  if v_sh.departure is null and p_departure is not null then raise exception 'zly_cas'; end if;
  update public.shifts set arrival = p_arrival, departure = p_departure where shifts.id = p_shift;
  insert into public.opravy_log (owner_id, employee_id, shift_id, akcia, povodne, nove)
    values (v.owner_id, v.id, p_shift, 'uprava_casu',
            jsonb_build_object('arrival', v_sh.arrival, 'departure', v_sh.departure),
            jsonb_build_object('arrival', p_arrival, 'departure', p_departure));
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
end $$;

create or replace function public.emp_self_register(p_invite text, p_name text)
returns table(id uuid, name text, access_code text)
language plpgsql security definer set search_path = public as $$
declare v_owner uuid; v_code text; v_name text := trim(p_name); v_invite text := upper(trim(p_invite)); v_limit int; v_count int;
begin
  perform public.check_login_throttle();
  if v_name is null or length(v_name) < 2 or length(v_name) > 80 then raise exception 'invalid name'; end if;
  if v_invite is not null and length(v_invite) >= 4 then
    select s.owner_id, coalesce(s.people_limit, 3) into v_owner, v_limit from public.settings s where s.invite_code = v_invite;
  end if;
  if v_owner is null then perform public.log_login_fail(); return; end if;   -- prazdny vysledok = zly kod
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

create or replace function public.emp_punch_station(p_code text, p_station text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if v_set.station_token is null or coalesce(p_station, '') = '' or p_station <> v_set.station_token then
    perform public.log_login_fail();
    return json_build_object('error', 'zla_stanica');
  end if;
  return public._station_punch(v, 'stanica');
end $$;

create or replace function public.emp_punch_station_face(p_employee_id uuid, p_station text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype;
begin
  perform public.check_login_throttle();
  select * into v_set from public.settings s where s.station_token = p_station and coalesce(p_station, '') <> '';
  if not found then perform public.log_login_fail(); return json_build_object('error', 'zla_stanica'); end if;
  select * into v from public.employees e where e.id = p_employee_id and e.owner_id = v_set.owner_id and e.removed_at is null;
  if not found then return json_build_object('error', 'zly_kod'); end if;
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
  if not found then perform public.log_login_fail(); return; end if;
  return query select e.id, e.name, e.face_descriptors from public.employees e
    where e.owner_id = v_set.owner_id and e.face_descriptors is not null and e.removed_at is null;
end $$;

-- "dnes" podla slovenskeho casu (server bezi v UTC: medzi 0:00 a 1:00/2:00 by inak patrila zmena vcerajsku)
create or replace function public._station_punch(p_emp public.employees, p_via text) returns json
language plpgsql security definer set search_path = public as $$
declare v_sh public.shifts%rowtype; v_planned public.shifts%rowtype; v_brk jsonb; v_last jsonb; v_open_brk boolean; v_last_s timestamptz; v_now timestamptz := now(); v_action text; v_cutoff interval := interval '90 minutes';
        v_today date := (now() at time zone 'Europe/Bratislava')::date;
begin
  if not public.firma_aktivna(p_emp.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || p_emp.id::text));
  if exists (select 1 from public.punch_log pl where pl.employee_id = p_emp.id and pl.via like 'stanica%' and pl.at > v_now - interval '20 seconds') then
    return json_build_object('error', 'prilis_rychlo');
  end if;
  select * into v_sh from public.shifts s where s.employee_id = p_emp.id and s.date >= v_today - 1 and s.arrival is not null and s.departure is null order by s.arrival desc limit 1;
  if v_sh.id is null then
    select * into v_planned from public.shifts s where s.employee_id = p_emp.id and s.date = v_today and s.arrival is null order by s.plan_start nulls last, s.id limit 1;
    if v_planned.id is null then
      insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (p_emp.owner_id, p_emp.id, v_today, v_now, '[]'::jsonb) returning * into v_sh;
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
        select * into v_planned from public.shifts s where s.employee_id = p_emp.id and s.date = v_today and s.arrival is null order by s.plan_start nulls last, s.id limit 1;
        if v_planned.id is null then
          insert into public.shifts (owner_id, employee_id, date, arrival, breaks) values (p_emp.owner_id, p_emp.id, v_today, v_now, '[]'::jsonb) returning * into v_sh;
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
revoke execute on function public._station_punch(public.employees, text) from public, anon, authenticated;
