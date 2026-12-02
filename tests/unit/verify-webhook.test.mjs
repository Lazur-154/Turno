// Unit test overenia podpisu Whop webhooku (rovnaky kod ako v Edge Function).
// Spustenie: node tests/unit/verify-webhook.test.mjs   (Node >= 23 vie importovat .ts)
import { verifyWhopSignature } from '../../supabase/functions/whop-webhook/verify.ts';
import crypto from 'node:crypto';

let fail = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fail++; };

const rawKey = crypto.randomBytes(24);
const secretWs = 'ws_' + rawKey.toString('base64');           // Standard Webhooks styl
const body = JSON.stringify({ id: 'msg_1', type: 'payment.succeeded', data: { id: 'pay_1' } });
const id = 'msg_2abc', ts = String(Math.floor(Date.now() / 1000));
const sign = (key) => 'v1,' + crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');

ok((await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: sign(rawKey) }, body)).ok, 'podpis kľúčom = base64-dekódovaná časť za ws_');
ok((await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: sign(Buffer.from(secretWs)) }, body)).ok, 'podpis kľúčom = celý reťazec ws_… (UTF-8)');
ok((await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: 'v1,neplatny v1,' + sign(rawKey).slice(3) }, body)).ok, 'viac podpisov v hlavičke, jeden platný');
ok(!(await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: sign(crypto.randomBytes(24)) }, body)).ok, 'cudzí kľúč -> zamietnuté');
ok(!(await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: sign(rawKey) }, body + ' ')).ok, 'zmenené telo -> zamietnuté');
ok(!(await verifyWhopSignature(secretWs, { id, timestamp: String(+ts - 3600), signature: sign(rawKey) }, body)).ok, 'starý timestamp (replay) -> zamietnuté');
ok(!(await verifyWhopSignature(secretWs, { id, timestamp: ts, signature: null }, body)).ok, 'bez podpisu -> zamietnuté');
ok(!(await verifyWhopSignature('', { id, timestamp: ts, signature: sign(rawKey) }, body)).ok, 'bez nastaveného tajomstva -> zamietnuté (fail closed)');
process.exit(fail ? 1 : 0);
