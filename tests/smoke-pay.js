// Dymovy test fazy 2: platobna karta, Whop checkout (bez kluca -> chyba), falosny webhook, zamknutie.
const { chromium } = require('@playwright/test');
const { start } = require('./server');
const { loadEnv, sql } = require('./lib/env');
const { createUser, deleteUsersByPrefix } = require('./lib/admin');

(async () => {
  const env = loadEnv();
  await deleteUsersByPrefix(env, 'zz-pay');
  const email = 'zz-pay@turno.test';
  const id = await createUser(env, email, 'Heslo12345');
  await sql(env, `insert into settings(owner_id) values ('${id}')`);
  await sql(env, `insert into employees(owner_id,name,access_code,hourly_rate) values ('${id}','Test Zamestnanec','987001',7)`);
  await sql(env, `update plany set whop_plan_id='plan_SMOKE10' where kluc='t10_m'`);
  const ok = (c, m) => console.log((c ? 'OK   ' : 'FAIL ') + m);

  // falosny webhook
  const fake = await fetch(env.url + '/functions/v1/whop-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'msg_fake', type: 'payment.succeeded', data: { id: 'pay_fake', variant_id: 'plan_SMOKE10', metadata: { firma_id: id } } }) });
  ok(fake.status === 401, 'falosny webhook bez podpisu -> ' + fake.status);
  const fake2 = await fetch(env.url + '/functions/v1/whop-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json',
    'webhook-id': 'msg_x', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,AAAA' }, body: '{}' });
  ok(fake2.status === 401, 'falosny webhook so zlym podpisom -> ' + fake2.status);
  const st = await sql(env, `select platne_do, (select count(*) from platby where whop_event_id in ('msg_fake','msg_x')) n from settings where owner_id='${id}'`);
  ok(st[0].platne_do === null && +st[0].n === 0, 'po falosnom webhooku sa nic nezmenilo');

  const srv = await start(4175);
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://127.0.0.1:4175/?lang=sk');
  await page.click('[data-act=landing-go][data-v=owner]');
  await page.fill('#li-email', email); await page.fill('#li-pass', 'Heslo12345');
  await page.click('[data-act=signin-owner]');
  await page.waitForSelector('nav.tabs');
  await page.click('[data-act=view][data-v=settings]');
  await page.click('[data-act=manage-sub]');
  await page.waitForSelector('[data-test=pay-card]');
  await page.selectOption('#pay-tier-sel', '10');
  const btn = page.locator('[data-act=pay-whop]');
  ok(await btn.count() === 1, 'tlacidlo Zaplatit pre plan s Whop plan_id: ' + (await btn.count() ? await btn.textContent() : '-'));
  ok(await page.locator('details.acc-det summary', { hasText: 'Iný spôsob platby' }).count() >= 1, 'bankovy prevod skryty pod "Iny sposob platby"');
  await btn.click();
  await page.waitForTimeout(2500);
  ok((await page.textContent('body')).includes('Platbu sa nepodarilo spustiť'), 'bez WHOP_API_KEY -> zrozumitelna chyba');
  await page.waitForSelector('[data-test=platby-empty], [data-test=platby-list]', { timeout: 8000 }).then(() => ok(true, 'historia platieb sa nacita'), () => ok(false, 'historia platieb'));

  // zamknutie: platne_do pred 10 dnami (cez admin – trigger dovoli len non-authenticated rolu)
  await sql(env, `update settings set platne_do = current_date - 10 where owner_id='${id}'`);
  await page.reload(); await page.waitForSelector('nav.tabs');
  ok(await page.locator('.subwarn.locked').count() === 1 && await page.locator('[data-test=pay-card]').count() >= 1, 'po vyprsani: majitel vidi paywall');
  const emp = await browser.newPage();
  await emp.goto('http://127.0.0.1:4175/?lang=sk');
  await emp.click('[data-act=landing-go][data-v=employee]');
  await emp.fill('#li-code', '987001'); await emp.click('[data-act=signin-emp]');
  await emp.waitForSelector('.subwarn', { timeout: 8000 });
  ok((await emp.textContent('.subwarn')).includes('Kontaktuj majiteľa'), 'po vyprsani: zamestnanec vidi "kontaktuj majitela"');
  const r = await fetch(env.url + '/rest/v1/rpc/emp_start_geo', { method: 'POST', headers: { apikey: env.anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_code: '987001' }) });
  ok(r.status >= 400, 'po vyprsani: server odmietne pichnutie (' + r.status + ')');
  const cnt = await sql(env, `select count(*) n from employees where owner_id='${id}'`);
  ok(+cnt[0].n === 1, 'data po vyprsani ostali (zamestnanec nezmazany)');
  console.log('pageerror:', errs.length ? errs : 'ziadne');
  await sql(env, `update plany set whop_plan_id=null where kluc='t10_m'`);
  await deleteUsersByPrefix(env, 'zz-pay');
  await browser.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
