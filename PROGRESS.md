# TURNO – priebeh prác

Vetva: `dokoncenie-turno` (main sa nemení – nasadenie až po tvojom súhlase).
Testovací Supabase projekt: **turno-test** (`zysikjokuoknmnmrpciz`, eu-central-1, free plán). Produkčná DB sa **iba čítala**, nič sa do nej nezapísalo.

## Rozhodnutia (zapísané podľa zadania)

| Rozhodnutie | Prečo |
|---|---|
| Testy bežia proti cloudovému projektu `turno-test`, nie lokálnemu `supabase start` | Na počítači nie je Docker ani Supabase CLI. Projekt stojí 0 €. |
| V `turno-test` je pomocná funkcia `public.test_exec(secret, sql)` (súbor `tests/sql/test_helpers.sql`) | Nemám service-role kľúč ani heslo k DB testovacieho projektu; cez túto funkciu (chránenú tajným kľúčom z `tests/.env`) sa aplikujú migrácie a seedujú dáta. **Na produkcii neexistuje a nesmie existovať.** Ak do `tests/.env` doplníš `TEST_SUPABASE_SERVICE_ROLE_KEY`, seed použije oficiálne `auth.admin` API. |
| Hosting nechávam na GitHub Pages (CNAME turno.sk) | Zadanie spomína Netlify, ale appka beží na GitHub Pages. Všetko je statické a funguje na oboch; `reset-hesla/` je obyčajná zložka. |
| „Firma“ = riadok v `settings`, `firma_id` = `owner_id` majiteľa | Takto je postavená existujúca DB, nová tabuľka firiem by bola zbytočná migrácia. |
| Zamestnanci ostávajú bez Supabase účtu (prihlásenie kódom) | Existujúci model; „token zamestnanca“ v bezpečnostných testoch = jeho prístupový kód + anon key. |
| ADMIN sekcia zo zadania = existujúca záložka **Nastavenia** majiteľa | Záložka „Admin“ v appke je len pre prevádzkovateľa Turna (prehľad všetkých firiem). |

## Fáza 0 – Audit ✅

- `AUDIT.md` – štruktúra, prihlásenie, dáta, 9 bezpečnostných nálezov (3 kritické).
- `supabase/migrations/20261202000000_baseline.sql` – presná kópia produkčnej schémy (na produkciu sa nespúšťa).
- `supabase/migrations/20261202010000_bezpecnost.sql` – opravy B1–B9, aplikované a overené v `turno-test`.
- **Na produkciu zatiaľ nič nešlo** – postup v `MANUALNE_KROKY.md`.

## Fáza 1 – Prihlásenie a účty ✅

Hotové a otestované v `turno-test` (`tests/smoke-auth.js`, 9/9 OK):
- **Zabudnuté heslo** – odkaz na prihlasovacej obrazovke → `resetPasswordForEmail(..., { redirectTo: '<web>/reset-hesla/' })`. Stav „e-mail odoslaný“ sa ukáže **vždy** (aj pre neexistujúci účet).
- **`/reset-hesla/`** – statická stránka prenesie tokeny do appky (`?reset=1` + `#hash`), appka zachytí `PASSWORD_RECOVERY`, formulár 2× heslo, min. 8 znakov → `updateUser({ password })` → rovno do appky. Neplatný/starý odkaz → hláška + formulár na nový.
- **E-mailové šablóny SK** – `supabase/templates/` (potvrdenie registrácie, reset, zmena e-mailu) + návod v `MANUALNE_KROKY.md`.
- **Google** – tlačidlo pri prihlásení aj registrácii; pozývací kód (`?join=`) sa pred presmerovaním uloží do `localStorage`. Nový Google účet bez firmy s pozvánkou dostane voľbu „Pridať sa ako zamestnanec“ / „Založiť novú firmu“; bez pozvánky sa firma založí rovnako ako pri bežnej registrácii. Prepojenie s existujúcim e-mailovým účtom robí Supabase automaticky (rovnaký overený e-mail). Postup Google Cloud → `MANUALNE_KROKY.md`. **Automaticky sa otestovať nedá** – je v zozname na ručné testovanie.
- **Zostať prihlásený** – session supabase-js v `localStorage` sa obnovuje (overené refreshom), zamestnanec cez uložený kód.
- **Nastavenia → Účet** – zmena e-mailu (potvrdzovací odkaz), zmena hesla (overí súčasné heslo), pre Google účet „Nastaviť heslo“, odhlásenie, **zmazanie účtu a firmy** (potvrdenie napísaním e-mailu; DB funkcia `zmaz_moju_firmu`).
- **Chybové hlášky SK/EN/DE** – zlé heslo, nepotvrdený e-mail (+ tlačidlo „poslať potvrdenie znova“), príliš veľa pokusov, existujúci účet, slabé heslo, neplatný e-mail, offline.
- Registrácia: min. 8 znakov (predtým 6), kontrola formátu e-mailu.
- Načítanie dát po prihlásení: jedna funkcia `loadOwnerData()`, dotazy paralelne (predtým 6 za sebou, kód 3× skopírovaný).

