// Overenie podpisu Whop webhooku (Standard Webhooks).
// Whop podpisuje retazec `${webhook-id}.${webhook-timestamp}.${raw body}` cez HMAC-SHA256,
// hlavicka webhook-signature = "v1,<base64>" (moze ich byt viac, oddelene medzerou).
// Dokumentacia nehovori jednoznacne, ci je HMAC kluc cely retazec "ws_..." (UTF-8)
// alebo base64-dekodovana cast za prefixom (ako v referencnej kniznici Standard Webhooks).
// Skusame oba – oba su odvodene z tajomstva, takze bezpecnost to neoslabuje.

const enc = new TextEncoder();

function b64decode(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function b64encode(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

// porovnanie v konstantnom case
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function keyCandidates(secret: string): Uint8Array[] {
  const out: Uint8Array[] = [enc.encode(secret)];
  for (const prefix of ['ws_', 'whsec_']) {
    if (secret.startsWith(prefix)) {
      const d = b64decode(secret.slice(prefix.length));
      if (d && d.length >= 16) out.push(d);
    }
  }
  return out;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verifyWhopSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string,
  nowSec: number = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
): Promise<VerifyResult> {
  if (!secret) return { ok: false, reason: 'chyba_tajomstvo' };
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: 'chyba_hlavicka' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: 'stary_timestamp' };

  const provided = signature.split(' ')
    .map((p) => p.trim())
    .filter((p) => p.startsWith('v1,'))
    .map((p) => p.slice(3));
  if (!provided.length) return { ok: false, reason: 'chyba_podpis' };

  const signed = enc.encode(`${id}.${timestamp}.${rawBody}`);
  for (const keyBytes of keyCandidates(secret)) {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expected = b64encode(await crypto.subtle.sign('HMAC', key, signed));
    if (provided.some((p) => safeEqual(p, expected))) return { ok: true };
  }
  return { ok: false, reason: 'zly_podpis' };
}
