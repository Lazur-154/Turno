// Rychly dymovy test fazy 1 (prihlasenie, zle heslo, zabudnute heslo, reset, ucet).
const { chromium } = require('@playwright/test');
const { start } = require('./server');
const { loadEnv } = require('./lib/env');
const { createUser, deleteUsersByPrefix, recoveryTokenHash } = require('./lib/admin');

(async () => {
  const env = loadEnv();
  await deleteUsersByPrefix(env, 'zz-smoke');
  const email = 'zz-smoke@turno.test';
  await createUser(env, email, 'Heslo12345');
  const srv = await start(4174);
  const base = 'http://127.0.0.1:4174/';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  const ok = (c, m) => console.log((c ? 'OK   ' : 'FAIL ') + m);

  await page.goto(base + '?lang=sk');
  await page.click('[data-act=landing-go][data-v=owner]');
  await page.fill('#li-email', email); await page.fill('#li-pass', 'zle-heslo');
  await page.click('[data-act=signin-owner]');
  await page.waitForTimeout(1500);
  ok((await page.textContent('.err')).includes('Nesprávny e-mail alebo heslo'), 'zle heslo -> SK hlaska');

  await page.click('[data-act=ltab][data-v=forgot]');
  await page.fill('#fp-email', 'neexistuje-' + Date.now() + '@turno.test');
  await page.click('[data-act=forgot-send]');
  await page.waitForSelector('[data-test=forgot-sent]', { timeout: 8000 }).then(() => ok(true, 'zabudnute heslo: stav odoslane aj pre neexistujuci ucet'), () => ok(false, 'zabudnute heslo: stav odoslane'));

  // reset cez token (ako odkaz v e-maili)
  const h = await recoveryTokenHash(env, email);
  const v = await fetch(env.url + '/auth/v1/verify', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'recovery', token_hash: h }) });
  const sess = await v.json();
  await page.goto(base + `reset-hesla/?lang=sk#access_token=${sess.access_token}&refresh_token=${sess.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
  await page.waitForSelector('#rp-1', { timeout: 10000 }).then(() => ok(true, 'reset: formular na nove heslo'), () => ok(false, 'reset: formular'));
  await page.fill('#rp-1', 'NoveHeslo123'); await page.fill('#rp-2', 'Ine');
  await page.click('[data-act=reset-save]');
  ok((await page.textContent('.err')).length > 3, 'reset: nezhodne hesla -> chyba');
  await page.fill('#rp-1', 'NoveHeslo123'); await page.fill('#rp-2', 'NoveHeslo123');
  await page.click('[data-act=reset-save]');
  await page.waitForSelector('nav.tabs', { timeout: 10000 }).then(() => ok(true, 'reset: ulozene, som v appke'), () => ok(false, 'reset: do appky'));

  // ucet v nastaveniach
  await page.click('[data-act=view][data-v=settings]');
  ok((await page.textContent('[data-test=acc-email]')).includes(email), 'nastavenia: e-mail uctu');
  // odhlasenie a prihlasenie novym heslom
  await page.click('#acc-panel [data-act=signout]');
  await page.click('[data-act=landing-go][data-v=owner]');
  await page.fill('#li-email', email); await page.fill('#li-pass', 'NoveHeslo123');
  await page.click('[data-act=signin-owner]');
  await page.waitForSelector('nav.tabs', { timeout: 10000 }).then(() => ok(true, 'prihlasenie novym heslom'), () => ok(false, 'prihlasenie novym heslom'));
  // refresh = ostava prihlaseny
  await page.reload(); await page.waitForSelector('nav.tabs', { timeout: 10000 }).then(() => ok(true, 'po refreshi ostava prihlaseny'), () => ok(false, 'refresh odhlasil'));
  // zmazanie uctu
  await page.click('[data-act=view][data-v=settings]');
  await page.click('[data-act=acc-delete-open]');
  await page.fill('#acc-del-email', 'zly@x.sk'); await page.click('[data-act=acc-delete-confirm]');
  await page.fill('#acc-del-email', email); await page.click('[data-act=acc-delete-confirm]');
  await page.waitForSelector('.landing', { timeout: 10000 }).then(() => ok(true, 'zmazanie uctu -> uvodna stranka'), () => ok(false, 'zmazanie uctu'));
  console.log('konzola:', errs.length ? errs : 'bez chyb');
  await browser.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
