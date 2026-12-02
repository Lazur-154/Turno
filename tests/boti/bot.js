// Jeden bot = jeden browser context. Zbiera: chyby konzoly, 4xx/5xx odpovede, casy krokov,
// screenshot + trace pri zlyhani. Kazdy krok je "kontrola" so zavaznostou pre pripad zlyhania.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'output');
const SLOW_MS = 2000;

class Bot {
  constructor(browser, opts) {
    this.browser = browser;
    this.name = opts.name;              // napr. "F2-zamestnanec-3"
    this.role = opts.role;              // majitel | zamestnanec | stanica | host
    this.account = opts.account || '';  // e-mail alebo kod
    this.device = opts.device || null;  // Playwright device descriptor alebo null = desktop
    this.geo = opts.geo || null;
    this.results = opts.results;
    this.base = opts.base;
    this.console = [];
    this.network = [];
    this.expected = 0;                  // > 0 = prave bezi negativny test (chyby su ocakavane)
    this.failed = false;
  }

  async init() {
    const ctxOpts = this.device ? { ...this.device } : { viewport: { width: 1366, height: 860 } };
    ctxOpts.locale = 'sk-SK';
    ctxOpts.timezoneId = 'Europe/Bratislava';
    if (this.geo) { ctxOpts.geolocation = this.geo; ctxOpts.permissions = ['geolocation']; }
    this.ctxOpts = ctxOpts;
    this.ctx = await this.browser.newContext(ctxOpts);
    await this.ctx.tracing.start({ screenshots: true, snapshots: true });
    await this.addToastHook(this.ctx);
    this.page = await this.newPage();
  }

  // druhe zariadenie toho isteho cloveka = samostatny context (vlastny localStorage)
  async newDevicePage() {
    const ctx = await this.browser.newContext(this.ctxOpts);
    await this.addToastHook(ctx);
    (this.extraCtx = this.extraCtx || []).push(ctx);
    return this.newPage(ctx);
  }

  async addToastHook(ctx) {
    // toasty zmiznu po 2 s – zachytime ich vsetky
    await ctx.addInitScript(() => {
      window.__toasts = [];
      new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
        if (n.id === 'toast') window.__toasts.push(n.textContent);
      }))).observe(document, { childList: true, subtree: true });
    });
  }

  async newPage(ctx = this.ctx) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept().catch(() => {}));
    page.on('console', m => {
      if (m.type() === 'error') this.console.push({ text: m.text().slice(0, 300), expected: this.expected > 0, at: this.lastStep });
    });
    page.on('pageerror', e => this.console.push({ text: 'PAGEERROR ' + e.message.slice(0, 300), expected: false, at: this.lastStep }));
    page.on('response', r => {
      const s = r.status();
      if (s >= 400) this.network.push({ status: s, url: r.url().replace(/apikey=[^&]+/, 'apikey=…').slice(0, 160), expected: this.expected > 0, at: this.lastStep });
    });
    return page;
  }

  // Negativny test: chyby siete/konzoly pocas fn su ocakavane (napr. zle heslo, GPS mimo)
  async expectErrors(fn) { this.expected++; try { return await fn(); } finally { this.expected--; } }

  async toasts(page = this.page) { return page.evaluate(() => (window.__toasts || []).slice()); }
  async clearToasts(page = this.page) { return page.evaluate(() => { window.__toasts = []; }); }

  /**
   * @param {string} name     co sa testuje
   * @param {string} where    obrazovka / API
   * @param {string} sev      zavaznost, ak zlyha: KRITICKÁ | VYSOKÁ | STREDNÁ | NÍZKA
   * @param {Function} fn     async; vyhodi chybu = zlyhanie; vrati string = detail
   * @param {string} repro    ako zopakovat
   */
  async step(name, where, sev, fn, repro = '') {
    this.lastStep = name;
    const t0 = Date.now();
    const rec = { bot: this.name, role: this.role, account: this.account, device: this.device ? (this.device.__name || 'mobil') : 'desktop',
      name, where, sev, repro, ok: true, ms: 0, detail: '', screenshot: '' };
    try {
      const d = await fn();
      if (typeof d === 'string') rec.detail = d;
    } catch (e) {
      rec.ok = false;
      rec.detail = String((e && e.message) || e).split('\n')[0].slice(0, 400);
      this.failed = true;
      try {
        const file = `${this.name}-${name}`.replace(/[^a-z0-9\-]+/gi, '_').slice(0, 90) + '.png';
        fs.mkdirSync(path.join(OUT, 'screens'), { recursive: true });
        await this.page.screenshot({ path: path.join(OUT, 'screens', file), fullPage: true, timeout: 5000 });
        rec.screenshot = 'tests/output/screens/' + file;
      } catch (_) { /* stranka uz nemusi existovat */ }
    }
    rec.ms = Date.now() - t0;
    rec.slow = rec.ms > SLOW_MS;
    this.results.push(rec);
    return rec.ok;
  }

  async close() {
    try {
      if (this.failed) {
        fs.mkdirSync(path.join(OUT, 'traces'), { recursive: true });
        await this.ctx.tracing.stop({ path: path.join(OUT, 'traces', this.name.replace(/[^a-z0-9\-]+/gi, '_') + '.zip') });
      } else await this.ctx.tracing.stop();
    } catch (_) {}
    for (const c of this.extraCtx || []) await c.close().catch(() => {});
    await this.ctx.close().catch(() => {});
  }
}

// Bariera: vsetci cakaju, kym nepride n botov – potom naraz (sucasne prihlasenie / pipnutie).
function barrier(n) {
  let count = 0, release;
  const p = new Promise(r => { release = r; });
  return async () => { if (++count >= n) release(); await p; return Date.now(); };
}

const must = (cond, msg) => { if (!cond) throw new Error(msg); };

module.exports = { Bot, barrier, must, OUT, SLOW_MS };
