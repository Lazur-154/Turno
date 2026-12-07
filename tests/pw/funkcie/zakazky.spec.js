// Zakazky: majitel zalozi zakazku s GPS bodom (montaz mimo dielne), zamestnanec si ju vyberie,
// pipne v polomere zakazky (mimo dielne), pri odchode potvrdi zakazku; prehlad hodin podla zakazky + CSV.
// Vlastna docasna firma zz-zk@turno.test (aby zakazky nemenili spravanie ostatnych testov).
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const fs = require('fs');
const { env, sql, q, newUser, loginEmp, waitDb, sleep, toasts, IPHONE, ANDROID, PC, GEO, geoOut } = require('../lib');
const { createUser, deleteUsersByPrefix } = require('../../lib/admin');

test('zákazka s GPS bodom: výber, pípnutie mimo dielne, odchod, prehľad a export', async ({ browser }) => {
  await deleteUsersByPrefix(env, 'zz-zk');
  const pass = 'Zk-' + crypto.randomBytes(5).toString('hex');
  const owner = await createUser(env, 'zz-zk@turno.test', pass);
  await sql(`insert into settings(owner_id, punch_mode, geo_on, geo_lat, geo_lon, geo_radius) values (${q(owner)}, 'self', true, ${GEO.lat}, ${GEO.lon}, 100)`);
  await sql(`update settings set people_limit = 10, platne_do = current_date + 30, predplatne_stav = 'aktivne' where owner_id = ${q(owner)}`);
  const pouzite = new Set((await sql(`select access_code from employees`)).map(r => r.access_code));
  const emps = [];
  for (const meno of ['Montér Adam', 'Montér Bohuš']) {
    let kod; do { kod = String(800000 + crypto.randomInt(99999)); } while (pouzite.has(kod)); pouzite.add(kod);
    const r = await sql(`insert into employees(owner_id, name, access_code, hourly_rate) values (${q(owner)}, ${q(meno)}, ${q(kod)}, 10) returning id`);
    emps.push({ id: r[0].id, kod, meno });
  }

  // majitel zalozi zakazku na mieste montaze (2 km od dielne) cez "Pouzit moju polohu"
  const o = await newUser(browser, PC, { geolocation: geoOut, permissions: ['geolocation'], acceptDownloads: true });
  await o.page.goto('./?lang=sk');
  await o.page.click('[data-act=landing-go][data-v=owner]');
  await o.page.fill('#li-email', 'zz-zk@turno.test'); await o.page.fill('#li-pass', pass);
  await o.page.click('[data-act=signin-owner]');
  await o.page.waitForSelector('nav.tabs');
  await o.page.click('[data-act=view][data-v=settings]');
  await o.page.click('[data-act=zk-new]');
  await o.page.fill('#zk-name', 'Montáž Petržalka');
  await o.page.fill('#zk-addr', 'Romanova 1, Bratislava');
  await o.page.click('[data-act=zk-here]');
  await expect.poll(() => o.page.inputValue('#zk-lat')).not.toBe('');
  await o.page.fill('#zk-radius', '200');
  await o.page.click('[data-act=zk-save]');
  const zk = (await waitDb(`select id, geo_lat, geo_radius from zakazky where owner_id = ${q(owner)}`, r => r.length === 1))[0];
  expect(Math.abs(zk.geo_lat - geoOut.latitude)).toBeLessThan(0.001);

  // zamestnanec A: vyberie zakazku, pipne na mieste montaze (mimo dielne) -> OK
  const a = await newUser(browser, IPHONE, { geolocation: geoOut, permissions: ['geolocation'] });
  await loginEmp(a.page, emps[0].kod);
  await a.page.selectOption('#zk-mine-sel', zk.id);
  await a.page.click('[data-act=my-start]');
  await a.page.waitForSelector('[data-test=my-card][data-state=working]');
  await waitDb(`select zakazka_id from shifts where employee_id = ${q(emps[0].id)}`, r => r.length === 1 && r[0].zakazka_id === zk.id);

  // zamestnanec B: bez zakazky na mieste montaze -> odmietnute (plati polomer dielne)
  const b = await newUser(browser, ANDROID, { geolocation: geoOut, permissions: ['geolocation'] });
  await loginEmp(b.page, emps[1].kod);
  await b.page.click('[data-act=my-start]');
  await sleep(2500);
  expect((await toasts(b.page)).join(' ')).toMatch(/m od prevádzky|mimo/);
  expect((await sql(`select count(*)::int n from shifts where employee_id = ${q(emps[1].id)}`))[0].n).toBe(0);
  // ... so zakazkou -> OK, potom pocas dna prepne na "bez zakazky"
  await b.page.selectOption('#zk-mine-sel', zk.id);
  await b.page.click('[data-act=my-start]');
  await b.page.waitForSelector('[data-test=my-card][data-state=working]');
  await b.page.selectOption('#zk-mine-sel', '');
  await waitDb(`select zakazka_id from shifts where employee_id = ${q(emps[1].id)}`, r => r.length === 1 && r[0].zakazka_id === null);
  await b.page.selectOption('#zk-mine-sel', zk.id);
  await waitDb(`select zakazka_id from shifts where employee_id = ${q(emps[1].id)}`, r => r[0].zakazka_id === zk.id);

  // odchod: modal s vyberom zakazky
  for (const u of [a, b]) {
    await u.page.click('[data-act=my-out]');
    await expect(u.page.locator('#zk-out-sel')).toHaveValue(zk.id);
    await u.page.click('[data-act=my-out][data-zkok="1"]');
    await u.page.waitForSelector('[data-test=my-card][data-state=done]');
  }
  // aby mali zmeny nenulove hodiny: posun prichodu o 2 h dozadu
  await sql(`update shifts set arrival = departure - interval '2 hours' where owner_id = ${q(owner)}`);

  // majitel: prehlad hodin podla zakazky + CSV
  await o.page.reload(); await o.page.waitForSelector('nav.tabs');
  await o.page.click('[data-act=view][data-v=cal]');
  const row = o.page.locator('[data-test=zk-month-row]', { hasText: 'Montáž Petržalka' });
  await expect(row).toContainText('4');
  const [dl] = await Promise.all([o.page.waitForEvent('download'), o.page.click('[data-act=export-csv]')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  expect(csv).toContain('SÚHRN PODĽA ZÁKAZIEK');
  expect(csv).toMatch(/"?Montáž Petržalka"?;"?4[,.]00/);
  for (const u of [a, b, o]) { expect(u.page.__errors).toEqual([]); await u.ctx.close(); }
  await deleteUsersByPrefix(env, 'zz-zk');
});
