// Nacitanie .env.test (koren repa; zalozne tests/.env) + poistka, ze nikdy nejdeme na produkciu.
const fs = require('fs');
const path = require('path');

const PROD_REF = 'ezdphdwdqyhcgwfoiivj';

function loadEnv() {
  const root = path.join(__dirname, '..', '..', '.env.test');
  const file = fs.existsSync(root) ? root : path.join(__dirname, '..', '.env');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
  const env = {
    url: process.env.TEST_SUPABASE_URL,
    anon: process.env.TEST_SUPABASE_ANON_KEY,
    secret: process.env.TEST_EXEC_SECRET,
    service: process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || '',
  };
  if (!env.url || !env.anon) throw new Error('Chyba .env.test (TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY) – testy nespustim. Doplň .env.test s udajmi TESTOVACIEHO projektu.');
  if (env.url.includes(PROD_REF)) throw new Error('STOP: .env.test ukazuje na PRODUKCIU. Testy bezia len proti turno-test.');
  return env;
}

// Spustenie SQL v testovacom projekte cez public.test_exec (existuje len v turno-test).
async function sql(env, query) {
  const r = await fetch(env.url + '/rest/v1/rpc/test_exec', {
    method: 'POST',
    headers: { apikey: env.anon, Authorization: 'Bearer ' + env.anon, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_secret: env.secret, p_sql: query }),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error('SQL zlyhalo (' + r.status + '): ' + txt.slice(0, 600));
  return JSON.parse(txt);
}

module.exports = { loadEnv, sql, PROD_REF };
