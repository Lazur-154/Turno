-- =====================================================================
-- Automaticka prestavka: "po X hodinach prace odpocitaj Y minut".
-- Pravidlo (pocita appka): ak je zapnuta a hruby cas zmeny >= X h, odpocita sa
-- max(zapisane prestavky, Y min) – auto prestavka len DOPLNI do Y minut,
-- nikdy neodpocitava dvakrat, ked si clovek prestavku uz zapisal.
-- Trigger settings_chran_platby tieto stlpce neblokuje (kontroluje len platobne polia).
-- =====================================================================
alter table public.settings add column if not exists auto_break_on boolean not null default false;
alter table public.settings add column if not exists auto_break_after_h numeric not null default 6
  check (auto_break_after_h > 0 and auto_break_after_h <= 24);
alter table public.settings add column if not exists auto_break_min integer not null default 30
  check (auto_break_min between 1 and 240);

-- emp_me: navyse vracia nastavenie auto prestavky (zamestnanec si tak vo svojej
-- historii vidi rovnake ciste hodiny ako majitel). Vsetky povodne stlpce ostavaju.
drop function if exists public.emp_me(text);
create function public.emp_me(p_code text)
returns table(id uuid, name text, hourly_rate numeric, rola text, punch_mode text, platne_do date, geo_on boolean, geo_radius integer,
              geo_lat double precision, geo_lon double precision, geo_mode text, geo_polygon jsonb, emp_opravy text, emp_oprava_min integer,
              auto_break_on boolean, auto_break_after_h numeric, auto_break_min integer)
language plpgsql security definer set search_path = public as $$
begin
  perform public.check_login_throttle();
  if p_code is null or p_code !~ '^[0-9]{4,10}$' then perform public.log_login_fail(); return; end if;
  update public.employees e set last_login = now() where e.access_code = p_code and e.removed_at is null;
  if not found then perform public.log_login_fail(); return; end if;
  return query select e.id, e.name, e.hourly_rate, r.nazov, s.punch_mode::text, s.platne_do, coalesce(s.geo_on, false), coalesce(s.geo_radius, 100),
      s.geo_lat, s.geo_lon, coalesce(s.geo_mode, 'circle'), s.geo_polygon, coalesce(s.emp_opravy, 'vratit'), coalesce(s.emp_oprava_min, 10),
      coalesce(s.auto_break_on, false), coalesce(s.auto_break_after_h, 6), coalesce(s.auto_break_min, 30)
    from public.employees e
    left join public.settings s on s.owner_id = e.owner_id
    left join public.roly r on r.id = e.rola_id
    where e.access_code = p_code and e.removed_at is null;
end $$;
grant execute on function public.emp_me(text) to anon, authenticated;
