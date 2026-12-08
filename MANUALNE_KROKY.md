# TURNO – čo musíš urobiť sám (krok po kroku)

Všetko ostatné je hotové v kóde na vetve `dokoncenie-turno`. Tieto kroky vyžadujú tvoje prihlásenie, kľúče alebo rozhodnutie. Rob ich **v tomto poradí**.

> Supabase produkcia = projekt **Pracovne hodiny** (`ezdphdwdqyhcgwfoiivj`). Test = **turno-test** (`zysikjokuoknmnmrpciz`).

---

## 1. Supabase – URL a presmerovania – ✅ HOTOVÉ 6. 12. (Site URL https://turno.sk, pridané https://turno.sk/** a https://www.turno.sk/**)

Supabase Dashboard → projekt **Pracovne hodiny** → **Authentication → URL Configuration**:

1. **Site URL**: `https://turno.sk`
2. **Redirect URLs** – pridaj (tlačidlo *Add URL*) každý riadok zvlášť:
   - `https://turno.sk/**`
   - `https://www.turno.sk/**`
   - `http://127.0.0.1:4173/**` (len ak chceš skúšať lokálne)
3. *Save*.

Bez toho nebude fungovať reset hesla (`/reset-hesla/`), potvrdenie e-mailu ani návrat z Google.

## 2. Supabase – e-mailové šablóny po slovensky – ⏳ BLOKOVANÉ: Supabase dovolí upraviť šablóny až po nastavení vlastného SMTP (pozri nižšie „Odporúčané“). Vstavaný e-mail posiela len pár správ za hodinu a len na adresy členov tímu projektu.

Supabase → **Authentication → Emails** (záložka *Templates*). Pre každú šablónu: otvor súbor v `supabase/templates/`, skopíruj **celý** obsah a vlož do poľa *Message body (HTML)*:

| Šablóna v Supabase | Súbor | Predmet (Subject) |
|---|---|---|
| Confirm signup | `confirmation.html` | `Potvrď svoj e-mail – Turno` |
| Reset password | `recovery.html` | `Obnovenie hesla – Turno` |
| Change email address | `email_change.html` | `Potvrď zmenu e-mailu – Turno` |

Ulož každú zvlášť (*Save changes*). Tip: tlačidlom *Send test email* si pošli ukážku.

**Odporúčané:** vstavaný Supabase e-mail posiela len pár e-mailov za hodinu a len na adresy členov tímu. Pre ostrú prevádzku nastav vlastné SMTP: **Authentication → Emails → SMTP Settings** (napr. Brevo – mal si ho v pláne; host `smtp-relay.brevo.com`, port 587, login a kľúč z Brevo → *SMTP & API*). Odosielateľ napr. `Turno <noreply@turno.sk>` (doménu treba v Brevo overiť).

## 3. Supabase – bezpečnosť prihlásenia – ✅ HOTOVÉ 6. 12. (Confirm email zapnuté, min. heslo 8; ochrana uniknutých hesiel je len na Pro pláne)

**Authentication → Sign In / Providers → Email**:
- *Confirm email*: **zapnuté**
- *Minimum password length*: **8**
- *Leaked password protection* (HaveIBeenPwned): zapni, ak to tvoj plán dovolí (na free pláne to nemusí byť dostupné).

## 4. Google prihlásenie (10–15 min) – ⏳ najprv si zapni dvojstupňové overenie Google účtu (myaccount.google.com → Zabezpečenie → Dvojstupňové overenie); bez neho Google Cloud Console od 22. 9. 2026 nič nedovolí

### 4a. Google Cloud Console
1. Choď na https://console.cloud.google.com → vľavo hore vyber/založ projekt (napr. „Turno“).
2. **APIs & Services → OAuth consent screen** (alebo *Google Auth Platform → Branding*):
   - User type: **External** → *Create*
   - App name: `Turno`, User support email: tvoj e-mail, Logo (voliteľné): `icon-192.png`
   - Authorized domains: `turno.sk` a `supabase.co`
   - Developer contact: tvoj e-mail → *Save*
   - *Audience* → **Publish app** (inak sa prihlásia len testovací používatelia).
   - Scopes: stačia predvolené `openid`, `email`, `profile` (nič navyše nepridávaj – inak Google vyžaduje overenie).
3. **APIs & Services → Credentials → + Create credentials → OAuth client ID**:
   - Application type: **Web application**, Name: `Turno web`
   - **Authorized JavaScript origins**: `https://turno.sk`
   - **Authorized redirect URIs**: `https://ezdphdwdqyhcgwfoiivj.supabase.co/auth/v1/callback`
     (presnú adresu nájdeš aj v Supabase v kroku 4b – pole *Callback URL*)
   - *Create* → skopíruj **Client ID** a **Client secret**.

