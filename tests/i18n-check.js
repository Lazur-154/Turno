// Kontrola prekladov: kazdy kluc pouzity v index.html cez t('...') musi existovat v SK, EN aj DE.
// Hlasi aj kluce, ktore v lang.js su, ale appka ich nepouziva (zvysky, napr. stare "position").
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
global.window = {};
require(path.join(root, 'lang.js'));
const L = global.window.LANGS;
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const used = new Set();
for (const m of html.matchAll(/\bt\(\s*'([A-Za-z0-9_]+)'\s*\)/g)) used.add(m[1]);
// kluce skladane dynamicky / pouzite cez T[lang].x
const dynamic = ['subStavActive', 'subStavCanceled', 'subStavFailed', 'subStavExpired', 'evPaid', 'evFailed', 'evActivated', 'evUpdated'];
dynamic.forEach(k => used.add(k));
const structural = new Set(['label', 'locale', 'cur', 'dows', 'months', 'dayNames', 'dayForms']);

let bad = 0;
for (const lang of ['sk', 'en', 'de']) {
  const missing = [...used].filter(k => L[lang][k] === undefined);
  if (missing.length) { bad += missing.length; console.log(`CHYBA ${lang}: chyba ${missing.length} klucov:`, missing.join(', ')); }
  else console.log(`OK    ${lang}: vsetkych ${used.size} pouzitych klucov je prelozenych`);
}
const unused = Object.keys(L.sk).filter(k => !used.has(k) && !structural.has(k) && !html.includes(k));
console.log(unused.length ? `INFO  nepouzite kluce v lang.js (${unused.length}): ${unused.join(', ')}` : 'OK    ziadne nepouzite kluce');
// zvysky po odstranenom poli "pozicia"
const leftovers = ['position-edit', 'p-position', "'position'", 'positionPlaceholder', '.position'].filter(x => html.includes(x));
if (leftovers.length) { bad++; console.log('CHYBA zvysky pola pozicia:', leftovers); } else console.log('OK    ziadne zvysky pola "pozicia"');
process.exit(bad ? 1 : 0);
