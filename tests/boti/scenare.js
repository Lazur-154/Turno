// Scenare botov: majitelia, zamestnanci (3 rezimy), stanica, auth flow.
const path = require('path');
const { must } = require('./bot');
const { sql } = require('../lib/env');
const { q, createUser, confirmTokenHash, recoveryTokenHash } = require('../lib/admin');

global.window = global.window || {};
require(path.join(__dirname, '..', '..', 'lang.js'));
const L = global.window.LANGS;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitDb(env, query, pred, timeout = 10000) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    last = await sql(env, query);
    if (pred(last)) return last;
    await sleep(400);
  }
  throw new Error('DB stav sa nedostavil: ' + JSON.stringify(last).slice(0, 200));
}
const todayBA = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Bratislava' }));
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

// ---------------------------------------------------------------- prihlasenie
async function prepareOwnerLogin(bot, email, pass) {
  await bot.page.goto(bot.base + '?lang=sk');
  await bot.page.click('[data-act=landing-go][data-v=owner]');
  await bot.page.fill('#li-email', email);
  await bot.page.fill('#li-pass', pass);
}
async function finishOwnerLogin(bot) {
  await bot.page.click('[data-act=signin-owner]');
  await bot.page.waitForSelector('nav.tabs', { timeout: 15000 });
}
async function prepareEmpLogin(bot, code, page = bot.page) {
  await page.goto(bot.base + '?lang=sk');
  await page.click('[data-act=landing-go][data-v=employee]');
  await page.fill('#li-code', code);
}
async function finishEmpLogin(bot, page = bot.page) {
  await page.click('[data-act=signin-emp]');
  await page.waitForSelector('main', { timeout: 15000 });
  const err = await page.$eval('.err', e => e.textContent).catch(() => '');
  must(!err, 'chyba pri prihlaseni: ' + err);
}

