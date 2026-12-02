# TURNO – audit (Fáza 0)

Dátum: 2. 12. 2026 · Zdroj: repo `Lazur-154/Turno` (vetva `main`, commit `c12d512`) + produkčná DB `ezdphdwdqyhcgwfoiivj` (len čítanie cez `pg_catalog`).

## 1. Štruktúra

| Súbor | Čo robí |
|---|---|
| `index.html` (~4 600 riadkov) | Celá appka: CSS, konfigurácia, dátová vrstva (`DB`), demo dáta, renderovanie (`view*`), okná, jeden globálny `click`/`change` handler, `boot()` |
| `lang.js` | Preklady – 9 jazykov (sk, cs, pl, hu, de, en, hr, bg, ru). Chýbajúci kľúč padá na EN, potom na samotný kľúč |
| `sw.js` | Service worker: kód (html/js/json) **sieť najprv**, obrázky cache najprv. Verzia cache `turno-v1.0` |
| `manifest.json`, ikony | PWA |
| `qr.js`, `jsqr.js` | Generovanie a čítanie QR (lokálne, bez CDN) |
| `CNAME` | `turno.sk` – **hosting je GitHub Pages, nie Netlify** (zadanie spomína Netlify) |

V repe **nebola** žiadna `supabase/` zložka – schéma existovala len v produkčnej DB a meniť sa dala len ručne v SQL editore. Teraz je presne zrekonštruovaná v `supabase/migrations/20261202000000_baseline.sql`.

Edge funkcie na produkcii: `stripe-webhook`, `stripe-checkout`, `stripe-portal` (Stripe – v appke odpojené, kód v repe nie je).

## 2. Prihlásenie

- **Majiteľ** = Supabase Auth (e-mail + heslo; tlačidlo Google už v kóde bolo, ale nikde nebol nastavený provider – v DB je len provider `email`). Session drží supabase-js v `localStorage`.
- **Zamestnanec nemá Supabase účet.** Prihlasuje sa 6-ciferným **prístupovým kódom**; všetko ide cez `SECURITY DEFINER` RPC funkcie (`emp_me`, `emp_shifts`, `emp_start`, `emp_punch_geo`, …), ktoré dostanú kód ako parameter. Kód sa drží v `localStorage` (`turno_emp_code`), takže refresh neodhlási.
- **Stanica** (`?stanica=TOKEN`) – bez prihlásenia, token v URL.
- **Admin appky** = majiteľ s e-mailom `filiplazur89@gmail.com` (`je_admin()`).

## 3. Dáta

`owner_id` (= `auth.users.id` majiteľa) **je identifikátor firmy**. Neexistuje tabuľka „firmy“.

| Tabuľka | Obsah |
|---|---|
| `settings` (PK `owner_id`) | nastavenia firmy: režim píchania, pozývací kód (`invite_code` = aj VS pri platbe), limit ľudí, `platne_do`, GPS, QR token |
| `employees` | zamestnanci (meno, sadzba, prístupový kód, pozícia, tvár, `removed_at` = archív) |
| `shifts` | zmeny: plán (`plan_start/end`), skutočnosť (`arrival/departure`), prestávky v JSON `breaks` |
| `notes`, `payments` | poznámky s cenou; záznamy o vyplatení |
| `punch_log`, `emp_login_fails` | log píchnutí; zlé pokusy o kód |
| `admin.config` | kľúč pre `sub_*` funkcie |

RLS: na každej tabuľke politika `owner_id = auth.uid()` pre všetko. `punch_log`, `emp_login_fails` majú RLS bez politík (= nikto zvonka). pg_cron úloha každých 5 min zatvára zabudnuté prestávky na stanici (90 min).

## 4. Bezpečnosť – firma A vs. firma B

**Priame čítanie tabuliek** (REST s tokenom majiteľa A) je izolované správne – RLS `owner_id = auth.uid()`. Anonym (anon key) z tabuliek nič neprečíta.

Napriek tomu som našiel tieto diery (všetky opravené v `supabase/migrations/20261202010000_bezpecnost.sql`, otestované v `turno-test`):

