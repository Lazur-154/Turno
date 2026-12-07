// Registracia, prihlasenie, zle heslo, reset hesla (novy ucet reg-…@turno.test, cleanup ho zmaze).
const { test, expect } = require('@playwright/test');
const { env, sql, q, L, newUser, PC, IPHONE, sleep } = require('../lib');
const { createUser, confirmTokenHash, recoveryTokenHash } = require('../../lib/admin');

for (const [nazov, device] of [['PC', PC], ['iPhone', IPHONE]]) {
  test(`registrácia → potvrdenie → prihlásenie → reset hesla (${nazov})`, async ({ browser }) => {
    const { ctx, page } = await newUser(browser, device);
    const email = `reg-${Date.now()}-${nazov.toLowerCase()}@turno.test`, pass = 'RegHeslo123';
    await page.goto('./?lang=sk');
    await page.click('[data-test=lp-try]');
    await page.fill('#su-email', email); await page.fill('#su-pass', pass); await page.fill('#su-pass2', pass);
    await page.click('[data-act=signup-owner]');
    await page.waitForFunction(t => document.querySelector('.login') && (document.querySelector('.login').textContent.includes(t) || (document.querySelector('.err') || {}).textContent), L.sk.checkEmailMsg, { timeout: 15000 });
    const ok = (await page.textContent('.login')).includes(L.sk.checkEmailMsg);
    if (!ok) await createUser(env, email, pass, { confirmed: false });   // vstavany e-mail testovacieho projektu je limitovany
    const u = await sql(`select count(*)::int n from auth.users where email = ${q(email)}`);
    expect(u[0].n).toBe(1);

    // prihlasenie pred potvrdenim
    await page.goto('./?lang=sk'); await page.click('[data-act=landing-go][data-v=owner]');
    await page.fill('#li-email', email); await page.fill('#li-pass', pass); await page.click('[data-act=signin-owner]');
    await expect(page.locator('.err')).toHaveText(L.sk.errNotConfirmed);

    // potvrdenie odkazom z e-mailu
    const h = await confirmTokenHash(env, email);
    const v = await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'signup', token_hash: h }) });
    expect(v.ok).toBeTruthy();
    await page.fill('#li-pass', pass); await page.click('[data-act=signin-owner]');
    await page.waitForSelector('nav.tabs');

    // zle heslo
    await page.click('header [data-act=signout]'); await page.waitForSelector('.landing');
    await page.click('[data-act=landing-go][data-v=owner]');
    await page.fill('#li-email', email); await page.fill('#li-pass', 'zle-heslo-1');
    await page.click('[data-act=signin-owner]');
    await expect(page.locator('.err')).toHaveText(L.sk.errBadLogin);

    // reset hesla
    await page.click('[data-act=ltab][data-v=forgot]');
    await page.fill('#fp-email', email);
    await page.click('[data-act=forgot-send]');
    await page.waitForFunction(t => document.querySelector('[data-test=forgot-sent]') || (document.querySelector('.err') || {}).textContent === t, L.sk.errTooMany);
    const rh = await recoveryTokenHash(env, email);
    const s = await (await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'recovery', token_hash: rh }) })).json();
    expect(s.access_token).toBeTruthy();
    await page.goto(`./reset-hesla/?lang=sk#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
    await page.fill('#rp-1', 'Nove-Heslo-456'); await page.fill('#rp-2', 'Nove-Heslo-456');
    await page.click('[data-act=reset-save]');
    await page.waitForSelector('nav.tabs');
    await page.click('header [data-act=signout]'); await page.waitForSelector('.landing');
    await page.click('[data-act=landing-go][data-v=owner]');
    await page.fill('#li-email', email); await page.fill('#li-pass', 'Nove-Heslo-456'); await page.click('[data-act=signin-owner]');
    await page.waitForSelector('nav.tabs');
    expect(page.__errors).toEqual([]);
    await ctx.close();
  });
}
