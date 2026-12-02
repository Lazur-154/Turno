# BUGS – výsledky testovania botmi

Kolo **3** · 2. 12. 2026 23:49:18 · 20 botov **naraz** (20 paralelných prehliadačov) + stanica + API útočník + registrácia · trvanie 45 s · prostredie: Supabase **turno-test**, lokálny server

## Súhrn

| | |
|---|---|
| Kontroly spolu | **195** |
| Prešlo | **195** |
| Zlyhalo | **0** |
| Chyby podľa závažnosti | KRITICKÁ 0 · VYSOKÁ 0 · STREDNÁ 2 · NÍZKA 0 |
| Priemerný čas – prihlásenie (20 naraz) | 1298 ms |
| Priemerný čas – píchanie (príchod/odchod) | 1975 ms |
| Priemerný čas – preklik sekcie | 275 ms |
| Priemerný čas – všetky kroky | 1109 ms |
| Pomalé jednoduché kroky (> 2 s) | príprava prihlásenia (F1-zam2, 3830 ms); príprava prihlásenia (F2-zam5, 3837 ms); príprava prihlásenia (F1-zam6, 3873 ms); príprava prihlásenia (F3-zam3, 3872 ms); príprava prihlásenia (F1-zam5, 3878 ms); príprava prihlásenia (F3-zam2, 3908 ms); príprava prihlásenia (F2-zam2, 3909 ms); príprava prihlásenia (F1-zam1, 3926 ms); príprava prihlásenia (F2-zam4, 3925 ms); príprava prihlásenia (F1-zam4, 3926 ms); príprava prihlásenia (F3-zam4, 3925 ms); príprava prihlásenia (F1-zam3, 3927 ms); príprava prihlásenia (F3-zam5, 3926 ms); príprava prihlásenia (F3-zam1, 3926 ms); príprava prihlásenia (F2-zam6, 3927 ms); príprava prihlásenia (F2-zam3, 3927 ms); príprava prihlásenia (F2-zam1, 3930 ms); príprava prihlásenia (F3-majitel, 3940 ms); príprava prihlásenia (F2-majitel, 3945 ms); príprava prihlásenia (F1-majitel, 3951 ms); majiteľ zapíše príchod 3 ľuďom a 1 odchod (F1-majitel, 2160 ms); cudzí zamestnanec (iná firma) na stanici → odmietnuté (F3-stanica, 4123 ms); neplatný token stanice → jasná chyba (F3-stanica, 3748 ms) |

### 5 najhorších problémov

1. **STREDNÁ** – zmazanie účtu a firmy (GDPR): konzola: Failed to load resource: the server responded with a status of 403 () (1×)
2. **STREDNÁ** – zmazanie účtu a firmy (GDPR): sieť 403: https://zysikjokuoknmnmrpciz.supabase.co/auth/v1/logout?scope=local (1×)

## Priebeh kôl (opravy medzi kolami)

| Kolo | Výsledok | Čo sa našlo a opravilo |
|---|---|---|
| 1 | 171/195 (7 krit., 4 vys.) | **App:** zamestnanec nedostal nastavenie „čo smie opravovať“ (tlačidlo Opraviť sa neukázalo, „Nič“ sa v UI nerešpektovalo) · po zlom hesle sa vymazal e-mail vo formulári · GPS: po odmietnutí „mimo polomeru“ sa 30 s používala stará poloha z cache · zamestnanec nemal kde napísať poznámku (pridaná poznámka k zmene) · **DB (našlo sa pri písaní testu):** záznam zlého pokusu o kód sa pri chybe vrátil spolu s transakciou → obmedzenie skúšania kódov nikdy nezabralo (aj v pôvodnom kóde) · „dnes“ podľa slovenského času, nie UTC. **Test:** zachytávanie toastov, 2 zariadenia v samostatnom kontexte |
| 2 | 191/195 → 195/195 | **App:** po dotiahnutí cenníka sa prihlasovací formulár prekreslil a **zmazal rozpísaný e-mail/heslo/kód** (pri pomalšej sieti by sa to stalo aj ľuďom) · po ukončení dnešnej zmeny **nebolo tlačidlo na nový príchod** (delená zmena) · **Prostredie:** limit e-mailov vstavaného SMTP v test projekte (appka správne hlási „Príliš veľa pokusov“) |
| 3 | **195/195** | Odhlásenie po zmazaní účtu už neposiela zbytočnú požiadavku… zostal len jeden neškodný 403 (supabase-js ho ignoruje a session aj tak zmaže) |

