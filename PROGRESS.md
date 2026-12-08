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

## Fáza 3 – Doladenie funkcií ✅

1. **Vrátenie omylom ukončenej zmeny** – zamestnanec v režime „sami“ môže obnoviť poslednú zmenu do 10 min (`emp_oprava_min`). **Nastavenia → Čo môžu zamestnanci sami opravovať**: *Nič / Vrátiť ukončenie / Upraviť časy*. „Upraviť časy“ = oprava príchodu/odchodu dnešnej zmeny (`emp_uprav_cas`, max. 16 h, nie do budúcnosti). Každá oprava ide do tabuľky `opravy_log` (kto, kedy, pôvodná → nová hodnota); majiteľ ju vidí v **Histórii → Opravy zamestnancov**. Server kontroluje všetko znova (okno, nastavenie, vlastná zmena).
2. **Roly** – tabuľka `roly` (názov + predvolená sadzba), panel v **Ľudia**, návrhy (Kuchár, Čašník, Barista, Upratovačka, Predavač, Stolár, Brigádnik). Pri pridaní zamestnanca sa sadzba **predvyplní podľa roly**, dá sa prepísať. Zmena roly existujúcemu človeku sadzbu nemení (zámerne – mzda sa nemá zmeniť omylom).
3. **Pole „pozícia“ odstránené** – existujúce pozície migrácia prenesie do rol (rovnaké názvy bez ohľadu na veľké písmená sa zlúčia), potom `drop column`. Preč aj z UI, `emp_me`, CSS a prekladov vo všetkých 9 jazykoch (kontroluje `npm run test:i18n`).
4. **Stavy**: načítavanie (spinner pri štarte, prihlásení, v admin), prázdne stavy (aj „Zatiaľ žiadne zmeny“ u zamestnanca, „Zatiaľ žiadne platby“), **pruh „Si offline“** + po pripojení sa dáta samé dotiahnu, chyby siete sa hlásia zrozumiteľne (predtým surová hláška alebo nič – napr. odchod majiteľom pri výpadku zlyhal potichu). **Potvrdenie pred mazaním** zmeny a poznámky (predtým chýbalo), role.
5. **Preklady** – `tests/i18n-check.js`: všetkých 431 použitých kľúčov existuje v SK/EN/DE. Opravené: tlačidlo „Zavrieť“ ukazovalo doslova `close` (kľúč chýbal vo všetkých jazykoch); admin obrazovka bola natvrdo po slovensky. Ostatné jazyky (cs, pl, hu, hr, bg, ru) pri nových textoch zobrazia angličtinu.
6. **Mobil 360 px** – `tests/layout-check.js`: na žiadnej obrazovke nič nepreteká; všetky tlačidlá, polia a odkazy min. 44 px (predtým 28–42 px).
7. **PWA aktualizácie** – service worker berie kód zo siete s `cache:'no-cache'` (predtým mohla 10 min HTTP cache GitHub Pages podstrčiť starú verziu), nová verzia cache `turno-2026-12-02`, appka kontroluje update pri návrate do popredia a každých 30 min a po prevzatí novým SW sa raz obnoví (nie počas otvoreného formulára).
8. **Rýchlosť** – po prihlásení 1 dotaz na nastavenia + 6 paralelne (predtým 6–7 za sebou, zamestnanci aktívni a archivovaní zvlášť).

Navyše: ochrana proti dvojkliku pri píchaní (klient aj server – `pg_advisory_xact_lock`).

## Fáza 4 – Testovanie botmi ✅

