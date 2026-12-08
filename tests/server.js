// Lokalny server pre testy: servuje appku z korena repa, ale v index.html
// vymeni produkcny Supabase (URL + anon key) za testovaci projekt turno-test.
// Do produkcie sa tak z testov nikdy nic nedostane.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadEnv, PROD_REF } = require('./lib/env');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };

function patchIndex(html, env) {
  const out = html
    .replace(/SUPABASE_URL:\s*'[^']*'/, `SUPABASE_URL: '${env.url}'`)
    .replace(/SUPABASE_ANON_KEY:\s*'[^']*'/, `SUPABASE_ANON_KEY: '${env.anon}'`)
    // analytika len na produkcii
    .replace(/<script[^>]*cloudflareinsights[^<]*<\/script>/, '');
  if (out.includes(PROD_REF)) throw new Error('index.html po uprave stale obsahuje produkcny Supabase – STOP');
  return out;
}

function start(port = +process.env.PORT || 4173) {
  const env = loadEnv();
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    // ako GitHub Pages: /podmienky -> podmienky.html
    if (!path.extname(p) && fs.existsSync(path.join(ROOT, p + '.html'))) p += '.html';
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT) || file.includes(path.join(ROOT, 'tests')) || file.includes('node_modules') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('404');
    }
    let body = fs.readFileSync(file);
    if (path.basename(file) === 'index.html' && path.dirname(file) === ROOT) body = Buffer.from(patchIndex(body.toString('utf8'), env));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}

if (require.main === module) start().then(s => console.log('Turno (TEST) na http://127.0.0.1:' + s.address().port));
module.exports = { start };