### 4b. Supabase
1. **Authentication → Sign In / Providers → Google** → zapni *Enable Sign in with Google*.
2. Vlož **Client ID** a **Client Secret** z Google → *Save*.
3. Prepojenie účtov: ak sa niekto zaregistroval e-mailom a heslom a potom klikne „Pokračovať cez Google“ s tým istým (potvrdeným) e-mailom, Supabase účty **automaticky spojí** – nevznikne duplikát. Nič nemusíš zapínať.

## 5. Nasadenie databázových zmien na produkciu – ✅ HOTOVÉ 6. 12. 2026

Všetkých 6 migrácií je na produkcii (urobil Claude cez Supabase konektor, overené). Nasledujúci postup platí len pre budúce migrácie.

Migrácie sú v `supabase/migrations/` a sú overené v `turno-test`. Na produkciu ich spusti **v tomto poradí** (Supabase → **SQL Editor** → *New query* → vlož celý obsah súboru → *Run*):

1. ~~`20261202000000_baseline.sql`~~ – **NESPÚŠŤAŤ** (to je kópia toho, čo na produkcii už je)
2. `20261202010000_bezpecnost.sql`
3. `20261202020000_ucty.sql`
4. `20261202030000_platby_whop.sql`
5. `20261202040000_opravy_roly.sql` – pole „pozícia“ sa pri ňom **prenesie do rol** (nič sa nestratí) a stĺpec sa potom zmaže
6. `20261202050000_throttle_oprava.sql`
7. `20261202060000_poznamka_zmeny.sql`

Každý súbor je samostatná transakcia – ak niečo zlyhá, nič sa nezmení a pošli mi chybu.

**Alternatíva:** povedz mi „nasaď migrácie na produkciu“ a spustím ich za teba cez Supabase konektor (rovnaké súbory, v rovnakom poradí) a hneď overím výsledok. Odporúčam ešte predtým zálohu: Supabase → **Database → Backups** (na free pláne denná záloha je automatická; pred zásahom si môžeš stiahnuť aj *Download* z najnovšej).

> ⚠ **Hneď potom** nasaď aj nový `index.html` (bod 6). Stará appka volá funkcie, ktoré sa zmenili (`emp_start`), a stanica potrebuje nový odkaz.

## 6. Nasadenie appky (GitHub Pages) – ✅ HOTOVÉ 6. 12. 2026

Vetva `dokoncenie-turno` je zlúčená do `main`, turno.sk beží na novej verzii. Edge funkcie `whop-webhook` a `whop-checkout` sú nasadené na produkcii a od 6. 12. aj s Whop kľúčmi – online platba v appke funguje (§8).

Appka je na vetve `dokoncenie-turno`. Keď budeš chcieť ísť naostro: na GitHub otvor Pull Request `dokoncenie-turno → main` a zlúč ho (*Merge*). GitHub Pages ju nasadí sám do 1–2 minút. (Ak chceš, urobím to za teba – stačí povedať.)

## 7. Po nasadení – skenovacia stanica (urob TERAZ)

Z bezpečnostných dôvodov má stanica nový, tajný odkaz (iný ako QR plagát na stene). Na zariadení, ktoré slúži ako stanica:
**Nastavenia → Skenovacia stanica → Otvoriť stanicu** a odkaz si ulož/pripni nanovo. Starý odkaz `?stanica=…` prestane fungovať. QR plagát na stene ostáva platný.

## 8. Whop – platby – ✅ OSTRÉ NASTAVENÉ 6. 12. 2026

**Stav:** firma *Turno* (`biz_rCvVWopZrSJwLU`), produkt *Turno predplatné* so 14 plánmi v EUR, webhook *Turno Supabase* (v1, platby + členstvá), API kľúč *Turno checkout* (len prijímanie platieb). V produkčnom Supabase sú nastavené všetky Secrets (`WHOP_API_KEY`, `WHOP_WEBHOOK_SECRET`, `WHOP_API_BASE`, `WHOP_COMPANY_ID`, `APP_URL`) a všetkých 14 `whop_plan_id` v tabuľke `plany`. Overené: checkout z appky vráti platobnú stránku Whop so správnym plánom; testovacia udalosť z Whopu → webhook 200 (podpis overený). Sandbox sa nepoužil.

**Ostáva na tebe:**
- **Whop → Settings: daňové údaje a overenie účtu** (Whop hlási „Tax details overdue“) – bez toho ti Whop nevyplatí peniaze.
- **DPH:** Whop k cene pripočítava 23 % DPH (plán za 6 € zákazník zaplatí 7,38 €). Buď to tak nechaj (v appke sú ceny bez DPH), alebo vo Whope prepni ceny na „s DPH“ / zníž ceny plánov.
- Prvá skutočná platba: odporúčam zaplatiť si najlacnejší plán (t4_m, 1 €) a skontrolovať, že sa v appke predĺži „Platí do“.

