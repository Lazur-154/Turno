// Bezpecnostne testy cez priame volania Supabase API (bez prehliadaca).
// "Token zamestnanca" = jeho pristupovy kod + verejny anon kluc (zamestnanci nemaju Supabase ucet).
const { sql } = require('../lib/env');
const { q } = require('../lib/admin');
const { must } = require('./bot');

function api(env, token) {
  const h = { apikey: env.anon, Authorization: 'Bearer ' + (token || env.anon), 'Content-Type': 'application/json', Prefer: 'return=representation' };
  return {
    async get(path) { const r = await fetch(env.url + '/rest/v1/' + path, { headers: h }); return { s: r.status, b: await r.json().catch(() => null) }; },
    async patch(path, body) { const r = await fetch(env.url + '/rest/v1/' + path, { method: 'PATCH', headers: h, body: JSON.stringify(body) }); return { s: r.status, b: await r.json().catch(() => null) }; },
    async del(path) { const r = await fetch(env.url + '/rest/v1/' + path, { method: 'DELETE', headers: h }); return { s: r.status, b: await r.json().catch(() => null) }; },
    async post(path, body) { const r = await fetch(env.url + '/rest/v1/' + path, { method: 'POST', headers: h, body: JSON.stringify(body) }); return { s: r.status, b: await r.json().catch(() => null) }; },
    async rpc(fn, body) { return this.post('rpc/' + fn, body || {}); },
  };
}
async function ownerToken(env, email, pass) {
  const r = await fetch(env.url + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pass }) });
  const j = await r.json(); if (!j.access_token) throw new Error('login ' + JSON.stringify(j).slice(0, 100)); return j.access_token;
}
const empty = r => (r.s === 401 || r.s === 403 || r.s === 404) || (Array.isArray(r.b) && r.b.length === 0);
// odmietnute = HTTP chyba, alebo funkcia vratila {"error": ...} / prazdny vysledok (zly kod / zla stanica)
const denied = r => r.s >= 400 || (r.b && !Array.isArray(r.b) && r.b.error) || (Array.isArray(r.b) && r.b.length === 0);

