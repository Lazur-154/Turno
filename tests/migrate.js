// Aplikuje migracie zo supabase/migrations do TESTOVACIEHO projektu.
// Pouzitie: node tests/migrate.js [nazov_suboru_alebo_cast]   (bez argumentu = vsetky okrem baseline)
const fs = require('fs');
const path = require('path');
const { loadEnv, sql } = require('./lib/env');

(async () => {
  const env = loadEnv();
  const dir = path.join(__dirname, '..', 'supabase', 'migrations');
  const filter = process.argv[2];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
    .filter(f => filter ? f.includes(filter) : !f.includes('baseline'));
  await sql(env, `create table if not exists test_admin.migracie(nazov text primary key, at timestamptz default now())`);
  const done = new Set((await sql(env, `select nazov from test_admin.migracie`)).map(r => r.nazov));
  for (const f of files) {
    if (done.has(f) && !filter) { console.log('preskakujem (uz je):', f); continue; }
    process.stdout.write('aplikujem ' + f + ' ... ');
    await sql(env, fs.readFileSync(path.join(dir, f), 'utf8'));
    await sql(env, `insert into test_admin.migracie(nazov) values ('${f}') on conflict do nothing`);
    console.log('OK');
  }
})().catch(e => { console.error(e.message); process.exit(1); });