Pozn.: „príprava prihlásenia“ ~3,9 s = prvé načítanie stránky v 20 prehliadačoch naraz na jednom notebooku (vrátane supabase-js z CDN); samotné prihlásenie 20 účtov v tej istej sekunde trvalo v priemere 1,3 s. Čas „píchania“ obsahuje aj zámerné čakanie testu (1,2 s) na kontrolu duplicít v DB.

## Zoznam chýb

| # | Závažnosť | Kto (rola, účet) | Kde | Čo sa stalo | Ako zopakovať | Screenshot |
|---|---|---|---|---|---|---|
| 1 | STREDNÁ | Auth-registracia | zmazanie účtu a firmy (GDPR) | konzola: Failed to load resource: the server responded with a status of 403 () (1×) | Spustiť scenár bota (krok „zmazanie účtu a firmy (GDPR)“) | — |
| 2 | STREDNÁ | Auth-registracia | zmazanie účtu a firmy (GDPR) | sieť 403: https://zysikjokuoknmnmrpciz.supabase.co/auth/v1/logout?scope=local (1×) | Spustiť scenár bota (krok „zmazanie účtu a firmy (GDPR)“) | — |

Trace (Playwright) pre zlyhané boty: `tests/output/traces/*.zip` → `npx playwright show-trace <súbor>`.

## Všetky kontroly

<details><summary>195 kontrol (rozbaliť)</summary>