async function security(bot, env, all) {
  const [F1, F2, F3] = all.firmy;
  const e1 = F1.zamestnanci[0], e2 = F2.zamestnanci[0], e3 = F3.zamestnanci[0];
  const anon = api(env);
  const step = (name, fn, sev = 'KRITICKÁ', repro = '') => bot.step(name, 'API (bezpečnosť)', sev, fn, repro);

  const TABLES = ['employees', 'shifts', 'settings', 'notes', 'payments', 'platby', 'roly', 'opravy_log', 'punch_log', 'emp_login_fails'];
  await step('neprihlásený (anon key) nečíta žiadne tabuľky', async () => {
    const leaks = [];
    for (const t of TABLES) { const r = await anon.get(t + '?select=*&limit=5'); if (!empty(r)) leaks.push(t + ':' + (r.b && r.b.length)); }
    must(!leaks.length, 'únik: ' + leaks.join(', '));
    const pl = await anon.get('plany?select=kluc,cena');
    return `${TABLES.length} tabuliek prázdnych, cenník (plany) verejný: ${Array.isArray(pl.b) ? pl.b.length : pl.s} riadkov (zámer)`;
  }, 'KRITICKÁ', 'curl $URL/rest/v1/employees -H "apikey: <anon>"');

  await step('zamestnanec A číta len svoje zmeny (emp_shifts)', async () => {
    const r = await anon.rpc('emp_shifts', { p_code: e1.kod });
    must(Array.isArray(r.b) && r.b.length > 0, 'nevrátilo nič');
    must(r.b.every(s => s.employee_id === e1.id), 'vrátilo cudzie zmeny');
  });

  const shF2 = (await sql(env, `select id from shifts where owner_id = ${q(F2.owner_id)} limit 1`))[0];
  const shF3 = (await sql(env, `select id from shifts where owner_id = ${q(F3.owner_id)} limit 1`))[0];
  const snap = async id => JSON.stringify(await sql(env, `select arrival, departure, breaks from shifts where id = ${q(id)}`));
  await step('zamestnanec firmy A mení zmenu firmy B/C cez RPC → zamietnuté', async () => {
    const before2 = await snap(shF2.id), before3 = await snap(shF3.id);
    const tries = [
      await anon.rpc('emp_punch_geo', { p_code: e1.kod, p_shift: shF2.id, p_action: 'out' }),
      await anon.rpc('emp_punch_geo', { p_code: e1.kod, p_shift: shF3.id, p_action: 'in', p_qr: F3.qr_token }),
      await anon.rpc('emp_undo_departure', { p_code: e1.kod, p_shift: shF2.id }),
      await anon.rpc('emp_uprav_cas', { p_code: e2.kod, p_shift: shF3.id, p_arrival: new Date().toISOString(), p_departure: null }),
    ];
    must(tries.every(denied), 'niektoré volanie prešlo: ' + tries.map(t => t.s).join(','));
    must(before2 === await snap(shF2.id) && before3 === await snap(shF3.id), 'dáta sa zmenili!');
  });
  await step('zamestnanec cez REST nemení ani nemaže dáta (aj svoje)', async () => {
    const before = JSON.stringify(await sql(env, `select hourly_rate, rola_id, owner_id from employees where id = ${q(e1.id)}`));
    const r1 = await anon.patch('employees?id=eq.' + e1.id, { hourly_rate: 99 });
    const r2 = await anon.del('shifts?owner_id=eq.' + F2.owner_id);
    const r3 = await anon.patch('settings?owner_id=eq.' + F1.owner_id, { platne_do: '2099-01-01' });
    const r4 = await anon.post('employees', { owner_id: F1.owner_id, name: 'Hacker', access_code: '000111' });
    must(empty(r1) && empty(r2) && empty(r3) && denied(r4), `status ${r1.s}/${r2.s}/${r3.s}/${r4.s}`);
    must(before === JSON.stringify(await sql(env, `select hourly_rate, rola_id, owner_id from employees where id = ${q(e1.id)}`)), 'sadzba/rola sa zmenila');
    const cnt = await sql(env, `select count(*)::int n from shifts where owner_id = ${q(F2.owner_id)}`);
    must(cnt[0].n > 0, 'zmeny firmy F2 boli zmazané!');
  });
  await step('zamestnanec sa nevie povýšiť na majiteľa ani admina', async () => {
    const r = [await anon.rpc('admin_prehlad'), await anon.rpc('admin_predlz', { p_kod: F1.invite_code, p_typ: 'rocne', p_pocet: 5 }),
      await anon.rpc('admin_limit', { p_kod: F1.invite_code, p_limit: 999 }), await anon.rpc('admin_nastav', { p_kod: F1.invite_code, p_datum: '2099-01-01', p_typ: 'rocne' }),
      await anon.post('settings', { owner_id: e1.id, punch_mode: 'self' }), await anon.rpc('emp_punch', { p_code: e2.kod, p_shift: shF2.id, p_action: 'out' }),
      await anon.rpc('log_login_fail'), await anon.rpc('whop_spracuj', { p_event_id: 'x', p_type: 'payment.succeeded', p_data: {}, p_raw: {} })];
    must(r.every(denied), 'prešlo: ' + r.map(x => x.s).join(','));
    const s = await sql(env, `select people_limit, platne_do from settings where owner_id = ${q(F1.owner_id)}`);
    must(s[0].people_limit === 10, 'limit firmy sa zmenil');
  });

  // --- majitel A proti firme B
  const tok1 = await ownerToken(env, all.ucty[0].email, all.heslo_majitelov);
  const o1 = api(env, tok1);
  await step('majiteľ firmy A nečíta dáta firiem B a C', async () => {
    const reads = [];
    for (const t of ['employees', 'shifts', 'notes', 'payments', 'roly', 'opravy_log', 'platby'])
      for (const f of [F2, F3]) reads.push(await o1.get(`${t}?select=*&${t === 'platby' ? 'firma_id' : 'owner_id'}=eq.${f.owner_id}`));
    reads.push(await o1.get('settings?select=*&owner_id=eq.' + F2.owner_id));
    reads.push(await o1.get('employees?select=*&id=eq.' + e2.id));
    must(reads.every(empty), 'únik dát: ' + reads.filter(r => !empty(r)).length);
    const own = await o1.get('employees?select=owner_id');
    must(own.b.length > 0 && own.b.every(x => x.owner_id === F1.owner_id), 'vlastné dáta nesedia');
  });
  await step('majiteľ firmy A nemení/nemaže dáta firmy B', async () => {
    const before = await snap(shF2.id);
    const r = [await o1.patch('shifts?id=eq.' + shF2.id, { departure: new Date().toISOString() }),
      await o1.del('employees?owner_id=eq.' + F2.owner_id), await o1.patch('settings?owner_id=eq.' + F2.owner_id, { punch_mode: 'owner' })];
    must(r.every(empty), 'status ' + r.map(x => x.s).join(','));
    must(before === await snap(shF2.id), 'zmena firmy B sa zmenila!');
    const n = await sql(env, `select count(*)::int n from employees where owner_id = ${q(F2.owner_id)}`);
    must(n[0].n >= 6, 'zamestnanci firmy B zmazaní!');
  });
  await step('majiteľ A nevloží zmenu so zamestnancom firmy B', async () => {
    const r1 = await o1.post('shifts', { owner_id: F1.owner_id, employee_id: e2.id, date: '2026-12-31' });
    const r2 = await o1.post('shifts', { owner_id: F2.owner_id, employee_id: e2.id, date: '2026-12-31' });
    const r3 = await o1.post('payments', { owner_id: F1.owner_id, employee_id: e2.id, amount: 1, dates: [] });
    must(denied(r1) && denied(r2) && denied(r3), `status ${r1.s}/${r2.s}/${r3.s}`);
    const v = await anon.rpc('emp_shifts', { p_code: e2.kod });
    must(!v.b.some(s => s.date === '2026-12-31'), 'zamestnanec B vidí podvrhnutú zmenu');
  });
  await step('majiteľ si sám nepredĺži predplatné ani limit', async () => {
    const r = await o1.patch('settings?owner_id=eq.' + F1.owner_id, { platne_do: '2099-12-31', people_limit: 9999 });
    must(denied(r), 'status ' + r.s);
    const s = await sql(env, `select people_limit, platne_do::text d from settings where owner_id = ${q(F1.owner_id)}`);
    must(s[0].people_limit === 10 && s[0].d !== '2099-12-31', 'predplatné sa zmenilo!');
    const a = await o1.rpc('admin_prehlad');
    must(denied(a), 'majiteľ (nie admin) vidí prehľad všetkých firiem');
  }, 'KRITICKÁ', 'PATCH /rest/v1/settings?owner_id=eq.<moje id> {"platne_do":"2099-12-31"} s tokenom majiteľa');

  // --- webhook
  await step('falošný webhook bez podpisu → 401, nič sa nezmení', async () => {
    const before = JSON.stringify(await sql(env, `select platne_do, people_limit, (select count(*) from platby) n from settings where owner_id = ${q(F1.owner_id)}`));
    const body = JSON.stringify({ id: 'msg_bot_fake', type: 'payment.succeeded', data: { id: 'pay_bot_fake', metadata: { firma_id: F1.owner_id, plan_kluc: 't999_r' } } });
    const r1 = await fetch(env.url + '/functions/v1/whop-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const r2 = await fetch(env.url + '/functions/v1/whop-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json',
      'webhook-id': 'msg_bot_fake2', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,dGVzdA==' }, body });
    must(r1.status === 401 && r2.status === 401, `status ${r1.status}/${r2.status}`);
    must(before === JSON.stringify(await sql(env, `select platne_do, people_limit, (select count(*) from platby) n from settings where owner_id = ${q(F1.owner_id)}`)), 'webhook niečo zmenil!');
  }, 'KRITICKÁ', 'curl -X POST .../functions/v1/whop-webhook -d {...payment.succeeded...} bez hlavičiek webhook-*');

  // --- stanica
  await step('neplatný / cudzí token stanice', async () => {
    const r = [await anon.rpc('emp_punch_station', { p_code: e3.kod, p_station: 'neplatny' }),
      await anon.rpc('emp_punch_station', { p_code: e3.kod, p_station: F2.station_token }),
      await anon.rpc('emp_punch_station', { p_code: e3.kod, p_station: F3.qr_token }),
      await anon.rpc('station_face_data', { p_station: F3.qr_token }),
      await anon.rpc('emp_punch_station_face', { p_employee_id: e1.id, p_station: F3.station_token })];
    must(r.every(denied), 'prešlo: ' + r.map(x => x.s).join(','));
    const c = await anon.rpc('station_check', { p_station: 'neplatny' });
    must(c.b === false, 'station_check vrátil ' + JSON.stringify(c.b));
  });
}

// Hromadne skusanie kodov – spusta sa NA KONCI (zablokuje IP na 10 min, cleanup to zmaze).
async function bruteForce(bot, env) {
  const anon = api(env);
  await bot.step('hromadné skúšanie kódov sa zablokuje (20 / 10 min na IP)', 'API (bezpečnosť)', 'KRITICKÁ', async () => {
    let blockedAt = 0;
    for (let i = 0; i < 30; i++) {
      const r = await anon.rpc('emp_shifts', { p_code: String(900000 + i) });
      if (r.b && /too_many/.test(JSON.stringify(r.b))) { blockedAt = i + 1; break; }
    }
    must(blockedAt > 0 && blockedAt <= 22, 'po 30 zlých kódoch stále neblokuje');
    return 'zablokované po ' + blockedAt + ' pokusoch';
  }, 'Opakovane volať rpc/emp_shifts s náhodnými kódmi');
  await sql(env, 'delete from public.emp_login_fails where id is not null');
}

module.exports = { security, bruteForce, api };
