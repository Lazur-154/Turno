// Celý tok majiteľ ↔ zamestnanec cez UI: rola s mzdou → nový človek → plán zmien na budúci mesiac →
// zamestnanec sa prihlási svojím kódom a vidí rozpis → QR plagát (bez GPS) → prestávka → odchod →
// majiteľ vidí hodiny a sumu v Histórii.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const { env, sql, q, newUser, PC, ANDROID, GEO, geoOut, waitDb } = require('../lib');
const { createUser, deleteUsersByPrefix } = require('../../lib/admin');

test('majiteľ: rola + mzda + nový človek + plán; zamestnanec: rozpis, QR príchod, prestávka, odchod', async ({ browser }) => {
  await deleteUsersByPrefix(env, 'zz-mz');
  const pass = 'Mz-' + crypto.randomBytes(5).toString('hex');
  const owner = await createUser(env, 'zz-mz@turno.test', pass);
  await sql(`insert into settings(owner_id, punch_mode, geo_on, geo_lat, geo_lon, geo_radius) values (${q(owner)}, 'self', true, ${GEO.lat}, ${GEO.lon}, 100)`);
  await sql(`update settings set people_limit = 10, platne_do = current_date + 60, predplatne_stav = 'aktivne' where owner_id = ${q(owner)}`);

  const o = await newUser(browser, PC);
  await o.page.goto('./?lang=sk');
  await o.page.click('[data-act=landing-go][data-v=owner]');
  await o.page.fill('#li-email', 'zz-mz@turno.test'); await o.page.fill('#li-pass', pass);
  await o.page.click('[data-act=signin-owner]');
  await o.page.waitForSelector('nav.tabs');

  // rola s hodinovou mzdou (s ciarkou)
  await o.page.click('[data-act=view][data-v=people]');
  await o.page.fill('#rola-new-name', 'Čašník');
  await o.page.fill('#rola-new-rate', '8,50');
  await o.page.click('[data-act=rola-add]');
  const rola = (await waitDb(`select id, sadzba::float s from roly where owner_id = ${q(owner)}`, r => r.length === 1 && r[0].s === 8.5))[0];

  // novy clovek s rolou -> sadzba sa predvyplni z roly
  await o.page.click('[data-act=new-person] >> nth=0');
  await o.page.fill('#p-name', 'Peter Čašník');
  await o.page.selectOption('#p-rola', rola.id);
  await expect(o.page.locator('#p-rate')).toHaveValue(/8[.,]5/);
  await o.page.click('[data-act=save-person]');
  const emp = (await waitDb(`select id, access_code, hourly_rate::float r from employees where owner_id = ${q(owner)}`, r => r.length === 1))[0];
  expect(emp.r).toBe(8.5);
  expect(emp.access_code).toMatch(/^\d{6}$/);

  // plan: buduci mesiac, 3 dni, 8:00–16:00
  await o.page.click('[data-act=view][data-v=plan]');
  await o.page.click('[data-act=plan-month][data-v="1"]');
  await o.page.click('[data-act=bulk-plan]');
  await o.page.check(`#bp-emps input[value="${emp.id}"]`);
  await o.page.click('[data-act=w-preset][data-f="08:00"]');
  for (const d of [3, 4, 5]) await o.page.click(`#bp-days [data-act=w-day] >> nth=${d - 1}`);
  await o.page.click('[data-act=save-bulk-plan]');
  await waitDb(`select count(*)::int n from shifts where employee_id = ${q(emp.id)} and plan_start = '08:00' and date > current_date`, r => r[0].n === 3);

  // zamestnanec: prihlasi sa kodom, vidi 3 naplanovane zmeny
  const qr = (await sql(`select qr_token from settings where owner_id = ${q(owner)}`))[0].qr_token;
  const z = await newUser(browser, ANDROID, { geolocation: geoOut, permissions: ['geolocation'] });
  await z.page.goto('./?lang=sk');
  await z.page.click('[data-act=landing-go][data-v=employee]');
  await z.page.fill('#li-code', emp.access_code.slice(0, 3) + ' ' + emp.access_code.slice(3));   // s medzerou
  await z.page.keyboard.press('Enter');
  await z.page.waitForSelector('main');
  await expect(z.page.getByText('Nadchádzajúce zmeny')).toBeVisible();
  await expect(z.page.locator('.tagl.plan')).toHaveCount(3);

  // QR plagat: mimo GPS okruhu, ale s QR -> prichod prejde
  await z.page.goto(`./?lang=sk&qr=${qr}`);
  await z.page.waitForSelector('[data-act=my-start]');
  await z.page.click('[data-act=my-start]');
  await z.page.waitForSelector('[data-test=my-card][data-state=working]');
  // prestavka
  await z.page.click('[data-act=my-break-start]');
  await z.page.waitForSelector('[data-act=my-break-end]');
  await z.page.click('[data-act=my-break-end]');
  await z.page.waitForSelector('[data-act=my-break-start]');
  const sh = (await waitDb(`select breaks from shifts where employee_id = ${q(emp.id)} and arrival is not null`, r => r.length === 1 && r[0].breaks.length === 1 && r[0].breaks[0].e))[0];
  expect(sh.breaks[0].s).toBeTruthy();
  // odchod (stale s QR)
  await z.page.click('[data-act=my-out]');
  await z.page.waitForSelector('[data-test=my-card][data-state=done]');
  const via = await sql(`select via from punch_log where employee_id = ${q(emp.id)} order by at`);
  expect(via.map(v => v.via)).toContain('qr');

  // majitel: v Historii je riadok zamestnanca (zmena trvala sekundy -> posunieme prichod o 2 h dozadu)
  await sql(`update shifts set arrival = departure - interval '2 hours', breaks = '[]' where employee_id = ${q(emp.id)} and arrival is not null`);
  await o.page.reload();
  await o.page.waitForSelector('nav.tabs');
  await o.page.click('[data-act=view][data-v=cal]');
  const row = o.page.locator(`[data-test=mt-row][data-emp="${emp.id}"]`);
  await expect(row).toBeVisible();
  expect(+(await row.getAttribute('data-h'))).toBeCloseTo(2, 1);
  expect(+(await row.getAttribute('data-c'))).toBeCloseTo(17, 1);   // 2 h × 8,50 €
  expect(o.page.__errors).toEqual([]);
  expect(z.page.__errors).toEqual([]);
  await deleteUsersByPrefix(env, 'zz-mz');
});
