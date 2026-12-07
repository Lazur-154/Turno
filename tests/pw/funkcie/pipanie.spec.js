// Prichod / odchod, vratenie omylom ukoncenej zmeny, GPS polomer, majitel pise prichody, QR stanica.
const { test, expect } = require('@playwright/test');
const { sql, q, L, firma, newUser, loginEmp, loginOwner, toasts, openShifts, waitDb, sleep, IPHONE, ANDROID, PC, geoIn, geoOut } = require('../lib');

test('zamestnanec: príchod v GPS polomere → odchod → vrátenie omylom ukončenej zmeny (iPhone)', async ({ browser }) => {
  const e = firma('F2').zamestnanci[0];
  const { ctx, page } = await newUser(browser, IPHONE, { geolocation: geoIn, permissions: ['geolocation'] });
  await loginEmp(page, e.kod);
  await page.click('[data-act=my-start]');
  await page.waitForSelector('[data-test=my-card][data-state=working]');
  expect((await openShifts(e.id))[0].n).toBe(1);
  await page.click('[data-act=my-out]');
  await page.waitForSelector('[data-test=my-card][data-state=done]');
  expect((await openShifts(e.id))[0].n).toBe(0);
  await page.click('[data-act=my-undo-out]');
  await page.waitForSelector('[data-test=my-card][data-state=working]');
  expect((await openShifts(e.id))[0].n).toBe(1);
  const log = await sql(`select count(*)::int n from opravy_log where employee_id = ${q(e.id)} and akcia = 'vratenie_odchodu'`);
  expect(log[0].n).toBe(1);
  await page.click('[data-act=my-out]');
  await page.waitForSelector('[data-test=my-card][data-state=done]');
  expect(page.__errors).toEqual([]);
  await ctx.close();
});

test('GPS mimo polomeru → príchod odmietnutý (Android)', async ({ browser }) => {
  const e = firma('F2').zamestnanci[5];
  const { ctx, page } = await newUser(browser, ANDROID, { geolocation: geoOut, permissions: ['geolocation'] });
  await loginEmp(page, e.kod);
  await page.click('[data-act=my-start]');
  await sleep(2500);
  expect((await toasts(page)).join(' ')).toMatch(/m od prevádzky|mimo/);
  expect((await openShifts(e.id))[0].n).toBe(0);
  await ctx.setGeolocation(geoIn);
  await page.click('[data-act=my-start]');
  await page.waitForSelector('[data-test=my-card][data-state=working]');
  await page.click('[data-act=my-out]');
  await page.waitForSelector('[data-test=my-card][data-state=done]');
  await ctx.close();
});

test('majiteľ zapíše príchod a odchod (režim „píše majiteľ“, PC)', async ({ browser }) => {
  const f = firma('F1');
  const { ctx, page } = await newUser(browser, PC);
  await loginOwner(page, 'F1');
  const today = await sql(`select id from shifts where owner_id = ${q(f.owner_id)} and date = (now() at time zone 'Europe/Bratislava')::date and arrival is null order by id limit 2`);
  expect(today.length).toBe(2);
  for (const s of today) {
    await page.click(`[data-act=punch-in][data-id="${s.id}"]`);
    await waitDb(`select arrival from shifts where id = ${q(s.id)}`, r => r[0].arrival !== null);
  }
  await page.click(`[data-act=punch-out][data-id="${today[0].id}"]`);
  await waitDb(`select departure from shifts where id = ${q(today[0].id)}`, r => r[0].departure !== null);
  expect(page.__errors).toEqual([]);
  await ctx.close();
});

test('QR stanica (?stanica=TOKEN): pípnutie, cudzí a neplatný token', async ({ browser }) => {
  const f = firma('F3');
  const { ctx, page } = await newUser(browser, ANDROID);
  await page.goto('./?lang=sk&stanica=' + f.station_token);
  await page.waitForSelector('#station-status');
  await sleep(2000);
  await expect(page.locator('#station-status')).not.toContainText(L.sk.stationBadStation);
  for (const e of f.zamestnanci.slice(0, 2)) {
    await page.evaluate(c => handleStationCode('TURNO-EMP:' + c), e.kod);
    await page.waitForFunction(n => (document.getElementById('station-status') || {}).textContent.includes(n), e.meno);
    await expect(page.locator('#station-status')).toContainText('✓');
    expect((await openShifts(e.id))[0].n).toBe(1);
    await sleep(3700);
  }
  const cudzi = firma('F1').zamestnanci[5];
  await page.evaluate(c => handleStationCode('TURNO-EMP:' + c), cudzi.kod);
  await sleep(2000);
  await expect(page.locator('#station-status')).not.toContainText('✓');
  expect((await openShifts(cudzi.id))[0].n).toBe(0);
  for (const bad of ['neplatny-token-123', f.qr_token]) {
    const p2 = await ctx.newPage();
    await p2.goto('./?lang=sk&stanica=' + bad);
    await p2.waitForSelector('#station-status'); await sleep(3000);
    await expect(p2.locator('#station-status')).toContainText(L.sk.stationBadStation);
    await p2.close();
  }
  await ctx.close();
});
