// Supabase Edge Function: whop-webhook
// Prijima udalosti z Whop, overi podpis a posunie ich do DB funkcie whop_spracuj
// (ta je idempotentna a robi vsetky zmeny v jednej transakcii).
//
// Premenne prostredia (Supabase -> Edge Functions -> Secrets):
//   WHOP_WEBHOOK_SECRET   tajomstvo webhooku z Whop (ws_...)  – POVINNE
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY                    – doplna Supabase sam
// Nasadenie: verify_jwt = false (Whop neposiela Supabase JWT, overujeme podpis).
import { verifyWhopSignature } from './verify.ts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const raw = await req.text();
  const check = await verifyWhopSignature(
    Deno.env.get('WHOP_WEBHOOK_SECRET') ?? '',
    {
      id: req.headers.get('webhook-id'),
      timestamp: req.headers.get('webhook-timestamp'),
      signature: req.headers.get('webhook-signature'),
    },
    raw,
  );
  // Bez platneho podpisu: 401 a NIC sa nezapise ani nezmeni.
  if (!check.ok) return json(401, { error: 'invalid_signature' });

  let body: { id?: string; type?: string; data?: Record<string, unknown> };
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  const eventId = req.headers.get('webhook-id') || body.id || '';
  const type = String(body.type ?? '');
  if (!type || !body.data) return json(400, { error: 'missing_type_or_data' });

  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const r = await fetch(`${url}/rest/v1/rpc/whop_spracuj`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_event_id: eventId, p_type: type, p_data: body.data, p_raw: body }),
  });
  const out = await r.text();
  if (!r.ok) {
    // 500 => Whop to skusi znova neskor (az 12x / ~3 dni). Idempotencia zabrani dvojitemu predlzeniu.
    console.error('whop_spracuj zlyhalo', r.status, out);
    return json(500, { error: 'processing_failed' });
  }
  return json(200, { received: true, result: JSON.parse(out || 'null') });
});
