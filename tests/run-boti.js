// npm run test:boti  – 20 botov naraz (3 majitelia + 17 zamestnancov), stanica, bezpecnost, auth.
// Volby:  --vlny        max. 10 paralelne v 2 vlnach (slabsi pocitac)
//         --kolo=N      oznacenie kola opravy v reporte
//         --headed      vidiet prehliadace
//         --nechaj-data nemazat testovacie data na konci
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('@playwright/test');
const { start } = require('./server');
const { loadEnv } = require('./lib/env');
const { seed } = require('./seed');
const { cleanup } = require('./cleanup');
const { Bot, barrier, OUT, SLOW_MS } = require('./boti/bot');
const S = require('./boti/scenare');
const { security, bruteForce } = require('./boti/bezpecnost');

const args = process.argv.slice(2);
const WAVES = args.includes('--vlny');
const KOLO = (args.find(a => a.startsWith('--kolo=')) || '--kolo=1').split('=')[1];
const PORT = 4180;

const MOBILY = [{ ...devices['iPhone 13'], __name: 'iPhone 13' }, { ...devices['Pixel 7'], __name: 'Pixel 7' }];

(async () => {
  const t0 = Date.now();
  const env = loadEnv();
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  console.log('▶ seed testovacich dat (turno-test)…');
  const all = await seed();
  all.geoIn = { latitude: all.geo.lat + 0.0003, longitude: all.geo.lon + 0.0002, accuracy: 15 };
  const geoOut = { latitude: all.geo.lat + 0.02, longitude: all.geo.lon, accuracy: 15 };
  const srv = await start(PORT);
  const base = `http://127.0.0.1:${PORT}/`;
  const browser = await chromium.launch({
    headless: !args.includes('--headed'),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  const results = [];
  const bots = [];
  let mob = 0;
  const mk = (name, role, account, opts = {}) => {
    const device = opts.mobile ? MOBILY[(mob++) % 2] : null;
    const b = new Bot(browser, { name, role, account, device, results, base, geo: opts.geo });
    bots.push(b); return b;
  };

  // 20 uctov: polovica mobil, polovica desktop
  const plan = [];
  let i = 0;
  for (const f of all.firmy) {
    const acc = all.ucty.find(u => u.typ === 'majitel' && u.firma === f.kod);
    plan.push({ bot: mk(`${f.kod}-majitel`, 'majiteľ', acc.email, { mobile: f.kod === 'F2' }), run: (b, sync) => S.owner(b, env, f, all, sync) });
    f.zamestnanci.forEach((e, idx) => {
      const mobile = (i++ % 2) === 0;
      const geo = f.kod === 'F2' ? (idx === 5 ? geoOut : all.geoIn) : null;
      const b = mk(`${f.kod}-zam${idx + 1}`, 'zamestnanec', e.kod, { mobile, geo });
      if (f.kod === 'F1') plan.push({ bot: b, run: (b, sync) => S.empF1(b, env, f, e, sync) });
      if (f.kod === 'F2') plan.push({ bot: b, run: (b, sync) => S.empF2(b, env, f, e, idx, sync, all) });
      if (f.kod === 'F3') plan.push({ bot: b, run: (b, sync) => S.empF3(b, env, f, e, sync) });
    });
  }
  console.log(`▶ ${plan.length} botov (${plan.filter(p => p.bot.device).length} mobil / ${plan.filter(p => !p.bot.device).length} desktop)` + (WAVES ? ', 2 vlny po 10' : ', vsetci naraz'));

  const groups = WAVES ? [plan.slice(0, 10), plan.slice(10)] : [plan];
  for (const g of groups) {
    const f2count = g.filter(p => p.bot.name.startsWith('F2-zam')).length;
    const sync = { login: barrier(g.length), f2start: barrier(f2count || 1) };
    await Promise.all(g.map(p => p.bot.init()));
    await Promise.all(g.map(async p => {
      try { await p.run(p.bot, sync); }
      catch (e) { results.push({ bot: p.bot.name, role: p.bot.role, account: p.bot.account, name: 'scenár spadol', where: '-', sev: 'VYSOKÁ', ok: false, ms: 0, detail: e.message.slice(0, 300), repro: '' }); }
      finally {
        // ak bot skoncil skor (chyba), bariera nesmie zablokovat ostatnych
        sync.login(); if (p.bot.name.startsWith('F2-zam')) sync.f2start();
      }
    }));
  }

  console.log('▶ stanica, bezpecnost, registracia…');
  const st = mk('F3-stanica', 'stanica (zariadenie)', 'token stanice', { mobile: true });
  const sec = mk('API-bezpecnost', 'útočník (API)', 'anon / tokeny');
  const au = mk('Auth-registracia', 'nový používateľ', 'reg-…@turno.test');
  await Promise.all([st.init(), au.init()]);
  sec.page = null;
  await Promise.all([
    S.station(st, env, all.firmy[2], all).catch(e => results.push({ bot: st.name, name: 'scenár spadol', where: 'Stanica', sev: 'VYSOKÁ', ok: false, ms: 0, detail: e.message })),
    S.authFlow(au, env).catch(e => results.push({ bot: au.name, name: 'scenár spadol', where: 'Auth', sev: 'VYSOKÁ', ok: false, ms: 0, detail: e.message })),
    (async () => { sec.ctx = null; await security(sec, env, all); })().catch(e => results.push({ bot: sec.name, name: 'scenár spadol', where: 'API', sev: 'KRITICKÁ', ok: false, ms: 0, detail: e.message })),
  ]);
  await bruteForce(sec, env);

  // ---------------- vyhodnotenie ----------------
  const noise = [];
  for (const b of bots) {
    for (const c of b.console.filter(c => !c.expected)) noise.push({ bot: b.name, role: b.role, account: b.account, kind: 'konzola', text: c.text, at: c.at });
    for (const n of b.network.filter(n => !n.expected)) noise.push({ bot: b.name, role: b.role, account: b.account, kind: 'sieť ' + n.status, text: n.url, at: n.at, status: n.status });
  }
  await Promise.all(bots.filter(b => b.ctx).map(b => b.close()));
  await browser.close(); srv.close();
  if (!args.includes('--nechaj-data')) await cleanup(env, { quiet: true });

  const report = buildReport(results, noise, { kolo: KOLO, trvanie: Math.round((Date.now() - t0) / 1000), vlny: WAVES, botov: plan.length });
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ results, noise }, null, 2));
  fs.writeFileSync(path.join(__dirname, '..', 'BUGS.md'), report.md);
  console.log(`\n■ kolo ${KOLO}: ${report.pass}/${report.total} kontrol OK, zlyhalo ${report.fail} (krit. ${report.bySev['KRITICKÁ']}, vys. ${report.bySev['VYSOKÁ']}), čas ${report.trvanie}s → BUGS.md`);
  process.exit(report.bySev['KRITICKÁ'] + report.bySev['VYSOKÁ'] > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

// ------------------------------------------------------------------ report
const SEV_ORDER = { 'KRITICKÁ': 0, 'VYSOKÁ': 1, 'STREDNÁ': 2, 'NÍZKA': 3 };
function buildReport(results, noise, meta) {
  const total = results.length, fails = results.filter(r => !r.ok), pass = total - fails.length;
  const bugs = fails.map(r => ({ sev: r.sev, who: `${r.role}, ${r.bot} (${r.account})${r.device && r.device !== 'desktop' ? ' · ' + r.device : ''}`, where: r.where,
    what: `${r.name}: ${r.detail}`, repro: r.repro || '—', shot: r.screenshot ? `[png](${r.screenshot})` : '—' }));
  // sum: necakane 4xx/5xx a chyby konzoly (zoskupene)
  const grp = {};
  for (const n of noise) {
    const key = n.kind + ' ' + n.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '…').replace(/\?.*$/, '');
    (grp[key] = grp[key] || { ...n, count: 0, bots: new Set() }).count++;
    grp[key].bots.add(n.bot);
  }
  for (const g of Object.values(grp)) {
    const sev = /PAGEERROR/.test(g.text) || g.status >= 500 ? 'VYSOKÁ' : 'STREDNÁ';
    bugs.push({ sev, who: [...g.bots].slice(0, 4).join(', ') + (g.bots.size > 4 ? ` +${g.bots.size - 4}` : ''), where: g.at || '—',
      what: `${g.kind}: ${g.text} (${g.count}×)`, repro: 'Spustiť scenár bota (krok „' + (g.at || '?') + '“)', shot: '—' });
  }
  bugs.sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev]);
  const bySev = { 'KRITICKÁ': 0, 'VYSOKÁ': 0, 'STREDNÁ': 0, 'NÍZKA': 0 };
  bugs.forEach(b => bySev[b.sev]++);

  // casy
  const timed = results.filter(r => r.ms > 0);
  const avg = a => a.length ? Math.round(a.reduce((x, r) => x + r.ms, 0) / a.length) : 0;
  const cat = (re) => timed.filter(r => re.test(r.name));
  const slow = timed.filter(r => r.slow && !/plán zmien|poznámky|výpadok|2 zariadeniach|zabudnuté|registrácia|potvrdenie|preklik|pípnutie|stanica|platobný|hromadné|hodiny|zmazanie účtu|úprava času|vrátenie|pridanie|zmena sadzby|GPS|jazyka/.test(r.name));
  const esc = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

  let md = `# BUGS – výsledky testovania botmi\n\n`;
  md += `Kolo **${meta.kolo}** · ${new Date().toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' })} · ${meta.botov} botov ${meta.vlny ? 'v 2 vlnách po 10' : '**naraz** (20 paralelných prehliadačov)'} + stanica + API útočník + registrácia · trvanie ${meta.trvanie} s · prostredie: Supabase **turno-test**, lokálny server\n\n`;
  md += `## Súhrn\n\n| | |\n|---|---|\n| Kontroly spolu | **${total}** |\n| Prešlo | **${pass}** |\n| Zlyhalo | **${fails.length}** |\n| Chyby podľa závažnosti | KRITICKÁ ${bySev['KRITICKÁ']} · VYSOKÁ ${bySev['VYSOKÁ']} · STREDNÁ ${bySev['STREDNÁ']} · NÍZKA ${bySev['NÍZKA']} |\n`;
  md += `| Priemerný čas – prihlásenie (20 naraz) | ${avg(cat(/^prihlásenie/))} ms |\n| Priemerný čas – píchanie (príchod/odchod) | ${avg(cat(/príchod|odchod/i))} ms |\n| Priemerný čas – preklik sekcie | ${avg(cat(/^preklik/))} ms |\n| Priemerný čas – všetky kroky | ${avg(timed)} ms |\n`;
  md += `| Pomalé jednoduché kroky (> ${SLOW_MS / 1000} s) | ${slow.length ? slow.map(r => `${esc(r.name)} (${r.bot}, ${r.ms} ms)`).join('; ') : 'žiadne'} |\n\n`;
  md += `### 5 najhorších problémov\n\n`;
  md += bugs.length ? bugs.slice(0, 5).map((b, i) => `${i + 1}. **${b.sev}** – ${esc(b.where)}: ${esc(b.what)}`).join('\n') + '\n\n' : '_Žiadne – všetky kontroly prešli._\n\n';
  md += `## Zoznam chýb\n\n| # | Závažnosť | Kto (rola, účet) | Kde | Čo sa stalo | Ako zopakovať | Screenshot |\n|---|---|---|---|---|---|---|\n`;
  md += bugs.length ? bugs.map((b, i) => `| ${i + 1} | ${b.sev} | ${esc(b.who)} | ${esc(b.where)} | ${esc(b.what)} | ${esc(b.repro)} | ${b.shot} |`).join('\n') + '\n' : '| – | – | – | – | Žiadne chyby | – | – |\n';
  md += `\nTrace (Playwright) pre zlyhané boty: \`tests/output/traces/*.zip\` → \`npx playwright show-trace <súbor>\`.\n`;
  md += `\n## Všetky kontroly\n\n<details><summary>${total} kontrol (rozbaliť)</summary>\n\n| Bot | Kde | Kontrola | Výsledok | ms | Detail |\n|---|---|---|---|---|---|\n`;
  md += results.map(r => `| ${r.bot} | ${esc(r.where)} | ${esc(r.name)} | ${r.ok ? '✅' : '❌ ' + r.sev} | ${r.ms}${r.slow ? ' 🐢' : ''} | ${esc(r.detail || '')} |`).join('\n');
  md += `\n\n</details>\n`;
  return { md, total, pass, fail: fails.length, bySev, trvanie: meta.trvanie };
}
