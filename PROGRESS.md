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
