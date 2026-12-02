-- =====================================================================
-- LEN PRE TESTOVACI PROJEKT turno-test. NIKDY NESPUSTAT NA PRODUKCII.
-- Funkcia test_exec dovoli skriptom v tests/ spustit SQL, ak poznaju tajny kluc
-- (TEST_EXEC_SECRET v tests/.env). V DB je ulozeny len jeho SHA-256.
-- Nastavenie:  v SQL editore turno-test spusti tento subor a potom:
--   insert into test_admin.secret values (encode(digest('<TEST_EXEC_SECRET>','sha256'),'hex'));
-- =====================================================================
create schema if not exists test_admin;
revoke all on schema test_admin from public, anon, authenticated;
create table if not exists test_admin.secret(v text not null);
create or replace function public.test_exec(p_secret text, p_sql text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb;
begin
  if p_secret is null or encode(digest(p_secret,'sha256'),'hex') <> (select s.v from test_admin.secret s limit 1) then
    raise exception 'forbidden';
  end if;
  if p_sql ~* '^\s*(select|with)\s' then
    execute 'select coalesce(jsonb_agg(to_jsonb(q)), ''[]''::jsonb) from (' || p_sql || ') q' into r;
    return r;
  end if;
  execute p_sql;
  return '{"ok":true}'::jsonb;
end $$;
revoke execute on function public.test_exec(text,text) from public, authenticated;
grant execute on function public.test_exec(text,text) to anon;
