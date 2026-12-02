// Rychla kontrola: vytvor pouzivatela, prihlas sa, over B1 a zmazanie firmy.
const { loadEnv, sql } = require('./lib/env');
const { createUser, deleteUsersByPrefix, recoveryTokenHash } = require('./lib/admin');

async function signIn(env, email, password) {
  const r = await fetch(env.url + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }) });
  const j = await r.json(); if (!r.ok) throw new Error('login ' + JSON.stringify(j)); return j.access_token;
}
async function rest(env, tok, path, method = 'GET', body) {
  const r = await fetch(env.url + '/rest/v1/' + path, { method, headers: { apikey: env.anon, Authorization: 'Bearer ' + tok,
    'Content-Type': 'application/json', Prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.text() };
}
(async () => {
  const env = loadEnv();
  await deleteUsersByPrefix(env, 'zz-check');
  const id = await createUser(env, 'zz-check@turno.test', 'Heslo12345');
  const tok = await signIn(env, 'zz-check@turno.test', 'Heslo12345');
  console.log('insert settings', (await rest(env, tok, 'settings', 'POST', { owner_id: id, platne_do: '2099-01-01', people_limit: 999 })).body);
  console.log('patch platne_do', await rest(env, tok, 'settings?owner_id=eq.' + id, 'PATCH', { platne_do: '2099-01-01' }));
  console.log('patch geo', (await rest(env, tok, 'settings?owner_id=eq.' + id, 'PATCH', { geo_radius: 200 })).status);
  console.log('rpc log_login_fail', (await rest(env, tok, 'rpc/log_login_fail', 'POST', {})).status);
  console.log('rpc emp_punch', (await rest(env, env.anon, 'rpc/emp_punch', 'POST', { p_code: '1', p_shift: id, p_action: 'in' })).status);
  const h = await recoveryTokenHash(env, 'zz-check@turno.test');
  const v = await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'recovery', token_hash: h }) });
  console.log('verify recovery', v.status, (await v.text()).slice(0, 80));
  console.log('zmaz zle', (await rest(env, tok, 'rpc/zmaz_moju_firmu', 'POST', { p_potvrdenie: 'x' })).body.slice(0, 80));
  console.log('zmaz', (await rest(env, tok, 'rpc/zmaz_moju_firmu', 'POST', { p_potvrdenie: 'ZZ-check@turno.test' })).status);
  console.log('user left', await sql(env, `select count(*) n from auth.users where email like 'zz-check%'`));
})().catch(e => { console.error(e); process.exit(1); });
