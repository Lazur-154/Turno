// Spolocne pomocky pre Playwright testy (tests/pw). Data: tests/accounts.json zo seedu.
const fs = require('fs');
const path = require('path');
const { devices } = require('@playwright/test');
const { loadEnv, sql } = require('../lib/env');
const { q } = require('../lib/admin');

global.window = global.window || {};
require(path.join(__dirname, '..', '..', 'lang.js'));
const L = global.window.LANGS;

const env = loadEnv();
const accounts = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'accounts.json'), 'utf8'));
const firma = kod => accounts().firmy.find(f => f.kod === kod);
const ownerAcc = kod => accounts().ucty.find(u => u.typ === 'majitel' && u.firma === kod);

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitDb(query, pred, timeout = 12000) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    last = await sql(env, query);
    if (pred(last)) return last;
    await sleep(400);
  }
  throw new Error('DB stav sa nedostavil: ' + JSON.stringify(last).slice(0, 300));
}

const IPHONE = (() => { const d = { ...devices['iPhone 13'] }; delete d.defaultBrowserType; return d; })();
const ANDROID = { ...devices['Pixel 7'] };
const PC = { viewport: { width: 1366, height: 860 } };
const GEO = { lat: 48.148600, lon: 17.107700 };
const geoIn = { latitude: GEO.lat + 0.0003, longitude: GEO.lon + 0.0002, accuracy: 15 };
const geoOut = { latitude: GEO.lat + 0.02, longitude: GEO.lon, accuracy: 15 };

// Novy, izolovany prehliadac (context) pre jeden ucet.
async function newUser(browser, device = PC, extra = {}) {
  const ctx = await browser.newContext({ ...device, locale: 'sk-SK', timezoneId: 'Europe/Bratislava', ...extra });
  await ctx.addInitScript(() => {
    window.__toasts = [];
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.id === 'toast') window.__toasts.push(n.textContent); })))
      .observe(document, { childList: true, subtree: true });
  });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept().catch(() => {}));
  page.__errors = [];
  page.on('pageerror', e => page.__errors.push(e.message));
  return { ctx, page };
}

async function loginOwner(page, kod) {
  const a = ownerAcc(kod);
  await page.goto('./?lang=sk');
  await page.click('[data-act=landing-go][data-v=owner]');
  await page.fill('#li-email', a.email);
  await page.fill('#li-pass', a.heslo);
  await page.click('[data-act=signin-owner]');
  await page.waitForSelector('nav.tabs', { timeout: 20000 });
}
async function loginEmp(page, code) {
  await page.goto('./?lang=sk');
  await page.click('[data-act=landing-go][data-v=employee]');
  await page.fill('#li-code', code);
  await page.click('[data-act=signin-emp]');
  await page.waitForSelector('[data-test=my-card], main', { timeout: 20000 });
  const err = await page.$eval('.err', e => e.textContent).catch(() => '');
  if (err) throw new Error('prihlasenie zamestnanca: ' + err);
}
const toasts = page => page.evaluate(() => (window.__toasts || []).slice());
const openShifts = empId => sql(env, `select count(*)::int n from shifts where employee_id = ${q(empId)} and arrival is not null and departure is null`);
const todayBA = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Bratislava' }));
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

module.exports = { env, sql: query => sql(env, query), q, L, accounts, firma, ownerAcc, sleep, waitDb, newUser, loginOwner, loginEmp,
  toasts, openShifts, todayBA, iso, IPHONE, ANDROID, PC, GEO, geoIn, geoOut };
