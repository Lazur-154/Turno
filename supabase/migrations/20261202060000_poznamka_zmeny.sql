-- =====================================================================
-- Poznamka zamestnanca k zmene (napr. "odisiel som skor, dohodnute so sefom").
-- Zamestnanec pise len k svojej zmene z poslednych 7 dni, majitel ju vidi pri zmene.
-- =====================================================================
alter table public.shifts add column if not exists poznamka text check (poznamka is null or length(poznamka) <= 500);

create or replace function public.emp_poznamka(p_code text, p_shift uuid, p_text text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_sh public.shifts%rowtype; v_txt text := nullif(left(trim(coalesce(p_text, '')), 500), '');
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  select * into v_sh from public.shifts s where s.id = p_shift;
  if v_sh.id is null or v_sh.employee_id <> v.id then raise exception 'not your shift'; end if;
  if v_sh.date < (now() at time zone 'Europe/Bratislava')::date - 7 then raise exception 'oprava_neskoro'; end if;
  update public.shifts set poznamka = v_txt where id = p_shift;
  return json_build_object('id', p_shift, 'poznamka', v_txt);
end $$;
grant execute on function public.emp_poznamka(text, uuid, text) to anon, authenticated;

-- emp_shifts vracia aj poznamku
drop function if exists public.emp_shifts(text);
create function public.emp_shifts(p_code text)
returns table(id uuid, employee_id uuid, date date, plan_start time, plan_end time, arrival timestamptz, departure timestamptz, breaks jsonb, poznamka text)
language plpgsql security definer set search_path = public as $$
declare v public.employees;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return; end if;
  return query
    select s.id, s.employee_id, s.date, s.plan_start, s.plan_end, s.arrival, s.departure, s.breaks, s.poznamka
    from public.shifts s where s.employee_id = v.id and s.date >= (current_date - interval '400 days')
    order by s.date desc;
end $$;
grant execute on function public.emp_shifts(text) to anon, authenticated;