`npm run test:boti` (Playwright, Node) – všetko v `tests/`:
- `seed.js` – 3 firmy (píše majiteľ / zamestnanci z mobilu + **GPS polomer** / QR stanica), 3 majitelia + 17 zamestnancov (6/6/5) = **20 účtov**, roly a rôzne sadzby, odpracované zmeny na overenie výpočtov. Údaje do `tests/accounts.json` (v `.gitignore`). `cleanup.js` všetko zmaže (spúšťa sa aj automaticky na konci).
- `run-boti.js` – **všetkých 20 naraz** (20 browser contextov, 10 mobil iPhone 13 / Pixel 7, 10 desktop), prihlásenie v tej istej sekunde (bariéra), všetci zamestnanci firmy 2 pípnu príchod naraz, dvojklik, ten istý účet na 2 zariadeniach, výpadok siete (`setOffline`), GPS v polomere aj mimo, stanica cez `?stanica=TOKEN`, neplatný/cudzí token. Prepínač `--vlny` = 2 vlny po 10 (nebolo treba).
- `boti/bezpecnost.js` – priame volania API: anon čítanie tabuliek, zamestnanec A → dáta B/C (čítať/meniť/mazať), povýšenie na majiteľa/admina, zmena vlastnej sadzby, majiteľ A → firma B, podvrhnutie zamestnanca inej firmy, predĺženie vlastného predplatného, falošný webhook (401), hromadné skúšanie kódov.
- Auth: registrácia, prihlásenie pred potvrdením, potvrdenie (token ako `generateLink`), odhlásenie, reset hesla, zlé heslo, GDPR zmazanie. **Google login sa automatizovať nedá** → ručné testovanie.
- Zber: chyby konzoly, 4xx/5xx (oddelené očakávané pri negatívnych testoch), screenshot + Playwright trace pri zlyhaní (`tests/output/`), čas každého kroku (> 2 s označené), kontrola hodín × sadzba proti nezávislému výpočtu zo zmien, kontrola, či sa nezobrazujú dáta inej firmy.

**Výsledok posledného (3.) kola: 195/195 kontrol OK, 0 kritických, 0 vysokých** – detail a história kôl v `BUGS.md`.

Ďalšie testy: `npm run test:i18n` (preklady), `node tests/layout-check.js` (360 px), `node tests/smoke-auth.js`, `node tests/smoke-pay.js`, `node tests/unit/verify-webhook.test.mjs`.

## Nasadenie na produkciu ✅ (6. 12. 2026, so súhlasom)

- 6 migrácií aplikovaných na `ezdphdwdqyhcgwfoiivj` v poradí 01 → 06, každá prešla. Overené: 3 firmy / 3 ľudia / 40 zmien nedotknuté, pozície prenesené do rol (2 ľudia → 1 rola), všetky firmy majú QR aj stanica token, stĺpec `position` odstránený, 14 plánov.
- `main` = `dokoncenie-turno` (fast-forward), turno.sk servuje novú verziu (overené), `/reset-hesla/` odpovedá 200.
- Edge funkcie `whop-webhook` (verify_jwt off) a `whop-checkout` nasadené; bez Whop kľúčov: falošný webhook → 401.
- Kontrola produkcie: anonym nečíta žiadnu tabuľku (okrem verejného cenníka), `log_login_fail`/`emp_punch`/`emp_start`/`admin_prehlad` nedostupné, neplatná stanica → false, živá stránka na 360 px bez chýb v konzole.
- Stripe edge funkcie na produkcii ostali (nič ich nevolá) – zmazanie je na tebe (MANUALNE_KROKY §8).

## Whop naostro – 6. 12. 2026
- Whop firma, produkt a 14 EUR plánov, webhook (v1) a API kľúč s minimálnymi oprávneniami; Secrets v produkčnom Supabase; `plany.whop_plan_id` vyplnené.
- Overené: `whop-checkout` z turno.sk vráti platobnú stránku Whop (plán t5_m); Whop „Test webhook“ → 200, podpis overený.
- Zistené: Whop pripočíta 23 % DPH k cene plánu. Rozhodnutie ostáva na majiteľovi (MANUALNE_KROKY §8).
- E-maily (Brevo SMTP + SK šablóny): čaká na vytvorenie Brevo účtu majiteľom.

## Nová úloha (7.–8. 12. 2026) – 4 fázy
- Fáza 1: nová domovská stránka (presný text, „Ako to funguje“ scroll, title/meta). ✅
- Fáza 2: automatická prestávka, neprítomnosti (dovolenka/lekár/PN + nárok), zákazky (+GPS), tlačový výkaz A4. ✅
- Fáza 3: Playwright boti na TEST Supabase (`npm run test:bots`, 37 testov, PDF výkazy v test-results/vykazy). ✅
- Fáza 4: 5 testerov (majiteľ, zamestnanec, účtovník, bezpečnosť, mobil/offline) → opravy → 37/37 zelené. ✅
- Produkcia: migrácie 20261207010000–060000 NIE sú nasadené – postup v MANUALNE_KROKY.md §11.