| # | Závažnosť | Problém | Oprava |
|---|---|---|---|
| B1 | **KRITICKÁ** | Majiteľ si cez REST API (`PATCH /settings`) vie sám nastaviť `platne_do = 2099-12-31` a `people_limit = 9999` – platby sa dali úplne obísť. | Trigger `settings_chran_platby`: bežný používateľ nesmie meniť predplatné/limit; pri založení sa vynútia predvolené hodnoty. Meniť ich smie len admin funkcia alebo webhook. |
| B2 | **KRITICKÁ** | Prístupové kódy boli unikátne len **v rámci firmy** (`unique(owner_id, access_code)`), ale všetky `emp_*` funkcie hľadajú zamestnanca **len podľa kódu** (`limit 1`). Pri zhode kódov sa zamestnanec firmy A prihlási do firmy B. | Globálne unikátny index na `access_code`. |
| B3 | **KRITICKÁ** | Kódy (1 milión kombinácií) sa dali skúšať **bez obmedzenia**: `emp_shifts`, `emp_punch_geo`, `emp_undo_departure` nezapisovali zlé pokusy. Útočník by postupne prečítal zmeny/hodiny zamestnancov všetkých firiem. Zároveň limit bol **globálny** (31 zlých pokusov kohokoľvek = zablokovaní všetci). | Jedna overovacia funkcia `_emp_by_code` pre všetky RPC; limit **20 zlých pokusov / 10 min na IP** (+ globálna poistka 3000/2 min). |
| B8 | VYSOKÁ | Pomocné funkcie boli verejne volateľné: `log_login_fail()` – stačilo ju 31× zavolať a nikto sa nevedel prihlásiť (DoS); `emp_punch` a `emp_start` – priame volanie **obišlo GPS kontrolu** (overuje ju len `emp_punch_geo`). | `revoke execute` z `anon/authenticated`; nová `emp_start_geo` (príchod bez plánu s overením polohy). |
| B4 | VYSOKÁ | Majiteľ A vedel vložiť zmenu/výplatu s `employee_id` zamestnanca firmy B (FK nekontroluje firmu) → zamestnanec B ju videl vo svojom zozname. | Trigger `over_vlastneho_zamestnanca` na `shifts` a `payments`. |
| B5 | VYSOKÁ (GDPR) | QR plagát na stene (`?qr=TOKEN`) a stanica (`?stanica=TOKEN`) používali **ten istý token**. Kto si odfotil plagát, vedel stiahnuť **biometrické popisy tvárí** všetkých zamestnancov (`station_face_data`) a píchať za ľubovoľný kód. Nové firmy navyše nemali `qr_token` vôbec (stĺpec bez defaultu → QR/stanica nefungovali). | Nový samostatný `station_token` (32 hex) pre stanicu; `qr_token` dostal default a doplnil sa. **Po nasadení treba na zariadení stanice otvoriť nový odkaz** (MANUALNE_KROKY.md). |
| B6 | VYSOKÁ | Predplatné sa kontrolovalo **len v prehliadači** – po vypršaní šlo stále píchať a zapisovať cez API. | `firma_aktivna()` – po `platne_do + 3 dni` server odmietne zápisy (RLS + `emp_*`). Čítanie ide vždy, dáta sa nemažú. |
| B7 | STREDNÁ | `je_admin()` overovala len e-mail, nie či je potvrdený. | Pridané `email_confirmed_at is not null`. |
| B9 | STREDNÁ | `emp_self_register` (pozývací kód) bez obmedzenia skúšania; limit ľudí sa dal obísť súbežnými požiadavkami; archivovaní ľudia sa rátali do limitu v DB, ale nie v appke. | Throttling, zámok na firmu, archivovaní sa nerátajú. |

Ďalšie zistenia (nie diery v izolácii firiem):

- Pri zapnutom GPS server vyžadoval polohu aj pri **prestávke**, ale appka ju pri prestávke neposiela → prestávka pri GPS firme vždy zlyhala. Opravené (poloha len pri príchode/odchode).
- Dvojklik / dve zariadenia naraz mohli vytvoriť 2 otvorené zmeny (`emp_start` bez zámku). Pridaný `pg_advisory_xact_lock` na zamestnanca; stanica ignoruje opakované priloženie do 20 s.
- Ochrana uniknutých hesiel (HaveIBeenPwned) v Supabase Auth je vypnutá – nastavenie, nie kód (MANUALNE_KROKY.md).
- Zostatkové riziko: 6-ciferný kód zamestnanca je slabší ako heslo. Pri limite na IP je hromadné skúšanie nepraktické, ale útočník s veľa IP adresami by mohol skúšať ďalej. Zvážiť dlhšie kódy pre nových ľudí (zmena UX, nerobil som).

## 5. Čo bolo rozbité / nedokončené

- Žiadne migrácie v repe, zmeny DB len ručne (teraz `supabase/migrations/`).
- **Zabudnuté heslo** neexistovalo.
- **Google** – tlačidlo bolo, ale provider nie je v Supabase nastavený; po návrate z Google sa strácal `?join=` kód.
- Zmena hesla/e-mailu, zmazanie účtu (GDPR) – neexistovali.
- Chybové hlášky pri prihlásení: vždy rovnaká „zlé údaje“ (aj pri nepotvrdenom e-maile / príliš veľa pokusoch); pri registrácii sa zobrazovala surová anglická hláška zo Supabase.
- Platby: Stripe odpojený, len ručný prevod; `platne_do` menené ručne cez admin.
- Pole **„pozícia“** – voľný text, mal byť nahradený rolou.
- Mazanie zmeny a poznámky **bez potvrdenia**.
- Pri štarte appky 6 dotazov do Supabase **po jednom** (zamestnanci a archivovaní zvlášť) – rovnaký kód skopírovaný v `boot()` aj v prihlásení.
- Service worker s pevnou verziou `turno-v1.0` a bez detekcie novej verzie.
- Admin obrazovka má texty natvrdo po slovensky.
