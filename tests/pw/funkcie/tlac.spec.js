// Tlac vykazu: pre kazdu firmu PDF (page.pdf, A4) do test-results/vykazy/; kontrola struktury tlace.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { firma, newUser, loginOwner, PC } = require('../lib');

const OUT = path.join(__dirname, '..', '..', '..', 'test-results', 'vykazy');

for (const kod of ['F1', 'F2', 'F3']) {
  test(`tlač výkazu všetkých zamestnancov → PDF (firma ${kod})`, async ({ browser }) => {
    const f = firma(kod);
    const { ctx, page } = await newUser(browser, PC);
    await loginOwner(page, kod);
    await page.click('[data-act=view][data-v=cal]');
    await page.waitForSelector('[data-test=print-all]');
    await page.evaluate(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
    await page.click('[data-test=print-all]');
    await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });

    const info = await page.evaluate(() => {
      const pr = document.getElementById('print-root');
      const vis = el => getComputedStyle(el).display !== 'none';
      const others = [...document.body.children].filter(c => c !== pr && c.tagName !== 'SCRIPT' && vis(c)).map(c => c.id || c.tagName);
      const reps = [...pr.querySelectorAll('table')];
      const th = reps[0] ? [...reps[0].querySelectorAll('thead tr:last-child th')].map(x => x.textContent.trim()) : [];
      const bg = getComputedStyle(document.body).backgroundColor;
      const thead = reps[0] ? getComputedStyle(reps[0].querySelector('thead')).display : '';
      const tr = reps[0] && reps[0].querySelector('tbody tr') ? getComputedStyle(reps[0].querySelector('tbody tr')).breakInside : '';
      return { others, n: reps.length, th, bg, thead, tr, text: pr.innerText };
    });
    expect(info.others, 'v tlači je viditeľné aj niečo iné').toEqual([]);
    expect(info.n).toBeGreaterThanOrEqual(1);
    expect(info.th.map(x => x.replace(/ (.*)/, ''))).toEqual(['Dátum', 'Príchod', 'Odchod', 'Prestávka', 'Odpracované', 'Zákazka', 'Poznámka']);
    expect(info.thead).toBe('table-header-group');
    expect(info.tr).toBe('avoid');
    expect(info.bg).toMatch(/rgb\(255, 255, 255\)|rgba\(0, 0, 0, 0\)/);
    for (const z of f.zamestnanci.slice(0, 2)) expect(info.text).toContain(z.meno);
    for (const w of ['Hodiny spolu', 'Dovolenka', 'Lekár', 'PN']) expect(info.text).toContain(w);

    fs.mkdirSync(OUT, { recursive: true });
    const file = path.join(OUT, `vykaz-${kod}.pdf`);
    await page.pdf({ path: file, format: 'A4', preferCSSPageSize: true, printBackground: true });
    expect(fs.statSync(file).size).toBeGreaterThan(5000);
    await test.info().attach(`vykaz-${kod}.pdf`, { path: file, contentType: 'application/pdf' });
    await ctx.close();
  });
}
