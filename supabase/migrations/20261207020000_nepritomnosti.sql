-- =====================================================================
-- Nepritomnosti (dovolenka / lekar / PN) – ziadosti zamestnancov,
-- schvalovanie majitelom, narok na dovolenku.
--
-- Pravidlo zostatku dovolenky (rovnake v SQL aj v appke):
--   zostatok(rok) = employees.dovolenka_narok
--                   - pocet PRACOVNYCH dni (pondelok–piatok) schvalenych
--                     ziadosti typu 'dovolenka', orezanych na dany kalendarny rok.
--   Sviatky sa neodpocitavaju (appka ich nepozna). Lekar a PN sa pocitaju
--   v kalendarnych dnoch a narok neznizuju.
-- =====================================================================

-- ---------------- narok na dovolenku (dni za kalendarny rok) ----------------
alter table public.employees add column if not exists dovolenka_narok numeric not null default 0
  check (dovolenka_narok >= 0 and dovolenka_narok <= 366);

-- ---------------- tabulka ziadosti ----------------
create table if not exists public.nepritomnosti (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  typ         text not null check (typ in ('dovolenka', 'lekar', 'pn')),
  od          date not null,
  do_dna      date not null,
  poznamka    text check (poznamka is null or length(poznamka) <= 500),
  stav        text not null default 'caka' check (stav in ('caka', 'schvalena', 'zamietnuta')),
  created_at  timestamptz not null default now(),
  vybavene_at timestamptz,
  constraint nepritomnosti_rozsah check (od <= do_dna and do_dna - od <= 366)
);
create index if not exists nepritomnosti_owner_idx on public.nepritomnosti (owner_id, od desc);
create index if not exists nepritomnosti_emp_idx on public.nepritomnosti (employee_id, od);

alter table public.nepritomnosti enable row level security;
drop policy if exists nepritomnosti_citanie on public.nepritomnosti;
drop policy if exists nepritomnosti_zapis on public.nepritomnosti;
drop policy if exists nepritomnosti_uprava on public.nepritomnosti;
drop policy if exists nepritomnosti_mazanie on public.nepritomnosti;
create policy nepritomnosti_citanie on public.nepritomnosti for select to authenticated using (owner_id = (select auth.uid()));
create policy nepritomnosti_zapis on public.nepritomnosti for insert to authenticated with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy nepritomnosti_uprava on public.nepritomnosti for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
create policy nepritomnosti_mazanie on public.nepritomnosti for delete to authenticated using (owner_id = (select auth.uid()) and public.firma_aktivna((select auth.uid())));
revoke all on public.nepritomnosti from anon;

-- zamestnanec musi patrit tej istej firme (rovnaka kontrola ako pri shifts/payments)
drop trigger if exists trg_nepritomnosti_vlastny on public.nepritomnosti;
create trigger trg_nepritomnosti_vlastny before insert or update of employee_id, owner_id on public.nepritomnosti
  for each row execute function public.over_vlastneho_zamestnanca();

-- cas vybavenia sa nastavi sam pri zmene stavu
create or replace function public.nepritomnosti_vybavene() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.stav is distinct from old.stav then
    new.vybavene_at := case when new.stav = 'caka' then null else now() end;
  end if;
  return new;
end $$;
revoke execute on function public.nepritomnosti_vybavene() from public, anon, authenticated;
drop trigger if exists trg_nepritomnosti_vybavene on public.nepritomnosti;
create trigger trg_nepritomnosti_vybavene before update of stav on public.nepritomnosti
  for each row execute function public.nepritomnosti_vybavene();

-- ---------------- pocet pracovnych dni (po–pi) v intervale ----------------
create or replace function public._np_pracovne_dni(p_od date, p_do date) returns integer
language sql immutable set search_path = public as $$
  select count(*)::integer from generate_series(0, p_do - p_od) g(i)
  where extract(isodow from p_od + g.i) < 6
$$;

-- ---------------- zamestnanec: nova ziadost ----------------
create or replace function public.emp_nepritomnost_ziadost(p_code text, p_typ text, p_od date, p_do date, p_poznamka text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_dnes date := (now() at time zone 'Europe/Bratislava')::date;
        v_txt text := nullif(left(trim(coalesce(p_poznamka, '')), 500), ''); v_id uuid;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  if not public.firma_aktivna(v.owner_id) then raise exception 'predplatne_vyprsalo'; end if;
  if p_typ is null or p_typ not in ('dovolenka', 'lekar', 'pn') then raise exception 'np_zly_typ'; end if;
  if p_od is null or p_do is null or p_od > p_do then raise exception 'np_zle_datumy'; end if;
  if p_do - p_od > 366 then raise exception 'np_prilis_dlho'; end if;
  -- spatne len do 90 dni (napr. PN), dopredu najviac rok
  if p_od < v_dnes - 90 or p_do > v_dnes + 400 then raise exception 'np_zle_datumy'; end if;
  perform pg_advisory_xact_lock(hashtext('turno_np_' || v.id::text));
  if (select count(*) from public.nepritomnosti n where n.employee_id = v.id and n.stav = 'caka') >= 20 then
    raise exception 'np_vela_ziadosti';
  end if;
  if exists (select 1 from public.nepritomnosti n where n.employee_id = v.id and n.stav <> 'zamietnuta'
             and n.od <= p_do and n.do_dna >= p_od) then
    raise exception 'np_prekryv';
  end if;
  insert into public.nepritomnosti (owner_id, employee_id, typ, od, do_dna, poznamka)
    values (v.owner_id, v.id, p_typ, p_od, p_do, v_txt) returning id into v_id;
  return (select row_to_json(x) from (select n.id, n.typ, n.od, n.do_dna, n.poznamka, n.stav, n.created_at, n.vybavene_at
                                       from public.nepritomnosti n where n.id = v_id) x);
end $$;
revoke execute on function public.emp_nepritomnost_ziadost(text, text, date, date, text) from public;
grant execute on function public.emp_nepritomnost_ziadost(text, text, date, date, text) to anon, authenticated;

-- ---------------- zamestnanec: moje ziadosti + narok a cerpanie v tomto roku ----------------
create or replace function public.emp_nepritomnosti(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.employees; v_rok integer := extract(year from (now() at time zone 'Europe/Bratislava'))::integer;
        v_zac date; v_kon date; v_cerpane integer;
begin
  v := public._emp_by_code(p_code);
  if v.id is null then return json_build_object('error', 'zly_kod'); end if;
  v_zac := make_date(v_rok, 1, 1); v_kon := make_date(v_rok, 12, 31);
  select coalesce(sum(public._np_pracovne_dni(greatest(n.od, v_zac), least(n.do_dna, v_kon))), 0)::integer into v_cerpane
    from public.nepritomnosti n
    where n.employee_id = v.id and n.typ = 'dovolenka' and n.stav = 'schvalena' and n.od <= v_kon and n.do_dna >= v_zac;
  return json_build_object(
    'rok', v_rok,
    'narok', v.dovolenka_narok,
    'cerpane', v_cerpane,
    'list', coalesce((select json_agg(x order by x.od desc) from (
        select n.id, n.typ, n.od, n.do_dna, n.poznamka, n.stav, n.created_at, n.vybavene_at
        from public.nepritomnosti n
        where n.employee_id = v.id and n.do_dna >= (now() at time zone 'Europe/Bratislava')::date - 400
        order by n.od desc limit 100) x), '[]'::json)
  );
end $$;
revoke execute on function public.emp_nepritomnosti(text) from public;
grant execute on function public.emp_nepritomnosti(text) to anon, authenticated;
