// Kontrola mobilu: sirka 360 px – nic nesmie pretekat, klikatelne prvky min. 44 px.
// Pouzitie: node tests/layout-check.js   (vytvori si docasnu firmu v turno-test a potom ju zmaze)
const { chromium } = require('@playwright/test');
const { start } = require('./server');
const { loadEnv, sql } = require('./lib/env');
const { createUser, deleteUsersByPrefix } = require('./lib/admin');

async function audit(page, label) {
  return page.evaluate((label) => {
    const out = { label, overflow: 0, small: [] };
    const W = window.innerWidth;
    out.overflow = Math.max(0, document.documentElement.scrollWidth - W);
    const offenders = [];
    document.querySelectorAll('body *').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > W + 1 && getComputedStyle(el).position !== 'fixed') {
        // len ak nie je vo vnutri scrollovatelneho kontajnera (tabulky maju overflow-x:auto)
        let p = el.parentElement, scrollable = false;
        while (p) { const ox = getComputedStyle(p).overflowX; if (ox === 'auto' || ox === 'scroll') { scrollable = true; break; } p = p.parentElement; }
        if (!scrollable) offenders.push((el.className || el.tagName) + ' ' + Math.round(r.right));
      }
    });
    out.wide = [...new Set(offenders)].slice(0, 8);
    document.querySelectorAll('button, a.btn, select, input:not([type=checkbox]):not([type=radio]), .linkish, [data-act]').forEach(el => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (!r.width || st.visibility === 'hidden' || st.display === 'none') return;
      if (el.closest('.cal')) return; // bunky kalendara: mriezka 7 stlpcov, vyska >= 44 kontrolujeme zvlast
      if (r.height < 43.5) out.small.push(`${el.tagName.toLowerCase()}[${el.dataset.act || el.id || el.className}] ${Math.round(r.width)}x${Math.round(r.height)}`);
    });
    out.small = [...new Set(out.small)];
    return out;
  }, label);
}

(async () => {
  const env = loadEnv();
  await deleteUsersByPrefix(env, 'zz-layout');
  const id = await createUser(env, 'zz-layout@turno.test', 'Heslo12345');
  await sql(env, `insert into settings(owner_id, punch_mode, people_limit) values ('${id}', 'self', 3)`);
  await sql(env, `insert into roly(owner_id,nazov,sadzba) values ('${id}','Kuchár',8.5)`);
  await sql(env, `insert into employees(owner_id,name,access_code,hourly_rate) values ('${id}','Martina Kollárová-Dlhé Priezvisko','777001',7),('${id}','Peter Hudák','777002',8)`);
  await sql(env, `insert into shifts(owner_id,employee_id,date,plan_start,plan_end,arrival,departure) select '${id}', id, current_date, '08:00','16:00', now()-interval '3 hours', null from employees where access_code='777001'`);
  await sql(env, `insert into notes(owner_id,title,details,price) values ('${id}','Múka 25 kg veľmi dlhý názov položky','pre pekáreň, objednať do stredy',18.5)`);
  const srv = await start(4176);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const res = [];
  const base = 'http://127.0.0.1:4176/?lang=sk';
  await page.goto(base); res.push(await audit(page, 'landing'));
  await page.click('[data-act=landing-go][data-v=owner]'); res.push(await audit(page, 'login'));
  await page.fill('#li-email', 'zz-layout@turno.test'); await page.fill('#li-pass', 'Heslo12345');
  await page.click('[data-act=signin-owner]'); await page.waitForSelector('nav.tabs');
  for (const v of ['today', 'plan', 'cal', 'notes', 'people', 'settings']) {
    await page.click(`[data-act=view][data-v=${v}]`); await page.waitForTimeout(250);
    res.push(await audit(page, 'owner:' + v));
  }
  await page.click('[data-act=manage-sub]'); await page.waitForTimeout(300); res.push(await audit(page, 'modal:predplatne'));
  await page.click('.sheet [data-act=close]');
  await page.click('[data-act=view][data-v=people]'); await page.click('[data-act=new-person]'); res.push(await audit(page, 'modal:novy-clovek'));
  const ctx2 = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const emp = await ctx2.newPage();
  await emp.goto(base); await emp.click('[data-act=landing-go][data-v=employee]');
  await emp.fill('#li-code', '777001'); await emp.click('[data-act=signin-emp]'); await emp.waitForSelector('[data-test=my-card]');
  res.push(await audit(emp, 'zamestnanec'));
  let bad = 0;
  for (const r of res) {
    const okW = r.overflow === 0 && !r.wide.length;
    if (!okW || r.small.length) bad++;
    console.log(`${okW && !r.small.length ? 'OK  ' : 'POZOR'} ${r.label}: pretecenie ${r.overflow}px${r.wide.length ? ' ' + JSON.stringify(r.wide) : ''}${r.small.length ? ' | male prvky: ' + r.small.join(', ') : ''}`);
  }
  await browser.close(); srv.close();
  await deleteUsersByPrefix(env, 'zz-layout');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
