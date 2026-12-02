// Zmaze vsetky testovacie data botov z turno-test (ucty bot-*, zz-*, ich firmy, zmeny, logy, platby).
const { loadEnv, sql } = require('./lib/env');

async function cleanup(env = loadEnv(), { quiet = false } = {}) {
  const users = `(select id from auth.users where email like 'bot-%@turno.test' or email like 'zz-%@turno.test' or email like 'reg-%@turno.test')`;
  await sql(env, `delete from public.punch_log where owner_id in ${users}`);
  await sql(env, `delete from public.platby where firma_id in ${users} or whop_event_id like 'msg_bot_%'`);
  await sql(env, `delete from auth.users where id in ${users}`);   // cascade: settings, employees, shifts, notes, roly, opravy_log
  await sql(env, `delete from public.emp_login_fails where id is not null`);
  await sql(env, `update public.plany set whop_plan_id = null where whop_plan_id like 'plan_BOT%' or whop_plan_id like 'plan_SMOKE%' or whop_plan_id like 'plan_TEST%'`);
  if (!quiet) console.log('Testovacie data zmazane.');
}

if (require.main === module) cleanup().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { cleanup };