Nižšie pôvodný návod (pre prípad, že by si to raz nastavoval odznova):

Kód je hotový tak, že prepnutie test → ostré = **len zmena premenných** a ID plánov. Postup:

### 8a. Sandbox (test, žiadne skutočné peniaze)
1. Zaregistruj sa na **https://sandbox.whop.com** (samostatný účet, nič nezdieľa s ostrým Whop).
2. Vytvor firmu (business) a v nej **produkt** „Turno predplatné“.
3. V produkte vytvor **plány** (Pricing / Plans) – typ *Renewing (subscription)*, mena EUR:
   - mesačné: 4, 5, 10, 20, 50, 100 a „bez limitu“ ľudí – ceny ako v tabuľke nižšie,
   - ročné: to isté s obdobím 1 rok.
   (Stačí aj len tie, ktoré chceš predávať – plán bez `whop_plan_id` appka neponúkne na online platbu, len prevodom.)
4. Každý plán má ID `plan_…` – skopíruj ho.
5. **Developer → API keys** (https://sandbox.whop.com/dashboard/developer) → vytvor API kľúč (oprávnenie *checkout_configuration:create*). Skopíruj ho.
6. **Developer → Webhooks → Create webhook**:
   - URL: `https://zysikjokuoknmnmrpciz.supabase.co/functions/v1/whop-webhook` (test) – neskôr `https://ezdphdwdqyhcgwfoiivj.supabase.co/functions/v1/whop-webhook` (ostré)
   - API verzia: **v1**
   - udalosti: `payment.succeeded`, `payment.failed`, `membership.activated`, `membership.updated`
   - Ulož a skopíruj **Webhook secret** (`ws_…`) – zobrazí sa len raz.
7. Supabase (najprv **turno-test**) → **Edge Functions → Secrets** → *Add new secret*:
   | Názov | Hodnota |
   |---|---|
   | `WHOP_API_KEY` | API kľúč z bodu 5 |
   | `WHOP_API_BASE` | `https://sandbox-api.whop.com/api/v1` |
   | `WHOP_WEBHOOK_SECRET` | `ws_…` z bodu 6 |
   | `WHOP_COMPANY_ID` | `biz_…` (ID tvojej firmy vo Whop, voliteľné) |
   | `APP_URL` | `https://turno.sk/` (pri teste lokálne `http://127.0.0.1:4173/`) |
8. Supabase → **SQL Editor** – priraď plány (príklad pre 10 ľudí):
   ```sql
   update public.plany set whop_plan_id = 'plan_XXXXXXXX' where kluc = 't10_m';
   update public.plany set whop_plan_id = 'plan_YYYYYYYY' where kluc = 't10_r';
   ```
   Kľúče: `t4_m t4_r t5_m t5_r t10_m t10_r t20_m t20_r t50_m t50_r t100_m t100_r t999_m t999_r` (`_m` mesačne, `_r` ročne).
9. Skús platbu testovacou kartou **4242 4242 4242 4242** (ľubovoľný budúci dátum, CVC 123). Zamietnutie: **4000 0000 0000 0002**.
   V appke: Nastavenia → Spravovať predplatné → Zaplatiť. Po návrate sa má predĺžiť „Predplatné platí do“ a v histórii pribudne „Platba prijatá“.

### 8b. Naostro
1. Na **https://whop.com** zopakuj body 2–6 (ostrý účet, ostré plány, ostrý API kľúč, webhook na produkčnú URL).
2. V produkčnom Supabase nastav tie isté Secrets, ale `WHOP_API_BASE` = `https://api.whop.com/api/v1`.
3. V produkčnom SQL Editore nastav ostré `whop_plan_id` (bod 8).
4. Edge funkcie `whop-webhook` (s *Verify JWT* **vypnutým**) a `whop-checkout` (Verify JWT zapnuté) treba nasadiť na produkciu – kód je v `supabase/functions/`. **Povedz mi a nasadím ich za teba** (Supabase konektor), alebo cez Supabase CLI: `supabase functions deploy whop-webhook --no-verify-jwt` a `supabase functions deploy whop-checkout`.

### Ceny
Menia sa v tabuľke `plany` (nie v kóde): `update public.plany set cena = 15 where kluc = 't10_m';` – a rovnakú cenu nastav aj na pláne vo Whop (Whop účtuje podľa svojho plánu, tabuľka slúži na zobrazenie a priradenie limitu ľudí).

| kluc | ľudí | obdobie | cena € |
|---|---|---|---|
| t4_m / t4_r | 4 | mesiac / rok | 1 / 10 |
| t5_m / t5_r | 5 | | 6 / 60 |
| t10_m / t10_r | 10 | | 12 / 120 |
| t20_m / t20_r | 20 | | 22 / 220 |
| t50_m / t50_r | 50 | | 40 / 400 |
| t100_m / t100_r | 100 | | 70 / 700 |
| t999_m / t999_r | bez limitu | | 120 / 1200 |

### Upratanie po Stripe
Supabase produkcia → **Edge Functions**: funkcie `stripe-webhook`, `stripe-checkout`, `stripe-portal` appka už nepoužíva – môžeš ich zmazať (⋯ → *Delete*). Stĺpce `stripe_*` v tabuľke `settings` som nechal (sú prázdne, mazanie stĺpcov v produkcii by bolo zbytočné riziko).

## 9. Ručné testovanie (automaticky sa nedá)

Po nasadení na produkciu (alebo proti testu cez `npm run serve` → http://127.0.0.1:4173):

| # | Čo | Ako | Očakávané |
|---|---|---|---|
| 1 | **Google – nový účet** | Prihlásenie → „Pokračovať cez Google“ účtom, ktorý v Turne nie je | Po návrate si v appke, firma založená, Nastavenia → Účet ukazuje „Google účet“ |
| 2 | **Google – existujúci e-mail** | Účet zaregistrovaný e-mailom+heslom → odhlásiť → „Pokračovať cez Google“ s tým istým Gmailom | Tá istá firma (nie nová prázdna), v Supabase → Authentication → Users je **jeden** riadok |
| 3 | **Google + pozvánka** | Otvor pozývací odkaz `…?join=KOD` → „Pokračovať cez Google“ novým účtom | Zobrazí sa voľba „Pridať sa ako zamestnanec / Založiť firmu“; po „Pridať sa“ si zamestnanec s kódom |
| 4 | **Reset hesla s reálnym e-mailom** | Zabudol som heslo → klik na odkaz v e-maili (po nastavení šablón a Redirect URL) | Slovenský e-mail, odkaz otvorí formulár na nové heslo |
| 5 | **Reálny mobil – Android (Chrome)** | Zamestnanec v režime „sami“ s GPS: príchod v prevádzke a 200+ m od nej | V prevádzke OK, mimo „Si X m od prevádzky…“ |
| 6 | **Reálny mobil – iPhone (Safari)** | To isté + osobný QR kód + skenovanie stanicou | Kamera sa spustí, QR sa načíta |
| 7 | **Inštalácia PWA** | Android: „Stiahnuť appku“; iPhone: Zdieľať → Pridať na plochu | Ikona Turno, otvára sa bez lišty prehliadača, po zatvorení ostáva prihlásený |
| 8 | **Aktualizácia PWA** | Nainštalovaná appka → nasadíš novú verziu → appku zatvor a otvor | Nová verzia hneď (bez mazania cache) |
| 9 | **Whop sandbox** | §8a, testovacia karta 4242… | Predĺžené „Platí do“, v histórii „Platba prijatá“ |
| 10 | **Whop zrušenie** | Vo Whop zruš predplatné | V appke stav „Zrušené – neobnoví sa“, appka funguje do konca obdobia + 3 dni |

## 10. Testovací projekt turno-test

- Slúži len na testy (`npm run test:boti`). Obsahuje pomocnú funkciu `test_exec` – **nikdy ju nedávaj na produkciu**.
- Prístupy sú v `tests/.env` (nie je v gite). Ak ho nepotrebuješ, môžeš ho v Supabase pozastaviť (*Pause project*) – free plán ho aj tak po týždni nečinnosti pozastaví sám; pred ďalším testom ho stačí obnoviť (*Restore*).
- Voliteľne: do `tests/.env` doplň `TEST_SUPABASE_SERVICE_ROLE_KEY` (Supabase turno-test → Project Settings → API Keys → *service_role*) – seed potom použije oficiálne `auth.admin` API.

## 11. Nasadenie funkcií z 7.–8. 12. 2026 (zatiaľ LEN na teste)
Poradie je dôležité – najprv databáza, až potom appka:
1. Na produkčný Supabase aplikovať migrácie v tomto poradí:
   `20261207010000_auto_prestavka`, `20261207020000_nepritomnosti`, `20261207030000_zakazky`,
   `20261207040000_bezpecnost_testeri`, `20261207050000_nazov_firmy`, `20261207060000_opravy_zamestnanec`.
2. Až potom zlúčiť vetvu `dokoncenie-turno` do `main` (GitHub Pages nasadí index.html, lang.js, sw.js).
3. Skontrolovať: príchod/odchod zamestnanca, Nastavenia → Automatická prestávka, Zákazky, Neprítomnosti, Tlač výkazu.
4. Brevo SMTP + slovenské e-maily (§ Brevo) a daňové údaje vo Whope (DPH 23 %) – stále na tebe.