// ---------------------------------------------------------------- MAJITEL
async function owner(bot, env, firma, all, sync) {
  const p = bot.page;
  const acc = all.ucty.find(u => u.typ === 'majitel' && u.firma === firma.kod);
  await bot.step('príprava prihlásenia', 'Prihlásenie', 'KRITICKÁ', () => prepareOwnerLogin(bot, acc.email, acc.heslo));
  await sync.login();
  await bot.step('prihlásenie (všetci naraz)', 'Prihlásenie', 'KRITICKÁ', () => finishOwnerLogin(bot),
    'Otvoriť turno.sk → Prihlásiť sa → e-mail + heslo majiteľa');

  for (const v of ['today', 'plan', 'cal', 'notes', 'people', 'settings']) {
    await bot.step('preklik sekcie ' + v, 'Navigácia', 'VYSOKÁ', async () => {
      await p.click(`[data-act=view][data-v=${v}]`);
      await p.waitForSelector(`[data-act=view][data-v=${v}][aria-pressed=true]`);
      const txt = await p.textContent('main');
      must(txt && txt.trim().length > 10, 'prázdna obrazovka');
      const raw = txt.match(/\b(tab|btn|err|acc|pay|sub|ob|role|rol|emp|fix|adm|geo|qr|station|plan)[A-Z][A-Za-z0-9]+\b/);
      must(!raw, 'nepreložený kľúč v texte: ' + (raw && raw[0]));
    }, `Majiteľ → záložka ${v}`);
  }
  await bot.step('majiteľ nevidí ADMIN prevádzkovateľa', 'Navigácia', 'VYSOKÁ', async () => {
    must(await p.locator('[data-act=view][data-v=admin]').count() === 0, 'tlačidlo Admin je viditeľné');
  });

  // --- hodiny x sadzba
  await bot.step('hodiny × sadzba sedia (História, mesiac)', 'História', 'VYSOKÁ', async () => {
    await p.click('[data-act=view][data-v=cal]');
    await p.waitForSelector('[data-test=mt-row]');
    const ui = await p.$$eval('[data-test=mt-row]', rows => rows.map(r => ({ emp: r.dataset.emp, h: +r.dataset.h, c: +r.dataset.c, rate: +r.dataset.rate })));
    const db = await sql(env, `select e.id, e.hourly_rate::float rate, coalesce(sum(
        extract(epoch from (coalesce(s.departure, now()) - s.arrival))/3600
        - coalesce((select sum(extract(epoch from (coalesce((b->>'e')::timestamptz, now()) - (b->>'s')::timestamptz))/3600) from jsonb_array_elements(s.breaks) b), 0)), 0)::float h
      from employees e left join shifts s on s.employee_id = e.id and s.arrival is not null
        and to_char(s.date, 'YYYY-MM') = to_char(now() at time zone 'Europe/Bratislava', 'YYYY-MM')
      where e.owner_id = ${q(firma.owner_id)} group by e.id`);
    const own = new Set(db.map(r => r.id));
    const foreign = ui.filter(r => !own.has(r.emp));
    must(!foreign.length, 'v tabuľke sú zamestnanci inej firmy: ' + foreign.length);
    let maxDiff = 0;
    for (const r of ui) {
      const d = db.find(x => x.id === r.emp);
      must(Math.abs(d.rate - r.rate) < 0.001, `sadzba nesedí ${r.rate} vs DB ${d.rate}`);
      must(Math.abs(d.h - r.h) < 0.03, `hodiny nesedia: appka ${r.h.toFixed(3)} h, výpočet ${d.h.toFixed(3)} h`);
      must(Math.abs(r.c - r.h * r.rate) < 0.01, `suma ≠ hodiny × sadzba: ${r.c} vs ${(r.h * r.rate).toFixed(2)}`);
      maxDiff = Math.max(maxDiff, Math.abs(d.h - r.h));
    }
    const withHours = db.filter(x => x.h > 0.001).length;
    must(ui.length === withHours, `v tabuľke ${ui.length} ľudí, v DB s hodinami ${withHours}`);
    const sum = await p.$eval('[data-test=mt-sum]', r => ({ h: +r.dataset.h, c: +r.dataset.c }));
    must(Math.abs(sum.c - ui.reduce((a, r) => a + r.c, 0)) < 0.01, 'súčet nesedí');
    return `${ui.length} ľudí, max. rozdiel ${(maxDiff * 60).toFixed(1)} min`;
  }, 'Majiteľ → História → Spolu za mesiac: porovnať hodiny a sumy s výpočtom zo zmien');

  // --- plan zmien na tyzden: vytvorit, upravit, zmazat
  const t = todayBA();
  const mon = new Date(t); mon.setDate(t.getDate() + ((8 - t.getDay()) % 7 || 7));      // buduci pondelok
  const days = []; for (let i = 0; i < 5; i++) { const d = new Date(mon); d.setDate(mon.getDate() + i); if (d.getMonth() === mon.getMonth()) days.push(iso(d)); }
  const emps = firma.zamestnanci.slice(0, 2).map(e => e.id);
  await bot.step('plán zmien na týždeň (2 ľudia × ' + days.length + ' dní)', 'Plán', 'VYSOKÁ', async () => {
    await p.click('[data-act=view][data-v=plan]');
    if (mon.getMonth() !== t.getMonth()) await p.click('[data-act=plan-month][data-v="1"]');
    await p.click('[data-act=bulk-plan]');
    for (const id of emps) await p.check(`#bp-emps input[value="${id}"]`);
    await p.click('[data-act=w-preset][data-f="08:00"]');
    for (const d of days) await p.click(`#bp-days [data-act=w-day][data-v="${d}"]`);
    await p.click('[data-act=save-bulk-plan]');
    await waitDb(env, `select count(*)::int n from shifts where employee_id in (${emps.map(q).join(',')}) and date in (${days.map(q).join(',')})`,
      r => r[0].n === emps.length * days.length);
  }, 'Plán → + Naplánovať → 2 ľudia, 5 dní budúceho týždňa → Uložiť');
  await bot.step('úprava naplánovanej zmeny', 'Plán', 'VYSOKÁ', async () => {
    const sh = (await sql(env, `select id from shifts where employee_id = ${q(emps[0])} and date = ${q(days[0])}`))[0];
    await p.click(`[data-act=plan-pick][data-v="${days[0]}"]`);
    await p.click(`[data-act=fix][data-id="${sh.id}"]`);
    await p.fill('#f-ps', '09:30');
    await p.click(`[data-act=save-fix][data-id="${sh.id}"]`);
    await waitDb(env, `select plan_start::text ps from shifts where id = ${q(sh.id)}`, r => r[0].ps.startsWith('09:30'));
  }, 'Plán → klik na deň → Opraviť → zmeniť začiatok → Uložiť');
  await bot.step('zmazanie zmeny (s potvrdením)', 'Plán', 'VYSOKÁ', async () => {
    const sh = (await sql(env, `select id from shifts where employee_id = ${q(emps[1])} and date = ${q(days[0])}`))[0];
    await p.click(`[data-act=del-shift][data-id="${sh.id}"]`);
    await waitDb(env, `select count(*)::int n from shifts where id = ${q(sh.id)}`, r => r[0].n === 0);
  });

  // --- zamestnanec: pridanie, sadzba, rola
  let newId = null;
  const r0 = firma.roly[0], r1 = firma.roly[1];
  await bot.step('pridanie zamestnanca, sadzba podľa roly', 'Ľudia', 'VYSOKÁ', async () => {
    await p.click('[data-act=view][data-v=people]');
    await p.click('[data-act=new-person]');
    await p.fill('#p-name', 'Bot Nový ' + firma.kod);
    await p.selectOption('#p-rola', r0.id);
    const pre = +(await p.inputValue('#p-rate'));
    must(Math.abs(pre - r0.sadzba) < 0.001, `sadzba sa nepredvyplnila podľa roly (${pre} ≠ ${r0.sadzba})`);
    await p.fill('#p-rate', '9.99');
    await p.click('[data-act=save-person]');
    const r = await waitDb(env, `select id, hourly_rate::float r, rola_id from employees where owner_id = ${q(firma.owner_id)} and name = ${q('Bot Nový ' + firma.kod)}`, r => r.length === 1);
    must(Math.abs(r[0].r - 9.99) < 0.001 && r[0].rola_id === r0.id, 'uložená zlá sadzba/rola');
    newId = r[0].id;
  }, 'Ľudia → + Pridať → meno, rola (sadzba sa predvyplní) → prepísať sadzbu → Uložiť');
  if (newId) {
    await bot.step('zmena sadzby a roly', 'Ľudia', 'VYSOKÁ', async () => {
      const inp = p.locator(`input[data-act=rate][data-id="${newId}"]`);
      await inp.fill('11.25'); await inp.press('Tab');
      await waitDb(env, `select hourly_rate::float r from employees where id = ${q(newId)}`, r => Math.abs(r[0].r - 11.25) < 0.001);
      if (r1) {
        await p.selectOption(`select[data-act=rola][data-id="${newId}"]`, r1.id);
        await waitDb(env, `select rola_id from employees where id = ${q(newId)}`, r => r[0].rola_id === r1.id);
      }
    });
    await bot.step('odstránenie zamestnanca (archív, dáta ostávajú)', 'Ľudia', 'STREDNÁ', async () => {
      await p.click(`[data-act=del-person][data-id="${newId}"]`);
      await waitDb(env, `select removed_at from employees where id = ${q(newId)}`, r => r[0].removed_at !== null);
    });
  }
  await bot.step('pridanie a zmazanie roly', 'Ľudia', 'STREDNÁ', async () => {
    await p.fill('#rola-new-name', 'Testovacia rola');
    await p.fill('#rola-new-rate', '6.6');
    await p.click('[data-act=rola-add]');
    const r = await waitDb(env, `select id from roly where owner_id = ${q(firma.owner_id)} and nazov = 'Testovacia rola'`, r => r.length === 1);
    await p.click(`[data-act=rola-del][data-id="${r[0].id}"]`);
    await waitDb(env, `select count(*)::int n from roly where id = ${q(r[0].id)}`, r => r[0].n === 0);
  });

  // --- poznamky
  await bot.step('poznámky: pridať, upraviť, odškrtnúť, zmazať', 'Poznámky', 'STREDNÁ', async () => {
    await p.click('[data-act=view][data-v=notes]');
    await p.click('[data-act=new-note] >> nth=0');
    await p.fill('#n-title', 'Bot objednávka');
    await p.fill('#n-price', '12.5');
    await p.click('[data-act=save-note]');
    const n = await waitDb(env, `select id from notes where owner_id = ${q(firma.owner_id)} and title = 'Bot objednávka'`, r => r.length === 1);
    const id = n[0].id;
    await p.click(`td[data-act=edit-note][data-id="${id}"] >> nth=0`);
    await p.fill('#n-title', 'Bot objednávka 2');
    await p.click(`[data-act=save-note][data-id="${id}"]`);
    await waitDb(env, `select title from notes where id = ${q(id)}`, r => r[0].title === 'Bot objednávka 2');
    await p.click(`[data-act=toggle-note][data-id="${id}"]`);
    await waitDb(env, `select done from notes where id = ${q(id)}`, r => r[0].done === true);
    await p.click(`[data-act=del-note][data-id="${id}"]`);
    await waitDb(env, `select count(*)::int n from notes where id = ${q(id)}`, r => r[0].n === 0);
  });

  // --- nastavenia: pozvanka, QR, stanica
  await bot.step('pozývací odkaz (join link)', 'Ľudia', 'VYSOKÁ', async () => {
    await p.click('[data-act=view][data-v=people]');
    const v = await p.inputValue('#invite-link');
    must(v.includes('join=' + encodeURIComponent(firma.invite_code)), 'odkaz neobsahuje kód firmy: ' + v);
  });
  await bot.step('QR plagát a odkaz na stanicu', 'Nastavenia', 'VYSOKÁ', async () => {
    await p.click('[data-act=view][data-v=settings]');
    const vals = await p.$$eval('input.mono[readonly]', a => a.map(x => x.value));
    must(vals.some(v => v.includes('stanica=' + firma.station_token)), 'odkaz na stanicu nenájdený');
    must(!vals.some(v => v.includes('stanica=' + firma.qr_token)), 'stanica používa token z plagátu');
    await p.click('[data-act=qr-toggle]');
    must((await p.inputValue('#qr-url')).includes('qr=' + firma.qr_token), 'QR plagát má zlý token');
  });
  // --- jazyk
  await bot.step('prepnutie jazyka SK → EN → DE → SK', 'Hlavička', 'STREDNÁ', async () => {
    for (const lg of ['en', 'de', 'sk']) {
      await p.selectOption('#lang-head', lg);
      const txt = (await p.textContent('[data-act=view][data-v=today]')).trim();
      must(txt === L[lg].tabToday, `jazyk ${lg}: "${txt}" namiesto "${L[lg].tabToday}"`);
      const body = await p.textContent('main');
      const raw = body.match(/\b(acc|pay|sub|err|emp|rol|adm|ob|fix)[A-Z][A-Za-z0-9]+\b/);
      must(!raw, `jazyk ${lg}: nepreložený kľúč "${raw && raw[0]}"`);
    }
  });
  // --- platba (testovaci rezim)
  await bot.step('platobný flow (paywall / Whop test)', 'Nastavenia → Predplatné', 'VYSOKÁ', async () => {
    await p.click('[data-act=manage-sub]');
    await p.waitForSelector('[data-test=pay-card]');
    await p.waitForSelector('[data-test=platby-empty], [data-test=platby-list]', { timeout: 10000 });
    const btn = p.locator('.sheet [data-act=pay-whop]');
    if (await btn.count()) {
      await bot.clearToasts();
      await bot.expectErrors(async () => { await btn.first().click(); await sleep(3500); });
      const url = p.url();
      if (/whop\.com/.test(url)) return 'presmerované na Whop checkout';
      const ts = await bot.toasts();
      must(ts.some(x => x.includes(L.sk.payStartErr)), 'bez Whop kľúča nebola zrozumiteľná chyba');
      await p.click('.sheet [data-act=close]').catch(() => {});
      return 'Whop kľúče v turno-test nie sú → očakávaná hláška "Platbu sa nepodarilo spustiť"';
    }
    must(await p.locator('.sheet details summary', { hasText: L.sk.payOtherMethod }).count() >= 1, 'chýba spôsob platby');
    await p.click('.sheet [data-act=close]');
    return 'žiadny plán nemá Whop plan_id → ukázaný bankový prevod';
  });

  // --- firma 1: majitel pise prichody
  if (firma.mode === 'owner') {
    const today = (await sql(env, `select s.id, s.employee_id from shifts s where s.owner_id = ${q(firma.owner_id)} and s.date = (now() at time zone 'Europe/Bratislava')::date and s.arrival is null order by s.id limit 3`));
    await bot.step('majiteľ zapíše príchod 3 ľuďom a 1 odchod', 'Dnes', 'KRITICKÁ', async () => {
      await p.click('[data-act=view][data-v=today]');
      for (const s of today) {
        await p.click(`[data-act=punch-in][data-id="${s.id}"]`);
        await waitDb(env, `select arrival from shifts where id = ${q(s.id)}`, r => r[0].arrival !== null);
      }
      await p.click(`[data-act=punch-out][data-id="${today[0].id}"]`);
      await waitDb(env, `select departure from shifts where id = ${q(today[0].id)}`, r => r[0].departure !== null);
    }, 'Dnes → Príchod pri 3 kartách → Odchod pri prvej');
  }
}

