// Sprava testovacich pouzivatelov v turno-test.
// Ak je v tests/.env TEST_SUPABASE_SERVICE_ROLE_KEY, pouzije sa oficialne auth.admin API,
// inak priamy zapis do auth.users cez test_exec (funguje len v testovacom projekte).
const { sql } = require('./env');

const q = v => v === null || v === undefined ? 'null' : "'" + String(v).replace(/'/g, "''") + "'";

async function adminFetch(env, path, opts = {}) {
  const r = await fetch(env.url + '/auth/v1/admin' + path, {
    ...opts,
    headers: { apikey: env.service, Authorization: 'Bearer ' + env.service, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error('auth.admin ' + path + ' ' + r.status + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}

async function createUser(env, email, password, { confirmed = true, meta = {} } = {}) {
  if (env.service) {
    const u = await adminFetch(env, '/users', { method: 'POST', body: JSON.stringify({ email, password, email_confirm: confirmed, user_metadata: meta }) });
    return u.id;
  }
  const rows = await sql(env, `with u as (
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
      values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', lower(${q(email)}),
        extensions.crypt(${q(password)}, extensions.gen_salt('bf')), ${confirmed ? 'now()' : 'null'},
        '{"provider":"email","providers":["email"]}'::jsonb, ${q(JSON.stringify(meta))}::jsonb, now(), now(),
        '', '', '', '', '', '', '', '')
      returning id, email)
    , i as (
      insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      select gen_random_uuid(), u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', ${confirmed}), 'email', now(), now(), now() from u
      returning user_id)
    select user_id as id from i`);
  return rows[0].id;
}

async function deleteUsersByPrefix(env, prefix) {
  // poradie: data bez FK na auth.users, potom pouzivatelia (cascade zmaze zvysok)
  await sql(env, `delete from public.punch_log where owner_id in (select id from auth.users where email like ${q(prefix + '%')})`);
  await sql(env, `delete from auth.users where email like ${q(prefix + '%')}`);
}

// Token na obnovu hesla bez posielania e-mailu (ako auth.admin.generateLink type=recovery).
// Klient ho overi cez supabase.auth.verifyOtp({ token_hash, type: 'recovery' }).
async function recoveryTokenHash(env, email) {
  if (env.service) {
    const r = await adminFetch(env, '/generate_link', { method: 'POST', body: JSON.stringify({ type: 'recovery', email }) });
    return r.hashed_token || (r.properties && r.properties.hashed_token);
  }
  const rows = await sql(env, `with t as (select encode(extensions.gen_random_bytes(28), 'hex') h)
    update auth.users set recovery_token = (select h from t), recovery_sent_at = now()
    where email = lower(${q(email)}) returning recovery_token as h`);
  // GoTrue hlada token aj v auth.one_time_tokens (novsie verzie)
  try {
    await sql(env, `insert into auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to, created_at, updated_at)
      select gen_random_uuid(), id, 'recovery_token', recovery_token, email, now(), now() from auth.users where email = lower(${q(email)})
      on conflict do nothing`);
  } catch (e) { /* stara verzia GoTrue tabulku nema */ }
  return rows[0].h;
}

// Potvrdenie e-mailu po registracii bez posielania e-mailu (ako generateLink type=signup).
async function confirmTokenHash(env, email) {
  if (env.service) {
    const r = await adminFetch(env, '/generate_link', { method: 'POST', body: JSON.stringify({ type: 'signup', email, password: 'x-nepouzite-' + Date.now() }) }).catch(() => null);
    if (r) return r.hashed_token || (r.properties && r.properties.hashed_token);
  }
  const rows = await sql(env, `update auth.users set confirmation_token = encode(extensions.gen_random_bytes(28), 'hex'), confirmation_sent_at = now()
    where email = lower(${q(email)}) returning confirmation_token as h`);
  try {
    await sql(env, `insert into auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to, created_at, updated_at)
      select gen_random_uuid(), id, 'confirmation_token', confirmation_token, email, now(), now() from auth.users where email = lower(${q(email)})
      on conflict do nothing`);
  } catch (e) { /* stara verzia GoTrue */ }
  return rows.length ? rows[0].h : null;
}

module.exports = { createUser, deleteUsersByPrefix, recoveryTokenHash, confirmTokenHash, q };
