-- =====================================================================
-- FAZA 3 – opravy zmien zamestnancom (s logom) a roly so sadzbou
-- (nahrada pola "pozicia" – existujuce pozicie sa prenesu do rol)
-- =====================================================================

-- ---------------- co smu zamestnanci sami opravovat ----------------
alter table public.settings add column if not exists emp_opravy text not null default 'vratit'
  check (emp_opravy in ('nic', 'vratit', 'upravit'));
alter table public.settings add column if not exists emp_oprava_min integer not null default 10
  check (emp_oprava_min between 1 and 240);

-- ---------------- log oprav (kto, kedy, povodna -> nova hodnota) ----------------
create table if not exists public.opravy_log (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete cascade,
  shift_id    uuid,
  kto         text not null default 'zamestnanec',
  akcia       text not null,            -- vratenie_odchodu | uprava_casu
  povodne     jsonb,
  nove        jsonb,
  cas         timestamptz not null default now()
);
create index if not exists opravy_log_owner_idx on public.opravy_log (owner_id, cas desc);
alter table public.opravy_log enable row level security;
drop policy if exists opravy_log_citanie on public.opravy_log;
create policy opravy_log_citanie on public.opravy_log for select to authenticated using (owner_id = (select auth.uid()));
revoke insert, update, delete on public.opravy_log from anon, authenticated;

-- ---------------- vratenie omylom ukoncenej zmeny ----------------
create or replace function public.emp_undo_departure(p_code text, p_shift uuid)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_sh public.shifts%rowtype; v_max_arrival timestamptz;
begin
  v := public._emp_by_code(p_code);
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

-- ---------------- uprava casov vlastnej dnesnej zmeny ----------------
create or replace function public.emp_uprav_cas(p_code text, p_shift uuid, p_arrival timestamptz, p_departure timestamptz)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb)
language plpgsql security definer set search_path = public as $$
declare v public.employees; v_set public.settings%rowtype; v_sh public.shifts%rowtype;
begin
  v := public._emp_by_code(p_code);
  select * into v_set from public.settings st where st.owner_id = v.owner_id;
  if coalesce(v_set.punch_mode, 'owner') <> 'self' then raise exception 'not allowed'; end if;
  if coalesce(v_set.emp_opravy, 'vratit') <> 'upravit' then raise exception 'oprava_zakazana'; end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_emp_' || v.id::text));
  select * into v_sh from public.shifts s where s.id = p_shift for update;
  if v_sh.id is null or v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  -- len dnesna (alebo vcerajsia nocna, ktora sa skoncila dnes) zmena
  if v_sh.date < current_date - 1 or (v_sh.date = current_date - 1 and coalesce(v_sh.departure, now())::date < current_date) then
    raise exception 'oprava_neskoro';
  end if;
  if p_arrival is null or p_arrival > now() + interval '1 minute' then raise exception 'zly_cas'; end if;
  if p_departure is not null and (p_departure <= p_arrival or p_departure > now() + interval '1 minute') then raise exception 'zly_cas'; end if;
  if coalesce(p_departure, now()) - p_arrival > interval '16 hours' then raise exception 'zly_cas'; end if;
  if p_arrival::date < v_sh.date - 1 or p_arrival::date > v_sh.date + 1 then raise exception 'zly_cas'; end if;
  if v_sh.departure is null and p_departure is not null then raise exception 'zly_cas'; end if; -- odchod sa robi tlacidlom
  update public.shifts set arrival = p_arrival, departure = p_departure where shifts.id = p_shift;
  insert into public.opravy_log (owner_id, employee_id, shift_id, akcia, povodne, nove)
    values (v.owner_id, v.id, p_shift, 'uprava_casu',
            jsonb_build_object('arrival', v_sh.arrival, 'departure', v_sh.departure),
            jsonb_build_object('arrival', p_arrival, 'departure', p_departure));
  return query select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks from public.shifts s where s.id = p_shift;
end $$;
grant execute on function public.emp_uprav_cas(text, uuid, timestamptz, timestamptz) to anon, authenticated;

-- ---------------- roly ----------------
create table if not exists public.roly (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nazov      text not null check (length(trim(nazov)) between 1 and 60),
  sadzba     numeric(10,2) not null default 0 check (sadzba >= 0),
  created_at timestamptz not null default now()
);
create unique index if not exists roly_owner_nazov_uniq on public.roly (owner_id, lower(trim(nazov)));
alter table public.roly enable row level security;
drop policy if exists roly_citanie on public.roly;
drop policy if exists roly_zapis on public.roly;
drop policy if exists roly_uprava on public.roly;
drop policy if exists roly_mazanie on public.roly;
create policy roly_citanie on public.roly for select to authenticated using (owner_id = (select auth.uid()));
create policy roly_zapis on public.roly for insert to authenticated with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy roly_uprava on public.roly for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy roly_mazanie on public.roly for delete to authenticated using (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));

alter table public.employees add column if not exists rola_id uuid references public.roly(id) on delete set null;
create index if not exists employees_rola_idx on public.employees (rola_id);

-- rola musi patrit tej istej firme ako zamestnanec
create or replace function public.over_rolu_firmy() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.rola_id is not null and not exists (select 1 from public.roly r where r.id = new.rola_id and r.owner_id = new.owner_id) then
    raise exception 'cudzia_rola';
  end if;
  return new;
end $$;
revoke execute on function public.over_rolu_firmy() from public, anon, authenticated;
drop trigger if exists trg_employees_rola on public.employees;
create trigger trg_employees_rola before insert or update of rola_id, owner_id on public.employees
  for each row execute function public.over_rolu_firmy();

-- ---------------- prenos "pozicia" -> rola ----------------
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'employees' and column_name = 'position') then
    insert into public.roly (owner_id, nazov, sadzba)
      select e.owner_id, min(trim(e.position)), coalesce(max(e.hourly_rate), 0)
      from public.employees e
      where nullif(trim(e.position), '') is not null
      group by e.owner_id, lower(trim(e.position))
    on conflict do nothing;
    update public.employees e set rola_id = r.id
      from public.roly r
      where r.owner_id = e.owner_id and lower(trim(r.nazov)) = lower(trim(e.position)) and e.rola_id is null;
  end if;
end $$;

-- emp_me: namiesto "position" vracia nazov roly + co smie zamestnanec opravovat
drop function if exists public.emp_me(text);
create function public.emp_me(p_code text)
returns table(id uuid, name text, hourly_rate numeric, rola text, punch_mode text, platne_do date, geo_on boolean, geo_radius integer,
              geo_lat double precision, geo_lon double precision, geo_mode text, geo_polygon jsonb, emp_opravy text, emp_oprava_min integer)
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_login_throttle();
  if p_code is null or p_code !~ '^[0-9]{4,10}$' then perform public.log_login_fail(); return; end if;
  update public.employees e set last_login = now() where e.access_code = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); return; end if;
  return query select e.id, e.name, e.hourly_rate, r.nazov, s.punch_mode::text, s.platne_do, coalesce(s.geo_on, false), coalesce(s.geo_radius, 100),
      s.geo_lat, s.geo_lon, coalesce(s.geo_mode, 'circle'), s.geo_polygon, coalesce(s.emp_opravy, 'vratit'), coalesce(s.emp_oprava_min, 10)
    from public.employees e
    left join public.settings s on s.owner_id = e.owner_id
    left join public.roly r on r.id = e.rola_id
    where e.access_code = p_code and e.removed_at is null;
end $$;
grant execute on function public.emp_me(text) to anon, authenticated;

alter table public.employees drop column if exists position;