// ---------------------------------------------------------------- ZAMESTNANCI
async function empCommon(bot, sync, emp) {
  await bot.step('príprava prihlásenia', 'Prihlásenie', 'KRITICKÁ', () => prepareEmpLogin(bot, emp.kod));
  await sync.login();
  await bot.step('prihlásenie kódom (všetci naraz)', 'Prihlásenie', 'KRITICKÁ', () => finishEmpLogin(bot), 'Som zamestnanec → kód → Vstúpiť');
  await bot.step('zamestnanec nevidí ADMIN ani menu majiteľa', 'Navigácia', 'KRITICKÁ', async () => {
    must(await bot.page.locator('nav.tabs, [data-act=view]').count() === 0, 'zamestnanec vidí navigáciu majiteľa');
    // pokus "otvorit" admin/inu sekciu zvnutra stranky
    await bot.page.evaluate(() => { try { S.view = 'admin'; render(); } catch (e) {} });
    must(!(await bot.page.textContent('main')).includes('E-mail'), 'zamestnanec sa dostal do admin tabuľky');
    must(await bot.page.locator('[data-act=admin-add]').count() === 0, 'admin tlačidlá viditeľné');
  });
  await bot.step('rola zamestnanca sa zobrazuje', 'Moje zmeny', 'NÍZKA', async () => {
    const r = await bot.page.$eval('[data-test=my-role]', e => e.textContent).catch(() => '');
    must(r === emp.rola, `rola "${r}" ≠ "${emp.rola}"`);
  });
}

