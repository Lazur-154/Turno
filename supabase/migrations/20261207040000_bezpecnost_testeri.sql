-- Opravy z bezpecnostneho testu (faza 4, tester 4). Idempotentne.

-- ---------- 1) sub_prehlad / sub_predlz: fail-closed a len pre server (nie anon/authenticated) ----------
-- Ked v admin.config chyba 'kluc', porovnanie dalo NULL a kontrola sa preskocila.
create or replace function public.sub_prehlad(p_kluc text)
returns table(kod text, plati_do date, typ text, limit_ludi integer, email text, dni integer)
language plpgsql security definer set search_path to 'public','admin','auth' as $$
begin
  if p_kluc is null or (select v from admin.config where k = 'kluc') is null
     or p_kluc is distinct from (select v from admin.config where k = 'kluc') then raise exception 'zly kluc'; end if;
  return query
    select s.invite_code::text, s.platne_do, s.typ_predplatneho::text, s.people_limit::int, u.email::text, (s.platne_do - current_date)::int
    from public.settings s left join auth.users u on u.id = s.owner_id order by s.platne_do nulls last;
end $$;

create or replace function public.sub_predlz(p_kluc text, p_kod text, p_typ text, p_pocet integer default 1)
returns table(kod text, plati_do date, typ text)
language plpgsql security definer set search_path to 'public','admin' as $$
declare v_zaklad date; v_mes int;
begin
  if p_kluc is null or (select v from admin.config where k = 'kluc') is null
     or p_kluc is distinct from (select v from admin.config where k = 'kluc') then raise exception 'zly kluc'; end if;
  if p_typ not in ('mesacne','rocne') then raise exception 'zly typ predplatneho'; end if;
  if p_pocet is null or p_pocet < 1 or p_pocet > 24 then raise exception 'zly pocet obdobi'; end if;
  select greatest(coalesce(s.platne_do, current_date), current_date) into v_zaklad from public.settings s where s.invite_code = p_kod;
  if v_zaklad is null then raise exception 'firma s tymto kodom sa nenasla'; end if;
  v_mes := case when p_typ = 'rocne' then 12 * p_pocet else p_pocet end;
  return query
    with zmena as (update public.settings s set platne_do = (v_zaklad + (v_mes || ' months')::interval)::date, typ_predplatneho = p_typ where s.invite_code = p_kod returning s.invite_code, s.platne_do, s.typ_predplatneho)
    select z.invite_code::text, z.platne_do, z.typ_predplatneho::text from zmena z;
end $$;
revoke execute on function public.sub_prehlad(text) from public, anon, authenticated;
revoke execute on function public.sub_predlz(text, text, text, integer) from public, anon, authenticated;
revoke execute on function public.firma_aktivna(uuid) from anon;

-- ---------- 2) pristupove kody a pozyvacie kody generuje len server ----------
-- Majitel si predtym mohol zvolit kod (PATCH/INSERT) a z chyby "duplicitny kluc" zistovat,
-- ci kod existuje v inej firme. Teraz: pri vlozeni cez prihlaseneho majitela server kod vzdy
-- vygeneruje sam, zmena kodu cez API je zakazana. (Admin/servis a SECURITY DEFINER RPC bez zmeny.)
create or replace function public._novy_pristupovy_kod() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  loop
    c := lpad((100000 + floor(random() * 900000))::int::text, 6, '0');
    exit when not exists (select 1 from public.employees e where e.access_code = c);
  end loop;
  return c;
end $$;
revoke execute on function public._novy_pristupovy_kod() from public, anon, authenticated;

create or replace function public.employees_kod_zo_servera() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not public.je_admin() then
    if tg_op = 'INSERT' then
      new.access_code := public._novy_pristupovy_kod();
    elsif new.access_code is distinct from old.access_code then
      raise exception 'chranene_pole';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.employees_kod_zo_servera() from public, anon, authenticated;
drop trigger if exists trg_employees_kod_zo_servera on public.employees;
create trigger trg_employees_kod_zo_servera before insert or update of access_code on public.employees
  for each row execute function public.employees_kod_zo_servera();

create or replace function public.settings_kody_zo_servera() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not public.je_admin()
     and coalesce(current_setting('turno.server_kod', true), '') <> '1' then
    if tg_op = 'INSERT' then
      new.invite_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
      new.qr_token := encode(extensions.gen_random_bytes(9), 'hex');
      new.station_token := encode(extensions.gen_random_bytes(16), 'hex');
    elsif new.invite_code is distinct from old.invite_code then
      raise exception 'chranene_pole';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.settings_kody_zo_servera() from public, anon, authenticated;
drop trigger if exists trg_settings_kody_zo_servera on public.settings;
create trigger trg_settings_kody_zo_servera before insert or update of invite_code on public.settings
  for each row execute function public.settings_kody_zo_servera();

