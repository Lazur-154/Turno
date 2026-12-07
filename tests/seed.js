// Testovacie data pre botov (LEN turno-test): 3 firmy, 3 majitelia, 18 zamestnancov (6/6/6) = 21 uctov.
// Firma 1: pise majitel | Firma 2: zamestnanci z mobilu + GPS polomer | Firma 3: QR stanica.
// Vystup: tests/accounts.json (v .gitignore).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadEnv, sql } = require('./lib/env');
const { createUser, q } = require('./lib/admin');
const { cleanup } = require('./cleanup');

const PASS = 'Bot-' + crypto.randomBytes(6).toString('hex');   // nove heslo pri kazdom seede
const GEO = { lat: 48.148600, lon: 17.107700, radius: 100 };     // Bratislava, okruh 100 m

const FIRMY = [
  { kod: 'F1', nazov: 'Kaviareň Bot', email: 'bot-majitel1@turno.test', mode: 'owner',
    roly: [['Čašník', 7.5], ['Kuchár', 9], ['Barista', 8]],
    ludia: [['Anna Čašníková', 0], ['Boris Kuchár', 1], ['Cyril Barista', 2], ['Dana Čašníková', 0], ['Eva Kuchárová', 1], ['Fero Barista', 2]] },
  { kod: 'F2', nazov: 'Dielňa Bot', email: 'bot-majitel2@turno.test', mode: 'self', geo: true, opravy: 'upravit',
    roly: [['Stolár', 10], ['Pomocník', 7]],
    ludia: [['Gabo Stolár', 0], ['Hana Stolárová', 0], ['Igor Pomocník', 1], ['Jana Pomocníková', 1], ['Karol Stolár', 0], ['Lea Pomocníková', 1]] },
  { kod: 'F3', nazov: 'Obchod Bot', email: 'bot-majitel3@turno.test', mode: 'stanica',
    roly: [['Predavač', 7], ['Upratovačka', 6.5]],
    ludia: [['Marek Predavač', 0], ['Nina Predavačka', 0], ['Oto Upratovač', 1], ['Pavla Predavačka', 0], ['Rudo Upratovač', 1], ['Soňa Predavačka', 0]] },
];

async function seed() {
  const env = loadEnv();
  await cleanup(env, { quiet: true });
  const out = { vytvorene: new Date().toISOString(), heslo_majitelov: PASS, geo: GEO, firmy: [], ucty: [] };
  const used = new Set();
  const code = () => { let c; do { c = String(100000 + crypto.randomInt(900000)); } while (used.has(c)); used.add(c); return c; };

  for (const f of FIRMY) {
    const ownerId = await createUser(env, f.email, PASS, { meta: { full_name: 'Majiteľ ' + f.nazov } });
    // nastavenia + predplatne (ako admin – bezny pouzivatel ho menit nesmie)
    await sql(env, `insert into public.settings (owner_id, punch_mode, geo_on, geo_lat, geo_lon, geo_radius, emp_opravy)
      values (${q(ownerId)}, ${q(f.mode)}, ${f.geo ? 'true' : 'false'}, ${f.geo ? GEO.lat : 'null'}, ${f.geo ? GEO.lon : 'null'}, ${GEO.radius}, ${q(f.opravy || 'vratit')})`);
    await sql(env, `update public.settings set people_limit = 10, platne_do = current_date + 30, typ_predplatneho = 'mesacne', predplatne_stav = 'aktivne' where owner_id = ${q(ownerId)}`);
    const roly = [];
    for (const [nazov, sadzba] of f.roly) {
      const r = await sql(env, `insert into public.roly (owner_id, nazov, sadzba) values (${q(ownerId)}, ${q(nazov)}, ${sadzba}) returning id`);
      roly.push({ id: r[0].id, nazov, sadzba });
    }
    const st = (await sql(env, `select invite_code, qr_token, station_token from public.settings where owner_id = ${q(ownerId)}`))[0];
    const firma = { kod: f.kod, nazov: f.nazov, owner_id: ownerId, mode: f.mode, geo: !!f.geo, invite_code: st.invite_code,
      qr_token: st.qr_token, station_token: st.station_token, roly, zamestnanci: [] };
    out.ucty.push({ typ: 'majitel', firma: f.kod, email: f.email, heslo: PASS, owner_id: ownerId });

    for (let i = 0; i < f.ludia.length; i++) {
      const [meno, ri] = f.ludia[i];
      const rola = roly[ri];
      const c = code();
      const sadzba = +(rola.sadzba + (i % 2) * 0.5).toFixed(2);     // niektori maju vlastnu (prepisanu) sadzbu
      const e = (await sql(env, `insert into public.employees (owner_id, name, access_code, hourly_rate, rola_id)
        values (${q(ownerId)}, ${q(meno)}, ${q(c)}, ${sadzba}, ${q(rola.id)}) returning id`))[0];
      // odpracovana zmena v aktualnom mesiaci (na overenie hodiny x sadzba): 1. den v mesiaci,
      // trvanie 4–9 h, jedna 30 min prestavka
      const hod = 4 + (i % 6);
      await sql(env, `insert into public.shifts (owner_id, employee_id, date, plan_start, plan_end, arrival, departure, breaks)
        select ${q(ownerId)}, ${q(e.id)}, d::date, '08:00', '16:00', a, least(a + interval '${hod} hours', now() - interval '5 minutes'),
          jsonb_build_array(jsonb_build_object('s', a + interval '2 hours', 'e', a + interval '2 hours 30 minutes'))
        from (select date_trunc('month', now() at time zone 'Europe/Bratislava') as d) x,
             lateral (select (x.d at time zone 'Europe/Bratislava') + interval '6 hours' as a) y`);
      // firma 1 (pise majitel): naplanovana zmena na dnes, majitel ju odpichne
      if (f.mode === 'owner') {
        await sql(env, `insert into public.shifts (owner_id, employee_id, date, plan_start, plan_end) values (${q(ownerId)}, ${q(e.id)}, (now() at time zone 'Europe/Bratislava')::date, '08:00', '16:00')`);
      }
      firma.zamestnanci.push({ id: e.id, meno, kod: c, sadzba, rola: rola.nazov });
      out.ucty.push({ typ: 'zamestnanec', firma: f.kod, meno, kod: c, employee_id: e.id });
    }
    out.firmy.push(firma);
  }
  const file = path.join(__dirname, 'accounts.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  return out;
}

if (require.main === module) {
  seed().then(o => console.log(`Seed hotovy: ${o.firmy.length} firmy, ${o.ucty.length} uctov -> tests/accounts.json`))
    .catch(e => { console.error(e.message); process.exit(1); });
}
module.exports = { seed };