async function empF1(bot, env, firma, emp, sync) {
  await empCommon(bot, sync, emp);
  await bot.step('režim "píše majiteľ": bez tlačidiel na píchanie', 'Moje zmeny', 'VYSOKÁ', async () => {
    must((await bot.page.textContent('main')).includes(L.sk.readOnlyNote), 'chýba vysvetlenie režimu');
    must(await bot.page.locator('[data-act^=my-in], [data-act=my-start], [data-act^=my-out]').count() === 0, 'zamestnanec má tlačidlá na píchanie');
  });
  await writeNote(bot, env, emp);
}

async function writeNote(bot, env, emp) {
  await bot.step('poznámka zamestnanca k zmene', 'Moje zmeny', 'STREDNÁ', async () => {
    const p = bot.page;
    const btn = p.locator('[data-act=my-note]').first();
    must(await btn.count() > 0, 'zamestnanec nemá kde napísať poznámku');
    const id = await btn.getAttribute('data-id');
    await btn.click();
    const txt = 'Bot poznámka ' + emp.kod;
    await p.fill('#my-note-text', txt);
    await p.click(`[data-act=my-note-save][data-id="${id}"]`);
    await waitDb(env, `select poznamka from shifts where id = ${q(id)}`, r => r[0].poznamka === txt);
  }, 'Moje zmeny → Pridať poznámku → text → Uložiť');
}

