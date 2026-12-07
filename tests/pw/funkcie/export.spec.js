// Export pre uctovnicku (CSV) musi sediet s vykazom v appke (Historia -> Spolu za mesiac).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { firma, newUser, loginOwner, PC } = require('../lib');

const parseNum = s => +String(s || '').replace(/\s/g, '').replace(',', '.');
function summary(csv) {
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).map(l => l.split(';').map(c => c.replace(/^"|"$/g, '').replace(/""/g, '"')));
  const hi = lines.findIndex(l => l[0] === 'Meno' && l.includes('Odpracované (h)') && l.includes('Suma (€)') && !l.includes('Dátum'));
  expect(hi, 'v CSV chýba súhrn za mesiac').toBeGreaterThan(0);
  const H = lines[hi], ih = H.indexOf('Odpracované (h)'), ic = H.indexOf('Suma (€)');
  const rows = {}; let spolu = null;
  for (const l of lines.slice(hi + 1)) {
    if (!l[0]) break;
    if (l[0] === 'Spolu') { spolu = { h: parseNum(l[ih]), c: parseNum(l[ic]) }; break; }
    rows[l[0]] = { h: parseNum(l[ih]), c: parseNum(l[ic]) };
  }
  return { rows, spolu, lines };
}

for (const kod of ['F1', 'F2', 'F3']) {
  test(`export CSV sedí s výkazom – firma ${kod}`, async ({ browser }) => {
    const f = firma(kod);
    const { ctx, page } = await newUser(browser, PC, { acceptDownloads: true });
    await loginOwner(page, kod);
    await page.click('[data-act=view][data-v=cal]');
    await page.waitForSelector('[data-test=mt-row]');
    const ui = await page.$$eval('[data-test=mt-row]', rs => rs.map(r => ({ emp: r.dataset.emp, h: +r.dataset.h, c: +r.dataset.c })));
    const sum = await page.$eval('[data-test=mt-sum]', r => ({ h: +r.dataset.h, c: +r.dataset.c }));
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act=export-csv]')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    const s = summary(csv);
    const names = Object.fromEntries(f.zamestnanci.map(z => [z.id, z.meno]));
    for (const r of ui) {
      const n = names[r.emp];
      if (!n) continue;           // zamestnanec pridany inym testom
      expect(s.rows[n], `v CSV chýba ${n}`).toBeTruthy();
      expect(Math.abs(s.rows[n].h - r.h)).toBeLessThan(0.011);
      expect(Math.abs(s.rows[n].c - r.c)).toBeLessThan(0.011);
    }
    expect(s.spolu).toBeTruthy();
    expect(Math.abs(s.spolu.h - sum.h)).toBeLessThan(0.02);
    expect(Math.abs(s.spolu.c - sum.c)).toBeLessThan(0.02);
    expect(page.__errors).toEqual([]);
    await ctx.close();
  });
}
module.exports = { summary };
