-- Opravy po teste "nesikovny zamestnanec" (12/2026)
-- 1) Odchod "Bez zakazky" atomicky v jednom volani (predtym sa zakazka zmazala aj pri neuspesnom odchode).
--    Pri p_bez_zakazky sa poloha overuje voci prevadzke, nie voci povodnej zakazke.
-- 2) Prestavky sa vzdy orezu na cas zmeny [prichod, odchod] (oprava casu nesmie nechat prestavku mimo zmeny).

drop function if exists public.emp_punch_geo(text, uuid, text, double precision, double precision, double precision, text, uuid);

create or replace function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null, p_zakazka_id uuid default null, p_bez_zakazky boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_via text := 'gps'; v_res json; v_poly polygon;
        v_zk public.zakazky%rowtype; v_sh_zk uuid; v_new uuid; v_treba boolean; v_last jsonb;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if p_zakazka_id is not null then
    select * into v_zk from public.zakazky z where z.id = p_zakazka_id and z.owner_id = v.owner_id and z.aktivna;
    if v_zk.id is null then raise exception 'zakazka_neplatna'; end if;
  elsif not coalesce(p_bez_zakazky, false) then
    select s.zakazka_id into v_sh_zk from public.shifts s where s.id = p_shift and s.employee_id = v.id;
    if v_sh_zk is not null then
      select * into v_zk from public.zakazky z where z.id = v_sh_zk and z.owner_id = v.owner_id;
    end if;
  end if;
  v_treba := p_action in ('in', 'out');
  if p_action = 'break_end' then
    select s.breaks -> (jsonb_array_length(s.breaks) - 1) into v_last
      from public.shifts s where s.id = p_shift and s.employee_id = v.id and jsonb_array_length(s.breaks) > 0;
    v_treba := v_last is not null and (v_last->>'e') is null and (v_last->>'s')::timestamptz < now() - interval '90 minutes';
  end if;
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
    v_via := 'qr';
  elsif coalesce(v_set.geo_on, false) and v_treba then
    perform public._over_suradnice(p_lat, p_lon);
    if v_zk.id is not null and v_zk.geo_lat is not null and v_zk.geo_lon is not null then
      v_dist := public.geo_dist_m(v_zk.geo_lat, v_zk.geo_lon, p_lat, p_lon);
      if v_dist > v_zk.geo_radius + least(coalesce(p_acc, 0), 100) then raise exception 'prilis_daleko:%:%', round(v_dist)::int, v_zk.geo_radius; end if;
    elsif coalesce(v_set.geo_mode, 'circle') = 'polygon' then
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
  if p_zakazka_id is not null then
    update public.shifts set zakazka_id = p_zakazka_id where id = p_shift and employee_id = v.id;
  elsif coalesce(p_bez_zakazky, false) then
    update public.shifts set zakazka_id = null where id = p_shift and employee_id = v.id;
  end if;
  v_new := (v_res -> 1 ->> 'id')::uuid;
  if v_new is not null then
    update public.shifts set zakazka_id = (select s.zakazka_id from public.shifts s where s.id = p_shift)
      where id = v_new and employee_id = v.id and zakazka_id is null;
  end if;
  insert into public.punch_log(owner_id, employee_id, shift_id, action, lat, lon, acc, dist_m, via)
    values (v.owner_id, v.id, p_shift, p_action, p_lat, p_lon, p_acc, round(v_dist)::int, v_via);
  return v_res;
end $$;
grant execute on function public.emp_punch_geo(text, uuid, text, double precision, double precision, double precision, text, uuid, boolean) to anon, authenticated;

create or replace function public._shifts_orez_prestavky() returns trigger
language plpgsql set search_path = public as $$
declare v_out jsonb := '[]'::jsonb; b jsonb; v_s timestamptz; v_e timestamptz;
begin
  if new.arrival is null or new.breaks is null or jsonb_typeof(new.breaks) <> 'array' or jsonb_array_length(new.breaks) = 0 then
    return new;
  end if;
  for b in select x from jsonb_array_elements(new.breaks) x loop
    if jsonb_typeof(b) <> 'object' or (b->>'s') is null then
      v_out := v_out || jsonb_build_array(b); continue;
    end if;
    v_s := greatest((b->>'s')::timestamptz, new.arrival);
    v_e := (b->>'e')::timestamptz;
    if new.departure is not null then
      v_e := least(coalesce(v_e, new.departure), new.departure);
      if v_s >= new.departure then continue; end if;
    end if;
    if v_e is not null and v_e <= v_s then continue; end if;
    if v_s = (b->>'s')::timestamptz and v_e is not distinct from (b->>'e')::timestamptz then
      v_out := v_out || jsonb_build_array(b);
    else
      v_out := v_out || jsonb_build_array(b || jsonb_build_object('s', to_jsonb(v_s), 'e', coalesce(to_jsonb(v_e), 'null'::jsonb)));
    end if;
  end loop;
  new.breaks := v_out;
  return new;
end $$;

drop trigger if exists shifts_orez_prestavky on public.shifts;
create trigger shifts_orez_prestavky before insert or update of arrival, departure, breaks on public.shifts
  for each row execute function public._shifts_orez_prestavky();