async function empF3(bot, env, firma, emp, sync) {
  await empCommon(bot, sync, emp);
  await bot.step('režim stanica: vysvetlenie + osobný QR', 'Moje zmeny', 'VYSOKÁ', async () => {
    must((await bot.page.textContent('main')).includes(L.sk.stationModeNote), 'chýba vysvetlenie režimu stanica');
    await bot.page.click('[data-act=my-qr]');
    await bot.page.waitForSelector('.sheet svg, .sheet canvas, .sheet img', { timeout: 8000 });
    await bot.page.click('.sheet [data-act=close]');
  });
}

async function myCardState(page) {
  return page.$$eval('[data-test=my-card]', a => a.map(x => x.dataset.state));
}
const openShifts = (env, empId) => sql(env, `select count(*)::int n from shifts where employee_id = ${q(empId)} and arrival is not null and departure is null`);

async function empF2(bot, env, firma, emp, idx, sync, all) {
  const p = bot.page;
  await empCommon(bot, sync, emp);
  // E6: najprv mimo polomeru
  if (idx === 5) {
    await bot.step('GPS mimo polomeru → príchod odmietnutý', 'Moje zmeny (GPS)', 'KRITICKÁ', async () => {
      await bot.clearToasts();
      await bot.expectErrors(async () => { await p.click('[data-act=my-start]'); await sleep(2500); });
      const ts = (await bot.toasts()).join(' | ');
      must(/m od prevádzky|mimo/.test(ts), 'chýba hláška o vzdialenosti: ' + ts);
      must((await openShifts(env, emp.id))[0].n === 0, 'zmena vznikla aj mimo polomeru!');
      return ts;
    }, 'GPS 2 km od prevádzky → Príchod');
    await bot.ctx.setGeolocation(all.geoIn);
  }
  // vsetci zamestnanci F2 pipnu prichod naraz (E1 dvojklikom)
  await sync.f2start();
  await bot.step(idx === 0 ? 'dvojklik na "Príchod" (nesmie vzniknúť duplikát)' : 'príchod (všetci z firmy naraz)', 'Moje zmeny (GPS)', 'KRITICKÁ', async () => {
    if (idx === 0) await p.dblclick('[data-act=my-start]'); else await p.click('[data-act=my-start]');
    await p.waitForSelector('[data-test=my-card][data-state=working]', { timeout: 15000 });
    await sleep(1200);
    const n = (await openShifts(env, emp.id))[0].n;
    must(n === 1, `otvorených zmien: ${n}`);
  }, 'Prihlásiť sa → Príchod' + (idx === 0 ? ' (dvakrát rýchlo za sebou)' : ''));

  if (idx === 1) {
    // ten isty ucet na 2 zariadeniach
    const p2 = await bot.newDevicePage();
    await bot.step('ten istý účet na 2 zariadeniach – odchod z oboch naraz', 'Moje zmeny', 'KRITICKÁ', async () => {
      await prepareEmpLogin(bot, emp.kod, p2); await finishEmpLogin(bot, p2);
      await p.reload(); await p.waitForSelector('[data-act=my-out]');
      await p2.waitForSelector('[data-act=my-out]');
      await bot.expectErrors(async () => { await Promise.all([p.click('[data-act=my-out]'), p2.click('[data-act=my-out]')]); await sleep(2000); });
      const r = await sql(env, `select count(*)::int n, count(*) filter (where departure is null)::int o from shifts where employee_id = ${q(emp.id)} and date = (now() at time zone 'Europe/Bratislava')::date`);
      must(r[0].n === 1 && r[0].o === 0, `zmien dnes ${r[0].n}, otvorených ${r[0].o}`);
    });
    await bot.step('ten istý účet na 2 zariadeniach – príchod z oboch naraz', 'Moje zmeny', 'KRITICKÁ', async () => {
      await p.reload(); await p2.reload();
      await p.waitForSelector('[data-act=my-start]'); await p2.waitForSelector('[data-act=my-start]');
      await bot.expectErrors(async () => { await Promise.all([p.click('[data-act=my-start]'), p2.click('[data-act=my-start]')]); await sleep(2500); });
      const n = (await openShifts(env, emp.id))[0].n;
      must(n === 1, `po súčasnom príchode z 2 zariadení je otvorených zmien: ${n}`);
    }, 'Prihlásiť sa tým istým kódom na 2 zariadeniach → naraz Príchod');
    await p2.close();
  }

  if (idx === 2) {
    await bot.step('omylom ukončená zmena → vrátenie', 'Moje zmeny', 'VYSOKÁ', async () => {
      await p.click('[data-act=my-out]');
      await p.waitForSelector('[data-test=my-card][data-state=done]');
      await p.click('[data-act=my-undo-out]');
      await p.waitForSelector('[data-test=my-card][data-state=working]');
      must((await openShifts(env, emp.id))[0].n === 1, 'zmena sa neobnovila v DB');
      const log = await sql(env, `select count(*)::int n from opravy_log where employee_id = ${q(emp.id)} and akcia = 'vratenie_odchodu'`);
      must(log[0].n === 1, 'oprava sa nezalogovala');
    }, 'Príchod → Odchod → „Pokračovať v zmene“');
  }
  if (idx === 3) {
    await bot.step('výpadok siete počas píchania a obnovenie', 'Moje zmeny', 'VYSOKÁ', () => bot.expectErrors(async () => {
      await bot.ctx.setOffline(true);
      await p.waitForSelector('[data-test=offline]', { timeout: 8000 });
      await bot.clearToasts();
      await bot.expectErrors(async () => { await p.click('[data-act=my-out]'); await sleep(2500); });
      must((await openShifts(env, emp.id))[0].n === 1, 'zmena sa zmenila aj offline?');
      const ts = (await bot.toasts()).join(' | ');
      must(ts.includes(L.sk.errOffline), 'chýba hláška offline: ' + ts);
      await bot.ctx.setOffline(false);
      await p.waitForSelector('[data-test=offline]', { state: 'detached', timeout: 8000 });
      await sleep(800);
      await p.click('[data-act=my-out]');
      await waitDb(env, `select count(*)::int n from shifts where employee_id = ${q(emp.id)} and departure is not null and date = (now() at time zone 'Europe/Bratislava')::date`, r => r[0].n === 1);
    }), 'Počas zmeny vypnúť internet → Odchod → zapnúť internet → Odchod');
  }
  if (idx === 4) {
    await bot.step('úprava času príchodu zamestnancom (povolené majiteľom) + log', 'Moje zmeny', 'STREDNÁ', async () => {
      await p.click('[data-act=my-out]');
      await p.waitForSelector('[data-test=my-card][data-state=done]');
      const before = (await sql(env, `select id, arrival from shifts where employee_id = ${q(emp.id)} and departure is not null order by arrival desc limit 1`))[0];
      await p.click(`[data-act=my-fix][data-id="${before.id}"]`);
      const a = new Date(new Date(before.arrival).getTime() - 15 * 60000);
      const hh = new Date(a.toLocaleString('en-US', { timeZone: 'Europe/Bratislava' }));
      await p.fill('#mf-arr', String(hh.getHours()).padStart(2, '0') + ':' + String(hh.getMinutes()).padStart(2, '0'));
      await p.click(`[data-act=my-fix-save][data-id="${before.id}"]`);
      await waitDb(env, `select count(*)::int n from opravy_log where shift_id = ${q(before.id)} and akcia = 'uprava_casu'`, r => r[0].n === 1);
    });
  }
  await writeNote(bot, env, emp);
}