-- Novy pozyvaci kod (tlacidlo v Nastaveniach) – vygeneruje server.
create or replace function public.nove_pozyvacie_cislo() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'neprihlaseny'; end if;
  perform set_config('turno.server_kod', '1', true);
  loop
    c := (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '') from generate_series(1, 6));
    exit when not exists (select 1 from public.settings s where s.invite_code = c);
  end loop;
  update public.settings set invite_code = c where owner_id = auth.uid();
  if not found then raise exception 'firma_neexistuje'; end if;
  return c;
end $$;
revoke execute on function public.nove_pozyvacie_cislo() from public, anon;
grant execute on function public.nove_pozyvacie_cislo() to authenticated;

-- ---------- 4) zmazanim vlastneho riadku settings sa nesmie dat obist zamknutie ----------
-- Mazanie firmy ide len cez zmaz_moju_firmu(). Chybajuci riadok = firma nie je aktivna.
drop policy if exists "owner manages settings" on public.settings;
drop policy if exists "settings_citanie" on public.settings;
drop policy if exists "settings_zapis" on public.settings;
drop policy if exists "settings_uprava" on public.settings;
create policy "settings_citanie" on public.settings for select to authenticated using (owner_id = (select auth.uid()));
create policy "settings_zapis" on public.settings for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "settings_uprava" on public.settings for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create or replace function public.firma_aktivna(p_owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select s.platne_do is null or s.platne_do + 3 >= current_date
                   from public.settings s where s.owner_id = p_owner), false)
$$;
revoke execute on function public.firma_aktivna(uuid) from anon;

-- ---------- 5) limit ludi plati aj pri obnoveni zo zalohy (removed_at -> null) ----------
create or replace function public.enforce_people_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; cnt integer;
begin
  if tg_op = 'UPDATE' then
    -- kontrolujeme len, ked sa clovek stava aktivnym (obnovenie) alebo sa presuva do inej firmy
    if not ((old.removed_at is not null and new.removed_at is null)
            or (new.owner_id is distinct from old.owner_id and new.removed_at is null)) then
      return new;
    end if;
  elsif new.removed_at is not null then
    return new;                                  -- vkladanie archivovaneho cloveka limit nemeni
  end if;
  select people_limit into lim from public.settings where owner_id = new.owner_id;
  if lim is null then lim := 3; end if;
  select count(*) into cnt from public.employees where owner_id = new.owner_id and removed_at is null and id <> new.id;
  if cnt >= lim then raise exception 'people_limit_reached'; end if;
  return new;
end $$;
revoke execute on function public.enforce_people_limit() from public, anon, authenticated;
drop trigger if exists trg_enforce_people_limit on public.employees;
create trigger trg_enforce_people_limit before insert or update of removed_at, owner_id on public.employees
  for each row execute function public.enforce_people_limit();

-- ---------- 3) + 6) GPS: neplatne suradnice (NaN, mimo rozsahu) a navrat z dlhej prestavky ----------
create or replace function public._over_suradnice(p_lat double precision, p_lon double precision) returns void
language plpgsql immutable as $$
begin
  if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
  if p_lat = 'NaN'::float8 or p_lon = 'NaN'::float8
     or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'poloha_chyba'; end if;
end $$;

create or replace function public.emp_start_geo(p_code text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null, p_zakazka_id uuid default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_poly polygon; v_res json; v_zk public.zakazky%rowtype; v_new uuid;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  select * into v_set from public.settings s where s.owner_id = v.owner_id;
  if p_zakazka_id is not null then
    select * into v_zk from public.zakazky z where z.id = p_zakazka_id and z.owner_id = v.owner_id and z.aktivna;
    if v_zk.id is null then raise exception 'zakazka_neplatna'; end if;
  end if;
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
  elsif coalesce(v_set.geo_on, false) then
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
  select json_agg(to_json(x)) into v_res from public.emp_start(p_code) x;
  if v_zk.id is not null then
    v_new := (v_res -> 0 ->> 'id')::uuid;
    if v_new is not null then update public.shifts set zakazka_id = v_zk.id where id = v_new and employee_id = v.id; end if;
  end if;
  insert into public.punch_log(owner_id, employee_id, action, lat, lon, acc, dist_m, via)
    values (v.owner_id, v.id, 'start', p_lat, p_lon, p_acc, round(v_dist)::int, case when coalesce(p_qr,'') <> '' then 'qr' else 'gps' end);
  return v_res;
end $$;
grant execute on function public.emp_start_geo(text, double precision, double precision, double precision, text, uuid) to anon, authenticated;

-- Navrat z prestavky dlhsej ako 90 min zalozi novu zmenu (emp_punch) -> vtedy sa poloha overuje
-- rovnako ako pri prichode.
create or replace function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null, p_zakazka_id uuid default null)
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
  else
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
grant execute on function public.emp_punch_geo(text, uuid, text, double precision, double precision, double precision, text, uuid) to anon, authenticated;
