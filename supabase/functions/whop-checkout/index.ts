// Supabase Edge Function: whop-checkout
// Prihlaseny majitel posle { plan_kluc } -> vratime odkaz na Whop checkout.
// metadata.firma_id = owner_id firmy -> webhook vie, komu predlzit predplatne.
//
// Premenne prostredia (Supabase -> Edge Functions -> Secrets):
//   WHOP_API_KEY      API kluc z Whop (sandbox pri testovani, ostry naostro)
//   WHOP_API_BASE     https://sandbox-api.whop.com/api/v1  alebo  https://api.whop.com/api/v1
//   WHOP_COMPANY_ID   biz_... (volitelne, ak kluc patri viacerym firmam)
//   APP_URL           https://turno.sk/
// Prepnutie test -> ostre = len zmena tychto premennych (+ whop_plan_id v tabulke plany).
// Nasadenie: verify_jwt = true.

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const supaUrl = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const auth = req.headers.get('Authorization') ?? '';

  // kto vola (overenie JWT u Supabase Auth)
  const ur = await fetch(`${supaUrl}/auth/v1/user`, { headers: { apikey: anon, Authorization: auth } });
  if (!ur.ok) return json(401, { error: 'unauthorized' });
  const user = await ur.json();

  let planKluc = '';
  try { planKluc = String((await req.json()).plan_kluc ?? ''); } catch { /* prazdne telo */ }
  if (!/^[a-z0-9_]{2,20}$/.test(planKluc)) return json(400, { error: 'bad_plan' });

  // plan (s whop_plan_id) a kod firmy – pod identitou pouzivatela
  const rpc = (fn: string, body: unknown) => fetch(`${supaUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: anon, Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const pr = await rpc('plan_pre_checkout', { p_kluc: planKluc });
  const plans = pr.ok ? await pr.json() : [];
  if (!plans.length) return json(400, { error: 'plan_not_available' });
  const plan = plans[0];

  const sr = await fetch(`${supaUrl}/rest/v1/settings?select=invite_code&owner_id=eq.${user.id}`, {
    headers: { apikey: anon, Authorization: auth },
  });
  const firma = sr.ok ? (await sr.json())[0] : null;
  if (!firma) return json(400, { error: 'no_company' });

  const apiKey = Deno.env.get('WHOP_API_KEY');
  if (!apiKey) return json(503, { error: 'payments_not_configured' });
  const base = (Deno.env.get('WHOP_API_BASE') || 'https://api.whop.com/api/v1').replace(/\/$/, '');
  const appUrl = (Deno.env.get('APP_URL') || 'https://turno.sk/').replace(/\/?$/, '/');
  const company = Deno.env.get('WHOP_COMPANY_ID');

  const payload: Record<string, unknown> = {
    metadata: { firma_id: user.id, plan_kluc: plan.kluc, kod_firmy: firma.invite_code ?? '' },
    redirect_url: `${appUrl}?platba=ok`,
  };
  if (company) payload.account_id = company;

  // Aktualne API pouziva variant_id (= plan_...); starsie verzie plan_id. Skusime oboje.
  let resp: Response | null = null;
  let txt = '';
  for (const field of ['variant_id', 'plan_id']) {
    resp = await fetch(`${base}/checkout_configurations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `turno-${user.id}-${plan.kluc}-${Math.floor(Date.now() / 60000)}-${field}`,
      },
      body: JSON.stringify({ ...payload, [field]: plan.whop_plan_id }),
    });
    txt = await resp.text();
    if (resp.ok || (resp.status !== 400 && resp.status !== 422)) break;
  }
  if (!resp || !resp.ok) {
    console.error('Whop checkout zlyhal', resp?.status, txt);
    return json(502, { error: 'whop_error' });
  }
  const conf = JSON.parse(txt);
  const url = conf.purchase_url || conf.url;
  if (!url) return json(502, { error: 'whop_no_url' });
  return json(200, { url });
});