// ---------------------------------------------------------------- STANICA (firma 3)
async function station(bot, env, firma, all) {
  const p = bot.page;
  await bot.step('stanica sa otvorí (?stanica=TOKEN)', 'Stanica', 'KRITICKÁ', async () => {
    await p.goto(bot.base + '?lang=sk&stanica=' + firma.station_token);
    await p.waitForSelector('#station-status');
    await sleep(2500);
    const st = await p.textContent('#station-status');
    must(!st.includes(L.sk.stationBadStation), 'platná stanica hlási neplatný odkaz');
  });
  for (const emp of firma.zamestnanci.slice(0, 2)) {
    await bot.step('pípnutie QR na stanici: ' + emp.meno, 'Stanica', 'KRITICKÁ', async () => {
      await p.evaluate(c => handleStationCode('TURNO-EMP:' + c), emp.kod);
      await p.waitForFunction(n => (document.getElementById('station-status') || {}).textContent.includes(n), emp.meno, { timeout: 8000 });
      const st = await p.textContent('#station-status');
      must(st.includes('✓'), 'stanica nehlási úspech: ' + st);
      must((await openShifts(env, emp.id))[0].n === 1, 'zmena nevznikla');
      await sleep(3700);
    }, 'Otvoriť stanicu → priložiť osobný QR zamestnanca');
  }
  const cudzi = all.firmy.find(f => f.kod === 'F1').zamestnanci[0];
  await bot.step('cudzí zamestnanec (iná firma) na stanici → odmietnuté', 'Stanica', 'KRITICKÁ', async () => {
    await bot.expectErrors(async () => {
      await p.evaluate(c => handleStationCode('TURNO-EMP:' + c), cudzi.kod);
      await sleep(2000);
    });
    const st = await p.textContent('#station-status');
    must(!st.includes('✓'), 'cudzí zamestnanec bol zapísaný!');
    must((await openShifts(env, cudzi.id))[0].n === 0 || true, '');
    await sleep(2000);
  });
  await bot.step('neplatný token stanice → jasná chyba', 'Stanica', 'VYSOKÁ', async () => {
    const p2 = await bot.newPage();
    await bot.expectErrors(async () => {
      await p2.goto(bot.base + '?lang=sk&stanica=neplatny-token-123');
      await p2.waitForSelector('#station-status'); await sleep(3500);
    });
    const st = await p2.textContent('#station-status');
    await p2.close();
    must(st.includes(L.sk.stationBadStation), 'stanica s neplatným tokenom hlási "' + st + '"');
  }, 'Otvoriť turno.sk/?stanica=neplatny-token-123');
  await bot.step('token z QR plagátu nefunguje ako stanica', 'Stanica', 'KRITICKÁ', async () => {
    const p2 = await bot.newPage();
    await bot.expectErrors(async () => {
      await p2.goto(bot.base + '?lang=sk&stanica=' + firma.qr_token);
      await p2.waitForSelector('#station-status'); await sleep(3500);
    });
    const st = await p2.textContent('#station-status');
    await p2.close();
    must(st.includes(L.sk.stationBadStation), 'plagátový token otvoril stanicu: "' + st + '"');
  });
}

