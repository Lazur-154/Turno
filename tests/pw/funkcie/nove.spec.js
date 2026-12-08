// Nove veci 12/2026: hromadne vyplatenie, zapamatany jazyk, cennik s DPH, animovane demo, Google tlacidlo.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const { env, sql, q, newUser, PC, IPHONE, iso, todayBA, sleep } = require('../lib');
const { createUser, deleteUsersByPrefix } = require('../../lib/admin');

test('hromadné vyplatenie: všetkým naraz, výber ľudí, označiť/zrušiť všetky dni', async ({ browser }) => {
  await deleteUsersByPrefix(env, 'zz-vyp');
  const pass = 'Vy-' + crypto.randomBytes(5).toString('hex');
  const owner = await createUser(env, 'zz-vyp@turno.test', pass);
  await sql(`insert into settings(owner_id, punch_mode) values (${q(owner)}, 'owner')`);
  await sql(`update settings set people_limit = 10, platne_do = current_date + 30, predplatne_stav = 'aktivne' where owner_id = ${q(owner)}`);
  const emps = [];
  for (const [meno, sadzba] of [['Vyp Adam', 10], ['Vyp Beáta', 8], ['Vyp Cyril', 12]]) {
    const r = await sql(`insert into employees(owner_id, name, access_code, hourly_rate) values (${q(owner)}, ${q(meno)}, ${q(String(700000 + crypto.randomInt(99999)))}, ${sadzba}) returning id`);
    emps.push({ id: r[0].id, meno, sadzba });
  }
  // kazdy 2 dokoncene 8 h zmeny (minuly tyzden)
  const d0 = todayBA(); d0.setDate(d0.getDate() - 7);
  for (const e of emps) for (let k = 0; k < 2; k++) {
    const d = new Date(d0); d.setDate(d.getDate() + k); const day = iso(d);
    await sql(`insert into shifts(owner_id, employee_id, date, arrival, departure, breaks) values (${q(owner)}, ${q(e.id)}, ${q(day)}, ${q(day + 'T08:00:00+01:00')}, ${q(day + 'T16:00:00+01:00')}, '[]')`);
  }
  const { page } = await newUser(browser, PC);
  await page.goto('./?lang=sk');
  await page.click('[data-act=landing-go][data-v=owner]');
  await page.fill('#li-email', 'zz-vyp@turno.test'); await page.fill('#li-pass', pass);
  await page.click('[data-act=signin-owner]');
  await page.waitForSelector('nav.tabs');
  await page.click('[data-act=view][data-v=people]');

  // 1) jednotlivec: zrusit vsetky dni -> suma 0, oznacit vsetky -> 160 €
  await page.click(`[data-act=pay-open][data-id="${emps[0].id}"]`);
  await page.click('[data-act=pay-check-all][data-v="0"]');
  await expect(page.locator('#pay-total-amt')).toHaveText(/0,00/);
  await page.click('[data-act=pay-check-all][data-v="1"]');
  await expect(page.locator('#pay-total-amt')).toHaveText(/160,00/);
  await page.click('[data-act=close] >> nth=0');

  // 2) hromadne: odznac Cyrila, vyplat Adama a Beatu
  await page.click('[data-act=pay-bulk]');
  await expect(page.locator('[data-test=pay-bulk-row]')).toHaveCount(3);
  await expect(page.locator('#pay-bulk-amt')).toHaveText(/480,00/);   // 160 + 128 + 192
  await page.uncheck(`#pay-bulk-list [data-emp="${emps[2].id}"]`);
  await expect(page.locator('#pay-bulk-amt')).toHaveText(/288,00/);
  await page.click('[data-act=pay-bulk-confirm]');
  await expect.poll(async () => (await sql(`select amount::float a, jsonb_array_length(dates) n from payments where owner_id = ${q(owner)} order by amount`)).map(p => [p.a, p.n]))
    .toEqual([[128, 2], [160, 2]]);

  // 3) zvysok: "Vyplatit viacerym" ponukne uz len Cyrila
  await page.click('[data-act=pay-bulk]');
  await expect(page.locator('[data-test=pay-bulk-row]')).toHaveCount(1);
  await page.click('[data-act=pay-bulk-confirm]');
  await expect.poll(async () => (await sql(`select count(*)::int n from payments where owner_id = ${q(owner)}`))[0].n).toBe(3);
  // vsetko vyplatene -> tlacidlo zmizne
  await expect(page.locator('[data-act=pay-bulk]')).toHaveCount(0);
  expect(page.__errors).toEqual([]);
  await deleteUsersByPrefix(env, 'zz-vyp');
});

