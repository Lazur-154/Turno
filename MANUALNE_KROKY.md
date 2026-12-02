# TURNO – čo musíš urobiť sám (krok po kroku)

Všetko ostatné je hotové v kóde na vetve `dokoncenie-turno`. Tieto kroky vyžadujú tvoje prihlásenie, kľúče alebo rozhodnutie. Rob ich **v tomto poradí**.

> Supabase produkcia = projekt **Pracovne hodiny** (`ezdphdwdqyhcgwfoiivj`). Test = **turno-test** (`zysikjokuoknmnmrpciz`).

---

## 1. Supabase – URL a presmerovania (2 min)

Supabase Dashboard → projekt **Pracovne hodiny** → **Authentication → URL Configuration**:

1. **Site URL**: `https://turno.sk`
2. **Redirect URLs** – pridaj (tlačidlo *Add URL*) každý riadok zvlášť:
   - `https://turno.sk/**`
   - `https://www.turno.sk/**`
   - `http://127.0.0.1:4173/**` (len ak chceš skúšať lokálne)
3. *Save*.

Bez toho nebude fungovať reset hesla (`/reset-hesla/`), potvrdenie e-mailu ani návrat z Google.

## 2. Supabase – e-mailové šablóny po slovensky (5 min)

Supabase → **Authentication → Emails** (záložka *Templates*). Pre každú šablónu: otvor súbor v `supabase/templates/`, skopíruj **celý** obsah a vlož do poľa *Message body (HTML)*:

| Šablóna v Supabase | Súbor | Predmet (Subject) |
|---|---|---|
| Confirm signup | `confirmation.html` | `Potvrď svoj e-mail – Turno` |
| Reset password | `recovery.html` | `Obnovenie hesla – Turno` |
| Change email address | `email_change.html` | `Potvrď zmenu e-mailu – Turno` |

Ulož každú zvlášť (*Save changes*). Tip: tlačidlom *Send test email* si pošli ukážku.

**Odporúčané:** vstavaný Supabase e-mail posiela len pár e-mailov za hodinu a len na adresy členov tímu. Pre ostrú prevádzku nastav vlastné SMTP: **Authentication → Emails → SMTP Settings** (napr. Brevo – mal si ho v pláne; host `smtp-relay.brevo.com`, port 587, login a kľúč z Brevo → *SMTP & API*). Odosielateľ napr. `Turno <noreply@turno.sk>` (doménu treba v Brevo overiť).

## 3. Supabase – bezpečnosť prihlásenia (1 min)

**Authentication → Sign In / Providers → Email**:
- *Confirm email*: **zapnuté**
- *Minimum password length*: **8**
- *Leaked password protection* (HaveIBeenPwned): zapni, ak to tvoj plán dovolí (na free pláne to nemusí byť dostupné).

## 4. Google prihlásenie (10–15 min)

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

## 5. Nasadenie databázových zmien na produkciu

Migrácie sú v `supabase/migrations/` a sú overené v `turno-test`. Na produkciu ich spusti **v tomto poradí** (Supabase → **SQL Editor** → *New query* → vlož celý obsah súboru → *Run*):

1. ~~`20261202000000_baseline.sql`~~ – **NESPÚŠŤAŤ** (to je kópia toho, čo na produkcii už je)
2. `20261202010000_bezpecnost.sql`
3. `20261202020000_ucty.sql`
4. ďalšie súbory podľa dátumu v názve (pribudnú v ďalších fázach – pozri koniec tohto dokumentu)

Každý súbor je samostatná transakcia – ak niečo zlyhá, nič sa nezmení a pošli mi chybu.

> ⚠ **Hneď potom** nasaď aj nový `index.html` (bod 6). Stará appka volá funkcie, ktoré sa zmenili (`emp_start`), a stanica potrebuje nový odkaz.

## 6. Nasadenie appky (GitHub Pages)

Appka je na vetve `dokoncenie-turno`. Keď budeš chcieť ísť naostro: na GitHub otvor Pull Request `dokoncenie-turno → main` a zlúč ho (*Merge*). GitHub Pages ju nasadí sám do 1–2 minút. (Ak chceš, urobím to za teba – stačí povedať.)

## 7. Po nasadení – skenovacia stanica

Z bezpečnostných dôvodov má stanica nový, tajný odkaz (iný ako QR plagát na stene). Na zariadení, ktoré slúži ako stanica:
**Nastavenia → Skenovacia stanica → Otvoriť stanicu** a odkaz si ulož/pripni nanovo. Starý odkaz `?stanica=…` prestane fungovať. QR plagát na stene ostáva platný.
