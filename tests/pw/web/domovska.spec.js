// Domovska stranka: presne texty, tlacidla, mobil aj PC (bezi v projektoch pc / iphone / android).
const { test, expect } = require('@playwright/test');
const { L } = require('../lib');

const SK = L.sk;
test.describe('domovská stránka', () => {
  test.beforeEach(async ({ page }) => { await page.goto('./?lang=sk'); await page.waitForSelector('[data-test=lp-title]'); });

  test('texty sedia presne so zadaním', async ({ page }) => {
    await expect(page).toHaveTitle(/^Turno — Koniec papierovej dochádzky/);
    await expect(page.locator('meta[name=description]')).toHaveAttribute('content', /dochádzku a počítanie odpracovaných hodín/);
    await expect(page.locator('[data-test=lp-title]')).toHaveText('Koniec papierovej dochádzky');
    await expect(page.locator('[data-test=lp-sub]')).toHaveText('Turno je jednoduchá evidencia hodín pre malé prevádzky. Zamestnanci sa odkliknú v mobile, ty vidíš, kto je v práci, a na konci mesiaca máš výplaty spočítané bez počítania na papieri.');
    await expect(page.locator('[data-test=lp-try]')).toHaveText('Vyskúšať Turno');
    await expect(page.locator('[data-test=lp-how-btn]')).toHaveText('Ako to funguje');
    const how = page.locator('[data-test=lp-how] li');
    await expect(how).toHaveText([
      'Pridáš zamestnancov a každému nastavíš rolu a hodinovku.',
      'Zamestnanci sa odkliknú pri príchode a odchode, alebo ich odklikneš ty. Zapíšu sa aj prestávky.',
      'Na konci mesiaca vidíš celkovú sumu aj sumu pre každého zvlášť.']);
    await expect(page.locator('[data-test=lp-features] h2')).toHaveText('Čo Turno vie');
    await expect(page.locator('[data-test=lp-features] li')).toHaveText([
      'Rola a hodinová mzda pre každého zamestnanca', 'Príchod a odchod, od kedy do kedy bol v práci', 'Prestávky',
      'Automatický výpočet výplaty za mesiac, celkovo aj pre každého zvlášť', 'Všetko v jednom mobile, bez papiera']);
    await expect(page.locator('[data-test=lp-who] h2')).toHaveText('Pre koho je Turno');
    await expect(page.locator('[data-test=lp-who] p')).toHaveText('Pre malé prevádzky, kde sa pracuje na hodiny. Reštaurácie a kaviarne, remeslá, autoservisy, upratovanie, sklady a ďalšie.');
    await expect(page.locator('[data-test=lp-why] h2')).toHaveText('Prečo nie papier');
    await expect(page.locator('[data-test=lp-why] p')).toHaveText('Papier sa stratí, nedá sa v ňom vyznať a na konci mesiaca to musíš všetko prepočítavať. V Turne máš všetko na jednom mieste a hneď vidíš, koľko máš vyplatiť.');
    await expect(page.locator('[data-test=lp-end] h2')).toHaveText('Zabudni na papier. Začni evidovať hodiny v Turne.');
    await expect(page.locator('[data-test=lp-try-end]')).toHaveText('Vyskúšať Turno');
    // cennik je v samostatnej sekcii, s DPH aj bez DPH
    await expect(page.locator('[data-test=lp-pricing]')).toContainText('bez DPH');
  });

  test('„Ako to funguje“ plynulo zroluje na sekciu 2', async ({ page }) => {
    await page.click('[data-test=lp-how-btn]');
    await expect.poll(async () => page.evaluate(() => Math.round(document.getElementById('ako-to-funguje').getBoundingClientRect().top))).toBeLessThan(40);
  });

  for (const sel of ['lp-try', 'lp-try-end']) {
    test(`„Vyskúšať Turno“ (${sel}) vedie na registráciu firmy`, async ({ page }) => {
      await page.click(`[data-test=${sel}]`);
      await expect(page.locator('#su-email')).toBeVisible();
    });
  }

  test('prihlásenie a vstup zamestnanca ostali dostupné', async ({ page }) => {
    await page.click('[data-act=landing-go][data-v=owner]');
    await expect(page.locator('#li-email')).toBeVisible();
    await page.goto('./?lang=sk');
    await page.click('[data-act=landing-go][data-v=employee]');
    await expect(page.locator('#li-code')).toBeVisible();
  });

  test('rozloženie: bez vodorovného pretečenia, tlačidlá ≥ 44 px', async ({ page }) => {
    const r = await page.evaluate(() => ({
      over: document.documentElement.scrollWidth - innerWidth,
      small: [...document.querySelectorAll('.landing button, .landing a.btn, .landing select')]
        .filter(b => b.offsetParent && b.getBoundingClientRect().height < 43.5).map(b => b.textContent.trim().slice(0, 30)),
    }));
    expect(r.over).toBeLessThanOrEqual(0);
    expect(r.small).toEqual([]);
  });

  test('preklad EN a DE', async ({ page }) => {
    for (const lg of ['en', 'de']) {
      await page.goto('./?lang=' + lg);
      await expect(page.locator('[data-test=lp-title]')).toHaveText(L[lg].lpTitle);
      await expect(page.locator('[data-test=lp-try]')).toHaveText(L[lg].lpTry);
    }
  });
});