| Bot | Kde | Kontrola | Výsledok | ms | Detail |
|---|---|---|---|---|---|
| F1-zam2 | Prihlásenie | príprava prihlásenia | ✅ | 3830 🐢 |  |
| F2-zam5 | Prihlásenie | príprava prihlásenia | ✅ | 3837 🐢 |  |
| F1-zam6 | Prihlásenie | príprava prihlásenia | ✅ | 3873 🐢 |  |
| F3-zam3 | Prihlásenie | príprava prihlásenia | ✅ | 3872 🐢 |  |
| F1-zam5 | Prihlásenie | príprava prihlásenia | ✅ | 3878 🐢 |  |
| F3-zam2 | Prihlásenie | príprava prihlásenia | ✅ | 3908 🐢 |  |
| F2-zam2 | Prihlásenie | príprava prihlásenia | ✅ | 3909 🐢 |  |
| F1-zam1 | Prihlásenie | príprava prihlásenia | ✅ | 3926 🐢 |  |
| F2-zam4 | Prihlásenie | príprava prihlásenia | ✅ | 3925 🐢 |  |
| F1-zam4 | Prihlásenie | príprava prihlásenia | ✅ | 3926 🐢 |  |
| F3-zam4 | Prihlásenie | príprava prihlásenia | ✅ | 3925 🐢 |  |
| F1-zam3 | Prihlásenie | príprava prihlásenia | ✅ | 3927 🐢 |  |
| F3-zam5 | Prihlásenie | príprava prihlásenia | ✅ | 3926 🐢 |  |
| F3-zam1 | Prihlásenie | príprava prihlásenia | ✅ | 3926 🐢 |  |
| F2-zam6 | Prihlásenie | príprava prihlásenia | ✅ | 3927 🐢 |  |
| F2-zam3 | Prihlásenie | príprava prihlásenia | ✅ | 3927 🐢 |  |
| F2-zam1 | Prihlásenie | príprava prihlásenia | ✅ | 3930 🐢 |  |
| F3-majitel | Prihlásenie | príprava prihlásenia | ✅ | 3940 🐢 |  |
| F2-majitel | Prihlásenie | príprava prihlásenia | ✅ | 3945 🐢 |  |
| F1-majitel | Prihlásenie | príprava prihlásenia | ✅ | 3951 🐢 |  |
| F2-majitel | Prihlásenie | prihlásenie (všetci naraz) | ✅ | 1190 |  |
| F3-majitel | Prihlásenie | prihlásenie (všetci naraz) | ✅ | 1215 |  |
| F1-zam2 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1281 |  |
| F3-zam4 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1280 |  |
| F1-zam1 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1281 |  |
| F2-zam2 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1281 |  |
| F1-zam3 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1281 |  |
| F2-zam6 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1281 |  |
| F2-zam5 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1283 |  |
| F1-zam4 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1282 |  |
| F2-zam1 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1324 |  |
| F3-zam5 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1326 |  |
| F3-zam3 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1327 |  |
| F1-zam6 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1402 |  |
| F1-zam5 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1401 |  |
| F1-majitel | Prihlásenie | prihlásenie (všetci naraz) | ✅ | 1419 |  |
| F3-zam1 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1464 |  |
| F3-zam2 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1465 |  |
| F2-zam4 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1537 |  |
| F2-zam3 | Prihlásenie | prihlásenie kódom (všetci naraz) | ✅ | 1537 |  |
| F2-zam2 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 342 |  |
| F1-zam3 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 343 |  |
| F3-zam4 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 344 |  |
| F1-zam2 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 344 |  |
| F2-zam6 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 342 |  |
| F1-zam4 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 342 |  |
| F1-zam1 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 344 |  |
| F2-zam5 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 343 |  |
| F3-zam3 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 326 |  |
| F2-zam1 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 327 |  |
| F3-zam5 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 339 |  |
| F2-zam2 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 82 |  |
| F1-zam6 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 304 |  |
| F1-zam3 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 86 |  |
| F1-zam1 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 86 |  |
| F1-zam2 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 87 |  |
| F3-zam4 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 87 |  |
| F2-zam6 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 87 |  |
| F1-zam4 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 87 |  |
| F2-zam5 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 86 |  |
| F1-zam5 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 310 |  |
| F3-zam2 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 249 |  |
| F3-zam1 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 258 |  |
| F3-zam3 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 78 |  |
| F2-zam1 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 78 |  |
| F3-zam5 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 75 |  |
| F2-majitel | Navigácia | preklik sekcie today | ✅ | 553 |  |
| F3-majitel | Navigácia | preklik sekcie today | ✅ | 534 |  |
| F2-zam4 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 217 |  |
| F2-zam3 | Navigácia | zamestnanec nevidí ADMIN ani menu majiteľa | ✅ | 219 |  |
| F1-zam6 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 62 |  |
| F1-zam5 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 64 |  |
| F3-zam2 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 61 |  |
| F1-zam1 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 69 |  |
| F1-zam3 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 71 |  |
| F1-zam4 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 73 |  |
| F1-zam2 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 74 |  |
| F3-zam1 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 64 |  |
| F2-zam4 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 59 |  |
| F2-zam3 | Moje zmeny | rola zamestnanca sa zobrazuje | ✅ | 60 |  |
| F1-majitel | Navigácia | preklik sekcie today | ✅ | 402 |  |
| F1-zam6 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 66 |  |
| F1-zam5 | Moje zmeny | režim "píše majiteľ": bez tlačidiel na píchanie | ✅ | 63 |  |
| F2-majitel | Navigácia | preklik sekcie plan | ✅ | 417 |  |
| F3-majitel | Navigácia | preklik sekcie plan | ✅ | 411 |  |
| F1-majitel | Navigácia | preklik sekcie plan | ✅ | 424 |  |
| F3-zam4 | Moje zmeny | režim stanica: vysvetlenie + osobný QR | ✅ | 596 |  |
| F3-zam5 | Moje zmeny | režim stanica: vysvetlenie + osobný QR | ✅ | 567 |  |
| F3-zam3 | Moje zmeny | režim stanica: vysvetlenie + osobný QR | ✅ | 586 |  |
| F3-zam2 | Moje zmeny | režim stanica: vysvetlenie + osobný QR | ✅ | 586 |  |
| F3-zam1 | Moje zmeny | režim stanica: vysvetlenie + osobný QR | ✅ | 579 |  |
| F2-majitel | Navigácia | preklik sekcie cal | ✅ | 222 |  |
| F3-majitel | Navigácia | preklik sekcie cal | ✅ | 234 |  |
| F1-zam1 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 688 |  |
| F1-majitel | Navigácia | preklik sekcie cal | ✅ | 300 |  |
| F2-majitel | Navigácia | preklik sekcie notes | ✅ | 243 |  |
| F3-majitel | Navigácia | preklik sekcie notes | ✅ | 233 |  |
| F1-majitel | Navigácia | preklik sekcie notes | ✅ | 122 |  |
| F2-majitel | Navigácia | preklik sekcie people | ✅ | 157 |  |
| F3-majitel | Navigácia | preklik sekcie people | ✅ | 167 |  |
| F1-majitel | Navigácia | preklik sekcie people | ✅ | 148 |  |
| F3-majitel | Navigácia | preklik sekcie settings | ✅ | 106 |  |
| F2-majitel | Navigácia | preklik sekcie settings | ✅ | 122 |  |
| F3-majitel | Navigácia | majiteľ nevidí ADMIN prevádzkovateľa | ✅ | 11 |  |
| F2-majitel | Navigácia | majiteľ nevidí ADMIN prevádzkovateľa | ✅ | 9 |  |
| F1-zam3 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 1146 |  |
| F1-zam2 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 1143 |  |
| F1-zam4 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 1145 |  |
| F1-zam6 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 1101 |  |
| F1-zam5 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 1105 |  |
| F1-majitel | Navigácia | preklik sekcie settings | ✅ | 158 |  |
| F1-majitel | Navigácia | majiteľ nevidí ADMIN prevádzkovateľa | ✅ | 12 |  |
| F3-majitel | História | hodiny × sadzba sedia (História, mesiac) | ✅ | 151 | 5 ľudí, max. rozdiel 0.0 min |
| F2-majitel | História | hodiny × sadzba sedia (História, mesiac) | ✅ | 168 | 6 ľudí, max. rozdiel 0.0 min |
| F1-majitel | História | hodiny × sadzba sedia (História, mesiac) | ✅ | 105 | 6 ľudí, max. rozdiel 0.0 min |
| F1-majitel | Plán | plán zmien na týždeň (2 ľudia × 5 dní) | ✅ | 1075 |  |
| F2-zam6 | Moje zmeny (GPS) | GPS mimo polomeru → príchod odmietnutý | ✅ | 2791 🐢 | Zisťujem polohu… \| Si 2224 m od prevádzky, povolený okruh je 100 m. |
| F3-majitel | Plán | plán zmien na týždeň (2 ľudia × 5 dní) | ✅ | 1431 |  |
| F2-majitel | Plán | plán zmien na týždeň (2 ľudia × 5 dní) | ✅ | 1466 |  |
| F1-majitel | Plán | úprava naplánovanej zmeny | ✅ | 713 |  |
| F3-majitel | Plán | úprava naplánovanej zmeny | ✅ | 961 |  |
| F2-majitel | Plán | úprava naplánovanej zmeny | ✅ | 942 |  |
| F1-majitel | Plán | zmazanie zmeny (s potvrdením) | ✅ | 634 |  |
| F2-zam4 | Moje zmeny (GPS) | príchod (všetci z firmy naraz) | ✅ | 1532 |  |
| F2-zam5 | Moje zmeny (GPS) | príchod (všetci z firmy naraz) | ✅ | 1535 |  |
| F2-zam1 | Moje zmeny (GPS) | dvojklik na "Príchod" (nesmie vzniknúť duplikát) | ✅ | 1536 |  |
| F2-zam3 | Moje zmeny (GPS) | príchod (všetci z firmy naraz) | ✅ | 1535 |  |
| F2-zam2 | Moje zmeny (GPS) | príchod (všetci z firmy naraz) | ✅ | 1538 |  |
| F2-zam6 | Moje zmeny (GPS) | príchod (všetci z firmy naraz) | ✅ | 1542 |  |
| F2-majitel | Plán | zmazanie zmeny (s potvrdením) | ✅ | 577 |  |
| F3-majitel | Plán | zmazanie zmeny (s potvrdením) | ✅ | 595 |  |
| F1-majitel | Ľudia | pridanie zamestnanca, sadzba podľa roly | ✅ | 754 |  |
| F2-zam3 | Moje zmeny | omylom ukončená zmena → vrátenie | ✅ | 563 |  |
| F3-majitel | Ľudia | pridanie zamestnanca, sadzba podľa roly | ✅ | 655 |  |
| F2-zam1 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 804 |  |
| F2-zam6 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 818 |  |
| F2-zam3 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 295 |  |
| F1-majitel | Ľudia | zmena sadzby a roly | ✅ | 718 |  |
| F2-majitel | Ľudia | pridanie zamestnanca, sadzba podľa roly | ✅ | 1009 |  |
| F2-zam5 | Moje zmeny | úprava času príchodu zamestnancom (povolené majiteľom) + log | ✅ | 1140 |  |
| F1-majitel | Ľudia | odstránenie zamestnanca (archív, dáta ostávajú) | ✅ | 514 |  |
| F2-majitel | Ľudia | zmena sadzby a roly | ✅ | 630 |  |
| F3-majitel | Ľudia | zmena sadzby a roly | ✅ | 1088 |  |
| F2-zam5 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 662 |  |
| F2-majitel | Ľudia | odstránenie zamestnanca (archív, dáta ostávajú) | ✅ | 538 |  |
| F3-majitel | Ľudia | odstránenie zamestnanca (archív, dáta ostávajú) | ✅ | 592 |  |
| F1-majitel | Ľudia | pridanie a zmazanie roly | ✅ | 1136 |  |
| F2-majitel | Ľudia | pridanie a zmazanie roly | ✅ | 1107 |  |
| F3-majitel | Ľudia | pridanie a zmazanie roly | ✅ | 1125 |  |
| F2-zam2 | Moje zmeny | ten istý účet na 2 zariadeniach – odchod z oboch naraz | ✅ | 3394 🐢 |  |
| F2-zam4 | Moje zmeny | výpadok siete počas píchania a obnovenie | ✅ | 4029 🐢 |  |
| F1-majitel | Poznámky | poznámky: pridať, upraviť, odškrtnúť, zmazať | ✅ | 1859 |  |
| F1-majitel | Ľudia | pozývací odkaz (join link) | ✅ | 56 |  |
| F1-majitel | Nastavenia | QR plagát a odkaz na stanicu | ✅ | 99 |  |
| F2-zam4 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 633 |  |
| F1-majitel | Hlavička | prepnutie jazyka SK → EN → DE → SK | ✅ | 157 |  |
| F1-majitel | Nastavenia → Predplatné | platobný flow (paywall / Whop test) | ✅ | 194 | žiadny plán nemá Whop plan_id → ukázaný bankový prevod |
| F3-majitel | Poznámky | poznámky: pridať, upraviť, odškrtnúť, zmazať | ✅ | 1594 |  |
| F3-majitel | Ľudia | pozývací odkaz (join link) | ✅ | 76 |  |
| F2-majitel | Poznámky | poznámky: pridať, upraviť, odškrtnúť, zmazať | ✅ | 1885 |  |
| F2-majitel | Ľudia | pozývací odkaz (join link) | ✅ | 77 |  |
| F3-majitel | Nastavenia | QR plagát a odkaz na stanicu | ✅ | 130 |  |
| F2-majitel | Nastavenia | QR plagát a odkaz na stanicu | ✅ | 187 |  |
| F3-majitel | Hlavička | prepnutie jazyka SK → EN → DE → SK | ✅ | 188 |  |
| F2-majitel | Hlavička | prepnutie jazyka SK → EN → DE → SK | ✅ | 163 |  |
| F3-majitel | Nastavenia → Predplatné | platobný flow (paywall / Whop test) | ✅ | 278 | žiadny plán nemá Whop plan_id → ukázaný bankový prevod |
| F2-majitel | Nastavenia → Predplatné | platobný flow (paywall / Whop test) | ✅ | 224 | žiadny plán nemá Whop plan_id → ukázaný bankový prevod |
| F2-zam2 | Moje zmeny | ten istý účet na 2 zariadeniach – príchod z oboch naraz | ✅ | 3023 🐢 |  |
| F2-zam2 | Moje zmeny | poznámka zamestnanca k zmene | ✅ | 573 |  |
| F1-majitel | Dnes | majiteľ zapíše príchod 3 ľuďom a 1 odchod | ✅ | 2160 🐢 |  |
| API-bezpecnost | API (bezpečnosť) | neprihlásený (anon key) nečíta žiadne tabuľky | ✅ | 514 | 10 tabuliek prázdnych, cenník (plany) verejný: 14 riadkov (zámer) |
| API-bezpecnost | API (bezpečnosť) | zamestnanec A číta len svoje zmeny (emp_shifts) | ✅ | 43 |  |
| API-bezpecnost | API (bezpečnosť) | zamestnanec firmy A mení zmenu firmy B/C cez RPC → zamietnuté | ✅ | 333 |  |
| API-bezpecnost | API (bezpečnosť) | zamestnanec cez REST nemení ani nemaže dáta (aj svoje) | ✅ | 285 |  |
| API-bezpecnost | API (bezpečnosť) | zamestnanec sa nevie povýšiť na majiteľa ani admina | ✅ | 406 |  |
| API-bezpecnost | API (bezpečnosť) | majiteľ firmy A nečíta dáta firiem B a C | ✅ | 718 |  |
| API-bezpecnost | API (bezpečnosť) | majiteľ firmy A nemení/nemaže dáta firmy B | ✅ | 272 |  |
| API-bezpecnost | API (bezpečnosť) | majiteľ A nevloží zmenu so zamestnancom firmy B | ✅ | 159 |  |
| F3-stanica | Stanica | stanica sa otvorí (?stanica=TOKEN) | ✅ | 2947 🐢 |  |
| API-bezpecnost | API (bezpečnosť) | majiteľ si sám nepredĺži predplatné ani limit | ✅ | 134 |  |
| API-bezpecnost | API (bezpečnosť) | falošný webhook bez podpisu → 401, nič sa nezmení | ✅ | 214 |  |
| API-bezpecnost | API (bezpečnosť) | neplatný / cudzí token stanice | ✅ | 247 |  |
| Auth-registracia | Registrácia | registrácia firmy | ✅ | 3730 🐢 | Supabase test projekt neposlal e-mail (Príliš veľa pokusov. Skús to znova o pár minút.) – účet vytvorený cez admin, pokračujem |
| Auth-registracia | Prihlásenie | prihlásenie pred potvrdením e-mailu → hláška | ✅ | 396 |  |
| Auth-registracia | Registrácia | potvrdenie e-mailu (odkaz) → prvé prihlásenie → firma | ✅ | 1052 |  |
| Auth-registracia | Účet | odhlásenie | ✅ | 97 |  |
| Auth-registracia | Reset hesla | zabudnuté heslo → e-mail → nové heslo | ✅ | 1432 | Supabase test projekt odmietol e-mail (limit vstavaného SMTP) – appka ukázala „Príliš veľa pokusov“; odkaz overený cez token |
| F3-stanica | Stanica | pípnutie QR na stanici: Marek Predavač | ✅ | 3816 🐢 |  |
| Auth-registracia | Prihlásenie | zlé heslo → zrozumiteľná hláška | ✅ | 349 |  |
| Auth-registracia | Účet | zmazanie účtu a firmy (GDPR) | ✅ | 775 |  |
| F3-stanica | Stanica | pípnutie QR na stanici: Nina Predavačka | ✅ | 3822 🐢 |  |
| F3-stanica | Stanica | cudzí zamestnanec (iná firma) na stanici → odmietnuté | ✅ | 4123 🐢 |  |
| F3-stanica | Stanica | neplatný token stanice → jasná chyba | ✅ | 3748 🐢 |  |
| F3-stanica | Stanica | token z QR plagátu nefunguje ako stanica | ✅ | 3780 🐢 |  |
| API-bezpecnost | API (bezpečnosť) | hromadné skúšanie kódov sa zablokuje (20 / 10 min na IP) | ✅ | 598 | zablokované po 13 pokusoch |

</details>
