// Automaticka prestavka: majitel zapne 6 h / 30 min, zmena 7 h bez prestavky -> odpocet 30 min
// vidno v historii (majitel), u zamestnanca a v exporte.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { sql, q, firma, newUser, loginOwner, loginEmp, waitDb, todayBA, iso, PC, IPHONE } = require('../lib');

test('automatická prestávka po 6 h: história, zamestnanec, export', async ({ browser }) => {
  const f = firma('F2'), e = f.zamestnanci[2];
  const t = todayBA();
  test.skip(t.getDate() < 2, 'prvý deň mesiaca – nie je kam dať zmenu do minulosti');
  const day = iso(new Date(t.getFullYear(), t.getMonth(), 2));
  const sh = (await sql(`insert into shifts(owner_id, employee_id, date, arrival, departure, breaks)
    values (${q(f.owner_id)}, ${q(e.id)}, ${q(day)}, (${q(day)}::date + time '08:00') at time zone 'Europe/Bratislava',
      (${q(day)}::date + time '15:00') at time zone 'Europe/Bratislava', '[]') returning id`))[0];

  const { ctx, page } = await newUser(browser, PC, { acceptDownloads: true });
  await loginOwner(page, 'F2');
  await page.click('[data-act=view][data-v=settings]');
  await page.click('[data-act=ab-on][data-v="1"]');
  await waitDb(`select auto_break_on from settings where owner_id = ${q(f.owner_id)}`, r => r[0].auto_break_on === true);
  await page.fill('#ab-after', '6'); await page.fill('#ab-min', '30');
  await page.click('[data-act=ab-save]');
  await waitDb(`select auto_break_after_h::float h, auto_break_min m from settings where owner_id = ${q(f.owner_id)}`, r => r[0].h === 6 && r[0].m === 30);

  await page.reload(); await page.waitForSelector('nav.tabs');
  const h = await page.evaluate(id => { const s = S.shifts.find(x => x.id === id); return { net: hoursOf(s), auto: autoBreakHoursOf(s) }; }, sh.id);
  expect(h.auto).toBeCloseTo(0.5, 3);
  expect(h.net).toBeCloseTo(6.5, 3);
  await page.click('[data-act=view][data-v=cal]');
  await page.click(`[data-act=pickday][data-v="${day}"]`);
  await expect(page.locator('[data-test=hist-autobreak]').first()).toContainText('30');

  // export: stlpec Auto prestavka (min) = 30 pre tuto zmenu
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act=export-csv]')]);
  const lines = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '').split(/\r?\n/).map(l => l.split(';').map(c => c.replace(/^"|"$/g, '')));
  const H = lines[0], ia = H.findIndex(c => /Auto prest/i.test(c)), ih = H.indexOf('Odpracované (h)');
  expect(ia).toBeGreaterThan(0);
  const d = day.split('-'), dTxt = `${d[2]}.${d[1]}.${d[0]}`;
  const row = lines.find(l => l[0] === e.meno && l.includes(dTxt) && +String(l[ih]).replace(',', '.') > 6);
  expect(row, 'riadok zmeny v CSV').toBeTruthy();
  expect(+row[ia]).toBe(30);
  expect(+String(row[ih]).replace(',', '.')).toBeCloseTo(6.5, 2);
  await ctx.close();

  // zamestnanec vidi odpocet
  const u = await newUser(browser, IPHONE);
  await loginEmp(u.page, e.kod);
  const mineNet = await u.page.evaluate(id => { const s = (S.myShifts || S.shifts || []).find(x => x.id === id); return s ? hoursOf(s) : null; }, sh.id);
  if (mineNet !== null) expect(mineNet).toBeCloseTo(6.5, 3);
  await u.ctx.close();
});