test('jazyk: zvolená slovenčina ostane aj pri anglickom prehliadači', async ({ browser }) => {
  const { page } = await newUser(browser, IPHONE, { locale: 'en-US' });
  await page.goto('./');
  await expect(page.locator('[data-test=lp-try]')).toHaveText(/Try Turno/i);
  await page.selectOption('#lang-landing', 'sk');
  await expect(page.locator('[data-test=lp-try]')).toHaveText(/Vyskúšať/i);
  await page.goto('./');                       // bez ?lang= (napr. navrat z Google/platby)
  await expect(page.locator('[data-test=lp-try]')).toHaveText(/Vyskúšať/i);
  await page.reload();
  await expect(page.locator('[data-test=lp-try]')).toHaveText(/Vyskúšať/i);
});

test('domovská stránka: cenník s DPH aj bez DPH, demo sa prehráva, SEO údaje', async ({ browser }) => {
  const { page } = await newUser(browser, PC);
  await page.goto('./?lang=sk');
  const cen = page.locator('[data-test=lp-pricing]');
  await expect(cen).toContainText('7,38 €');     // 6 € + 23 %
  await expect(cen).toContainText('6,00 € bez DPH');
  await expect(cen).toContainText('Zdarma');
  await expect(page.locator('[data-test=lp-all] .lp-card')).toHaveCount(14);
  await expect(page.locator('[data-test=lp-plan]')).toBeVisible();
  await expect(page.locator('[data-test=lp-faq] details')).toHaveCount(8);
  // demo: po ~5 s je aktivna dalsia scena
  await expect(page.locator('.lpd-scene.on')).toHaveAttribute('data-scene', '0');
  await expect(page.locator('.lpd-scene.on')).toHaveAttribute('data-scene', '1', { timeout: 8000 });
  await page.click('[data-act=lpd-go][data-v="5"]');
  await expect(page.locator('.lpd-scene.on')).toHaveAttribute('data-scene', '5');
  // Google tlacidlo len ked je Google v Supabase zapnuty (na teste nie je)
  await page.click('[data-act=landing-go][data-v=owner]');
  await sleep(800);
  await expect(page.locator('[data-act=signin-google]')).toHaveCount(0);
  // SEO: JSON-LD a llms.txt
  const ld = await page.$$eval('script[type="application/ld+json"]', s => s.map(x => JSON.parse(x.textContent)['@type']));
  expect(ld).toEqual(['SoftwareApplication', 'FAQPage']);
  const llms = await page.request.get('./llms.txt');
  expect(await llms.text()).toContain('Turno');
  expect(page.__errors).toEqual([]);
});

test('vlastník vidí cenu plánu s DPH v Nastaveniach / cenníku', async ({ browser }) => {
  const { loginOwner } = require('../lib');
  const { page } = await newUser(browser, PC);
  await loginOwner(page, 'F1');
  await page.click('[data-act=view][data-v=settings]');
  await page.click('[data-act=show-pricing] >> nth=0');
  await expect(page.locator('.plan-tier-list')).toContainText('s DPH');
  await expect(page.locator('.plan-tier-list')).toContainText('bez DPH');
});

test('právne stránky: odkazy v päte a na prihlásení, /ochrana-sukromia a /podmienky fungujú', async ({ browser }) => {
  const { page } = await newUser(browser, IPHONE);
  await page.goto('./?lang=sk');
  const foot = page.locator('[data-test=lp-footer]');
  await expect(foot.locator('[data-test=link-privacy]')).toHaveText('Ochrana súkromia');
  await expect(foot.locator('[data-test=link-terms]')).toHaveText('Podmienky používania');
  await page.click('[data-act=landing-go][data-v=owner]');
  await expect(page.locator('.login [data-test=link-privacy]')).toBeVisible();
  await page.click('.login [data-test=link-privacy]');
  await expect(page).toHaveURL(/\/ochrana-sukromia$/);
  await expect(page.locator('h1')).toHaveText('Ochrana osobných údajov');
  for (const s of ['Filip Lazúr', 'Supabase', 'Európskej únii', 'len tvoje meno a e-mailovú adresu', 'na výmaz', 'nepredávame']) {
    await expect(page.locator('body')).toContainText(s);
  }
  await page.click('footer a[href="/podmienky"]');
  await expect(page).toHaveURL(/\/podmienky$/);
  await expect(page.locator('h1')).toHaveText('Podmienky používania');
  await page.click('a.back');
  await expect(page.locator('[data-test=lp-title]')).toBeVisible();
  // anglicky jazyk -> preklad odkazov
  await page.goto('./?lang=en');
  await expect(page.locator('[data-test=lp-footer] [data-test=link-privacy]')).toHaveText('Privacy policy');
});