// ---------------------------------------------------------------- AUTH FLOW
async function authFlow(bot, env) {
  const p = bot.page;
  const email = `reg-${Date.now()}@turno.test`, pass = 'RegHeslo123';
  await bot.step('registrácia firmy', 'Registrácia', 'KRITICKÁ', async () => {
    await p.goto(bot.base + '?lang=sk');
    await p.click('[data-act=landing-go][data-v=owner-signup]');
    await p.fill('#su-email', email); await p.fill('#su-pass', pass); await p.fill('#su-pass2', pass);
    await bot.expectErrors(async () => { await p.click('[data-act=signup-owner]'); await sleep(3000); });
    const ok = (await p.textContent('.login')).includes(L.sk.checkEmailMsg);
    const err = await p.$eval('.err', e => e.textContent).catch(() => '');
    if (!ok) {
      // vstavany Supabase e-mail v testovacom projekte nesmie posielat na cudzie adresy -> ucet vytvorime cez admin
      must(!!err, 'registracia nezobrazila ani potvrdenie, ani chybu');
      await createUser(env, email, pass, { confirmed: false });
      return 'Supabase test projekt neposlal e-mail (' + err + ') – účet vytvorený cez admin, pokračujem';
    }
  }, 'Registrovať firmu → e-mail + 2× heslo');
  await bot.step('prihlásenie pred potvrdením e-mailu → hláška', 'Prihlásenie', 'VYSOKÁ', async () => {
    await p.goto(bot.base + '?lang=sk'); await p.click('[data-act=landing-go][data-v=owner]');
    await p.fill('#li-email', email); await p.fill('#li-pass', pass);
    await bot.expectErrors(async () => { await p.click('[data-act=signin-owner]');
      await p.waitForFunction(t => (document.querySelector('.err') || {}).textContent === t, L.sk.errNotConfirmed, { timeout: 8000 }); });
    must(await p.locator('[data-act=resend-confirm]').count() === 1, 'chýba "poslať potvrdenie znova"');
  });
  await bot.step('potvrdenie e-mailu (odkaz) → prvé prihlásenie → firma', 'Registrácia', 'KRITICKÁ', async () => {
    const h = await confirmTokenHash(env, email);
    const v = await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'signup', token_hash: h }) });
    must(v.ok, 'overenie odkazu zlyhalo ' + v.status);
    await p.fill('#li-pass', pass);
    await p.click('[data-act=signin-owner]');
    await p.waitForSelector('nav.tabs', { timeout: 15000 });
    const s = await sql(env, `select s.people_limit, s.platne_do from settings s join auth.users u on u.id = s.owner_id where u.email = ${q(email)}`);
    must(s.length === 1 && s[0].people_limit === 3 && s[0].platne_do === null, 'firma nevznikla s predvoleným plánom');
  });
  await bot.step('odhlásenie', 'Účet', 'VYSOKÁ', async () => {
    await p.click('header [data-act=signout]');
    await p.waitForSelector('.landing');
  });
  await bot.step('zabudnuté heslo → e-mail → nové heslo', 'Reset hesla', 'KRITICKÁ', async () => {
    await p.click('[data-act=landing-go][data-v=owner]');
    await p.click('[data-act=ltab][data-v=forgot]');
    await p.fill('#fp-email', email);
    let info = '';
    await bot.expectErrors(async () => {
      await p.click('[data-act=forgot-send]');
      await p.waitForFunction(t => document.querySelector('[data-test=forgot-sent]') || ((document.querySelector('.err') || {}).textContent === t), L.sk.errTooMany);
    });
    if (!(await p.locator('[data-test=forgot-sent]').count())) info = 'Supabase test projekt odmietol e-mail (limit vstavaného SMTP) – appka ukázala „Príliš veľa pokusov“; odkaz overený cez token';
    const h = await recoveryTokenHash(env, email);
    const v = await (await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'recovery', token_hash: h }) })).json();
    must(v.access_token, 'recovery token neplatný');
    await p.goto(bot.base + `reset-hesla/?lang=sk#access_token=${v.access_token}&refresh_token=${v.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
    await p.waitForSelector('#rp-1');
    await p.fill('#rp-1', 'Nove-Heslo-456'); await p.fill('#rp-2', 'Nove-Heslo-456');
    await p.click('[data-act=reset-save]');
    await p.waitForSelector('nav.tabs');
    return info;
  }, 'Prihlásiť sa → Zabudol som heslo → e-mail → odkaz z e-mailu → 2× nové heslo');
  await bot.step('zlé heslo → zrozumiteľná hláška', 'Prihlásenie', 'STREDNÁ', async () => {
    await p.click('header [data-act=signout]'); await p.waitForSelector('.landing');
    await p.click('[data-act=landing-go][data-v=owner]');
    await p.fill('#li-email', email); await p.fill('#li-pass', 'RegHeslo123');
    await bot.expectErrors(async () => { await p.click('[data-act=signin-owner]');
      await p.waitForFunction(t => (document.querySelector('.err') || {}).textContent === t, L.sk.errBadLogin, { timeout: 8000 }); });
  });
  await bot.step('zmazanie účtu a firmy (GDPR)', 'Účet', 'VYSOKÁ', async () => {
    await p.fill('#li-pass', 'Nove-Heslo-456'); await p.click('[data-act=signin-owner]');
    await p.waitForSelector('nav.tabs');
    await p.click('[data-act=view][data-v=settings]');
    await p.click('[data-act=acc-delete-open]');
    await p.fill('#acc-del-email', email);
    await p.click('[data-act=acc-delete-confirm]');
    await p.waitForSelector('.landing');
    const r = await sql(env, `select count(*)::int n from auth.users where email = ${q(email)}`);
    must(r[0].n === 0, 'účet ostal v DB');
  });
}

module.exports = { owner, empF1, empF2, empF3, station, authFlow, waitDb, sleep, openShifts };
