// 20 ludi sa pipne v tej istej sekunde (kazdy vo vlastnom prehliadaci) -> ziadne duplicity ani chyby.
// Docasna firma zz-naraz@turno.test s 20 zamestnancami (rezim "self", bez GPS); cleanup ju zmaze.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const { env, sql, q, newUser, IPHONE, ANDROID, PC, sleep, waitDb } = require('../lib');
const { createUser, deleteUsersByPrefix } = require('../../lib/admin');

test('20 ľudí pípne príchod naraz, potom odchod naraz', async ({ browser }) => {
  test.setTimeout(240_000);
  await deleteUsersByPrefix(env, 'zz-naraz');
  const owner = await createUser(env, 'zz-naraz@turno.test', 'Naraz-' + crypto.randomBytes(4).toString('hex'));
  await sql(`insert into settings(owner_id, punch_mode) values (${q(owner)}, 'self')`);
  await sql(`update settings set people_limit = 50, platne_do = current_date + 30, predplatne_stav = 'aktivne' where owner_id = ${q(owner)}`);
  const ludia = [];
  const pouzite = new Set((await sql(`select access_code from employees`)).map(r => r.access_code));
  for (let i = 0; i < 20; i++) {
    let kod; do { kod = String(900000 + crypto.randomInt(99999)); } while (pouzite.has(kod)); pouzite.add(kod);
    const r = await sql(`insert into employees(owner_id, name, access_code, hourly_rate) values (${q(owner)}, ${q('Naraz ' + (i + 1))}, ${q(kod)}, 7) returning id`);
    ludia.push({ id: r[0].id, kod });
  }
  const devs = [IPHONE, ANDROID, PC];
  const users = await Promise.all(ludia.map((_, i) => newUser(browser, devs[i % 3])));
  await Promise.all(users.map(async ({ page }, i) => {
    await page.goto('./?lang=sk');
    await page.click('[data-act=landing-go][data-v=employee]');
    await page.fill('#li-code', ludia[i].kod);
    await page.click('[data-act=signin-emp]');
    await page.waitForSelector('[data-act=my-start]', { timeout: 60000 });
  }));
  // vsetci naraz (v tej istej sekunde)
  const t0 = Date.now();
  await Promise.all(users.map(({ page }) => page.click('[data-act=my-start]')));
  await Promise.all(users.map(({ page }) => page.waitForSelector('[data-test=my-card][data-state=working]', { timeout: 30000 })));
  const spread = await sql(`select extract(epoch from max(arrival) - min(arrival))::float d, count(*)::int n, count(distinct employee_id)::int e
    from shifts where owner_id = ${q(owner)}`);
  expect(spread[0].n).toBe(20);              // ziadne duplicity
  expect(spread[0].e).toBe(20);
  expect(spread[0].d).toBeLessThan(5);
  // odchod naraz
  await Promise.all(users.map(({ page }) => page.click('[data-act=my-out]')));
  await waitDb(`select count(*) filter (where departure is null)::int o, count(*)::int n from shifts where owner_id = ${q(owner)}`, r => r[0].o === 0 && r[0].n === 20, 30000);
  const errs = users.flatMap(u => u.page.__errors);
  expect(errs).toEqual([]);
  for (const u of users) await u.ctx.close();
  await deleteUsersByPrefix(env, 'zz-naraz');
  console.log(`20 príchodov za ${Date.now() - t0} ms, rozptyl v DB ${spread[0].d.toFixed(2)} s`);
});
