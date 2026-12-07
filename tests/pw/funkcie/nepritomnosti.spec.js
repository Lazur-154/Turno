// Nepritomnosti: majitel nastavi narok, zamestnanec poziada o dovolenku, majitel schvali jednym klikom
// (notifikacia v appke), zostatok sa znizi, dni su vo vykaze, v exporte aj v tlaci.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { sql, q, firma, newUser, loginOwner, loginEmp, waitDb, todayBA, iso, PC, IPHONE } = require('../lib');

// prve 3 pracovne dni (po–pi) aktualneho mesiaca
function workDays() {
  const t = todayBA(), out = [];
  for (let d = 1; out.length < 3; d++) { const x = new Date(t.getFullYear(), t.getMonth(), d); if (x.getDay() % 6) out.push(iso(x)); }
  return out;
}

test('dovolenka: žiadosť → schválenie → zostatok → výkaz, export a tlač', async ({ browser }) => {
  const f = firma('F1'), e = f.zamestnanci[3];
  const [od, , doDna] = workDays();

  // majitel nastavi rocny narok 20 dni
  const o = await newUser(browser, PC, { acceptDownloads: true });
  await loginOwner(o.page, 'F1');
  await o.page.click('[data-act=view][data-v=people]');
  const inp = o.page.locator(`input[data-act=np-narok][data-id="${e.id}"]`);
  await inp.fill('20'); await inp.press('Tab');
  await waitDb(`select dovolenka_narok::float n from employees where id = ${q(e.id)}`, r => r[0].n === 20);

  // zamestnanec poziada
  const u = await newUser(browser, IPHONE);
  await loginEmp(u.page, e.kod);
  await expect(u.page.locator('[data-test=np-my-balance]')).toContainText('20');
  await u.page.click('[data-act=np-new]');
  await u.page.selectOption('#np-typ', 'dovolenka');
  await u.page.fill('#np-od', od); await u.page.fill('#np-do', doDna);
  await u.page.fill('#np-pozn', 'Rodinná dovolenka');
  await u.page.click('[data-act=np-send]');
  const z = (await waitDb(`select id, stav from nepritomnosti where employee_id = ${q(e.id)}`, r => r.length === 1))[0];
  expect(z.stav).toBe('caka');
  await expect(u.page.locator('[data-test=np-my-row]')).toHaveCount(1);
  // prekryv -> odmietnute
  await u.page.click('[data-act=np-new]');
  await u.page.fill('#np-od', od); await u.page.fill('#np-do', od);
  await u.page.click('[data-act=np-send]');
  await u.page.waitForTimeout(1500);
  expect((await sql(`select count(*)::int n from nepritomnosti where employee_id = ${q(e.id)}`))[0].n).toBe(1);

  // majitel: notifikacia + schvalenie jednym klikom
  await o.page.reload(); await o.page.waitForSelector('nav.tabs');
  await expect(o.page.locator('[data-test=np-badge]')).toBeVisible();
  await o.page.click('[data-act=view][data-v=today]');
  await o.page.click(`[data-act=np-ok][data-id="${z.id}"]`);
  await waitDb(`select stav, vybavene_at from nepritomnosti where id = ${q(z.id)}`, r => r[0].stav === 'schvalena' && r[0].vybavene_at);

  // zostatok: 20 - 3 = 17 (majitel aj zamestnanec)
  await o.page.click('[data-act=view][data-v=people]');
  await expect(o.page.locator('[data-test=np-person]').filter({ hasText: '17' })).toHaveCount(1);
  await u.page.reload(); await u.page.waitForSelector('[data-test=np-my-balance]');
  await expect(u.page.locator('[data-test=np-my-balance]')).toContainText('17');

  // vykaz (historia)
  await o.page.click('[data-act=view][data-v=cal]');
  await expect(o.page.locator('[data-test=np-month-row]', { hasText: e.meno })).toContainText('3');
  // export
  const [dl] = await Promise.all([o.page.waitForEvent('download'), o.page.click('[data-act=export-csv]')]);
  const lines = fs.readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '').split(/\r?\n/).map(l => l.split(';').map(c => c.replace(/^"|"$/g, '')));
  const H = lines.find(l => l[0] === 'Meno' && l.includes('Dovolenka (dni)'));
  const row = lines.find(l => l[0] === e.meno && l.length === H.length);
  expect(+row[H.indexOf('Dovolenka (dni)')]).toBe(3);
  expect(lines.some(l => l[0] === 'NEPRÍTOMNOSTI (schválené)')).toBeTruthy();
  // tlac vykazu tohto zamestnanca
  await o.page.evaluate(() => { window.print = () => {}; });
  await o.page.evaluate(id => printReport(id), e.id);
  const txt = await o.page.evaluate(() => document.getElementById('print-root').innerText);
  expect(txt).toContain(e.meno);
  expect(txt).toMatch(/Dovolenka \(dni\)\s*3/);
  for (const x of [o, u]) { expect(x.page.__errors).toEqual([]); await x.ctx.close(); }
});
