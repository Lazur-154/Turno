-- =====================================================================
-- FAZA 1 – ucty: zmazanie uctu a firmy (GDPR)
-- =====================================================================

-- Zmaze prihlaseneho majitela a VSETKY data jeho firmy.
-- auth.users -> settings, employees (-> shifts, payments), notes maju ON DELETE CASCADE.
-- punch_log nema FK, mazeme rucne. Zaznamy o platbach (tabulka platby, faza 2)
-- sa nemazu – ide o uctovne doklady prevadzkovatela, firma_id v nich ostane bez vazby.
create or replace function public.zmaz_moju_firmu(p_potvrdenie text)
returns void language plpgsql security definer set search_path = public, auth as $$
declare v_uid uuid := auth.uid(); v_email text;
begin
  if v_uid is null then raise exception 'neprihlaseny'; end if;
  select u.email into v_email from auth.users u where u.id = v_uid;
  -- potvrdenie = e-mail uctu (chrani pred omylom kliknutym tlacidlom)
  if p_potvrdenie is null or lower(trim(p_potvrdenie)) <> lower(coalesce(v_email, '')) then
    raise exception 'zle_potvrdenie';
  end if;
  delete from public.punch_log where owner_id = v_uid;
  delete from public.payments where owner_id = v_uid;
  delete from public.shifts where owner_id = v_uid;
  delete from public.notes where owner_id = v_uid;
  delete from public.employees where owner_id = v_uid;
  delete from public.settings where owner_id = v_uid;
  delete from auth.users where id = v_uid;
end $$;
revoke execute on function public.zmaz_moju_firmu(text) from public, anon;
grant execute on function public.zmaz_moju_firmu(text) to authenticated;