## Fáza 2 – Platby cez Whop ✅ (kód), ⏳ ostré kľúče = MANUALNE_KROKY.md §8

Dokumentácia Whop overená 2. 12. 2026 (docs.whop.com): `POST /api/v1/checkout_configurations` s `metadata`, webhooky v1 podľa **Standard Webhooks** (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`, HMAC-SHA256 nad `id.timestamp.body`), udalosti `payment.succeeded`, `payment.failed`, `membership.activated`, `membership.updated`, sandbox `sandbox-api.whop.com`.

- **Plány v konfigurácii** – tabuľka `plany` (ceny, limit ľudí, mesačne/ročne, `whop_plan_id`). Appka si ich načíta pri štarte (aj landing page), zmena ceny = `update` v DB.
- **„Zaplatiť“** → Edge Function `whop-checkout` vytvorí checkout s `metadata.firma_id` (+ `plan_kluc`, kód firmy) a presmeruje. Návrat `?platba=ok` → appka počká, kým webhook predĺži `platne_do`.
- **Edge Function `whop-webhook`**: bez platného podpisu **401** a nič sa nezapíše (overené: bez podpisu, zlý podpis); podpis overuje `verify.ts` (unit test `tests/unit/verify-webhook.test.mjs`, 8/8). Spracovanie v DB funkcii `whop_spracuj` (jedna transakcia):
  - úspešná platba → predĺži o mesiac/rok (od dnes alebo od konca, ak ešte platí), nastaví limit ľudí podľa plánu;
  - zrušenie / neúspešná platba → len stav, **nezamyká hneď** – platí `platne_do` + 3 dni grace;
  - **idempotentná** – rovnaký `webhook-id` 2× = 1 záznam; tá istá platba `pay_…` pod iným webhook-id = tiež len 1 predĺženie (overené);
  - každý event v tabuľke `platby` (firma_id, event, suma, mena, whop_id, raw JSON, čas). Raw JSON nevidí klient.
- **Nastavenia → Spravovať predplatné**: stav (aktívne / zrušené / neúspešná platba / vypršalo), do kedy platí, plán, odkaz na správu/zrušenie vo Whop (`manage_url` z webhooku), **história platieb**.
- Ručný prevod (IBAN + VS = kód firmy) ostal, skrytý pod **„Iný spôsob platby“** (ak ešte nie je nastavený žiadny Whop plán, je rozbalený – inak by sa nedalo zaplatiť vôbec).
- **Stripe UI odstránené** (stav `billingBusy`, návrat `?checkout=`, komentáre). Edge funkcie `stripe-*` na produkcii treba zmazať ručne (§8).
- **Zamknutie**: majiteľ vidí paywall (platobná karta hore), zamestnanci „Predplatné firmy vypršalo. Kontaktuj majiteľa.“; server odmieta zápisy (RLS + `emp_*`). **Dáta sa nikdy nemažú** (overené).
- Dymový test `tests/smoke-pay.js`: 11/11 OK.

Neotestované (chýbajú kľúče, ktoré môžeš vytvoriť len ty): reálny checkout vo Whop sandboxe a doručenie skutočného webhooku. Kód je pripravený, postup v MANUALNE_KROKY.md §8.
