-- =====================================================================
-- ZAKAZKY (prace mimo dielne): majitel si vedie zoznam zakaziek
-- (nazov, adresa, volitelne GPS bod + okruh). Kazda zmena (shifts) moze
-- patrit jednej zakazke. Zamestnanec si zakazku vyberie pri prichode /
-- odchode a cez den ju moze prepnut (= zmeni zakazka_id otvorenej zmeny).
-- Ak ma zakazka GPS bod a firma ma zapnute overovanie polohy, prichod
-- a odchod sa overuju voci bodu zakazky namiesto polohy prevadzky.
-- =====================================================================

-- ---------------- tabulka ----------------
create table if not exists public.zakazky (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nazov       text not null check (length(trim(nazov)) between 1 and 80),
  adresa      text check (adresa is null or length(adresa) <= 200),
  geo_lat     double precision check (geo_lat is null or geo_lat between -90 and 90),
  geo_lon     double precision check (geo_lon is null or geo_lon between -180 and 180),
  geo_radius  integer not null default 100 check (geo_radius between 20 and 5000),
  aktivna     boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint zakazky_geo_oba check ((geo_lat is null) = (geo_lon is null))
);
create index if not exists zakazky_owner_idx on public.zakazky (owner_id, aktivna);
alter table public.zakazky enable row level security;
drop policy if exists zakazky_citanie on public.zakazky;
drop policy if exists zakazky_zapis on public.zakazky;
drop policy if exists zakazky_uprava on public.zakazky;
drop policy if exists zakazky_mazanie on public.zakazky;
create policy zakazky_citanie on public.zakazky for select to authenticated using (owner_id = (select auth.uid()));
create policy zakazky_zapis on public.zakazky for insert to authenticated with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy zakazky_uprava on public.zakazky for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy zakazky_mazanie on public.zakazky for delete to authenticated using (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
revoke all on public.zakazky from anon;

-- ---------------- zmena -> zakazka ----------------
alter table public.shifts add column if not exists zakazka_id uuid references public.zakazky(id) on delete set null;
create index if not exists shifts_zakazka_idx on public.shifts (zakazka_id);

-- zakazka musi patrit tej istej firme ako zmena
create or replace function public.over_zakazku_firmy() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.zakazka_id is not null and not exists (select 1 from public.zakazky z where z.id = new.zakazka_id and z.owner_id = new.owner_id) then
    raise exception 'zakazka_neplatna';
  end if;
  return new;
end $$;
revoke execute on function public.over_zakazku_firmy() from public, anon, authenticated;
drop trigger if exists trg_shifts_zakazka on public.shifts;
create trigger trg_shifts_zakazka before insert or update of zakazka_id, owner_id on public.shifts
  for each row execute function public.over_zakazku_firmy();

-- ---------------- zamestnanec: zoznam aktivnych zakaziek ----------------
-- Vracia len to, co zamestnanec potrebuje na vyber (bez suradnic), plus
-- zakazka_id jeho vlastnych zmien (emp_shifts ho nevracia).
create or replace function public.emp_zakazky(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_zak json; v_zm json;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  select coalesce(json_agg(json_build_object('id', z.id, 'nazov', z.nazov, 'adresa', z.adresa,
           'gps', (z.geo_lat is not null and z.geo_lon is not null)) order by lower(z.nazov)), '[]'::json)
    into v_zak
    from public.zakazky z where z.owner_id = v.owner_id and z.aktivna;
  select coalesce(json_agg(json_build_object('id', s.id, 'zakazka_id', s.zakazka_id)), '[]'::json)
    into v_zm
    from public.shifts s
    where s.employee_id = v.id and s.zakazka_id is not null and s.date >= (current_date - interval '400 days');
  return json_build_object('zakazky', v_zak, 'zmeny', v_zm);
end $$;
grant execute on function public.emp_zakazky(text) to anon, authenticated;

-- ---------------- zamestnanec: prepnutie zakazky otvorenej zmeny ----------------
-- p_zakazka_id = null -> "bez zakazky". Jedna zmena = jedna zakazka
-- (prepnutie cez den prepise zakazku celej otvorenej zmeny, zmenu nedeli).
create or replace function public.emp_nastav_zakazku(p_code text, p_zakazka_id uuid)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_sh public.shifts%rowtype;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  if p_zakazka_id is not null and not exists (
       select 1 from public.zakazky z where z.id = p_zakazka_id and z.owner_id = v.owner_id and z.aktivna) then
    raise exception 'zakazka_neplatna';
  end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s
    where s.employee_id = v.id and s.arrival is not null and s.departure is null
    order by s.arrival desc limit 1;
  if v_sh.id is null then raise exception 'ziadna_otvorena_zmena'; end if;
  update public.shifts set zakazka_id = p_zakazka_id where id = v_sh.id;
  return json_build_object('id', v_sh.id, 'zakazka_id', p_zakazka_id);
end $$;
grant execute on function public.emp_nastav_zakazku(text, uuid) to anon, authenticated;

-- ---------------- prichod bez planu: + volitelna zakazka ----------------
-- (novy parameter meni podpis -> stara funkcia sa zmaze a vytvori znova)
drop function if exists public.emp_start_geo(text, double precision, double precision, double precision, text);
create function public.emp_start_geo(p_code text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null, p_zakazka_id uuid default null)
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
    if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
    if v_zk.id is not null and v_zk.geo_lat is not null and v_zk.geo_lon is not null then
      -- praca mimo dielne: overuje sa bod zakazky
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

-- ---------------- pichanie s polohou: + volitelna zakazka ----------------
-- p_zakazka_id = null -> zakazka zmeny sa nemeni (na "bez zakazky" sluzi emp_nastav_zakazku).
-- Poloha sa overuje voci zakazke p_zakazka_id, inak voci zakazke zmeny, inak voci firme.
drop function if exists public.emp_punch_geo(text, uuid, text, double precision, double precision, double precision, text);
create function public.emp_punch_geo(p_code text, p_shift uuid, p_action text, p_lat double precision default null, p_lon double precision default null, p_acc double precision default null, p_qr text default null, p_zakazka_id uuid default null)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_dist double precision := null; v_via text := 'gps'; v_res json; v_poly polygon;
        v_zk public.zakazky%rowtype; v_sh_zk uuid; v_new uuid;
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
  if p_qr is not null and p_qr <> '' then
    if v_set.qr_token is null or p_qr <> v_set.qr_token then raise exception 'zly_qr'; end if;
    v_via := 'qr';
  elsif coalesce(v_set.geo_on, false) and p_action in ('in', 'out') then
    if p_lat is null or p_lon is null then raise exception 'poloha_chyba'; end if;
    if v_zk.id is not null and v_zk.geo_lat is not null and v_zk.geo_lon is not null then
      -- praca mimo dielne: overuje sa bod zakazky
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
  -- prestavka dlhsia ako 90 min zalozi novu zmenu -> zdedi zakazku povodnej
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
