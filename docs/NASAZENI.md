# Nasazení

Jak Sladit běží na internetu a jak ho nastavit znovu. Proměnné prostředí popisuje [SERVER.md](SERVER.md#nastavení).

## Současný stav

| Co              | Jak                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------- |
| Adresa          | https://sladit-production.up.railway.app                                                     |
| Hosting         | Railway, služby `sladit` a `Postgres`, region EU West (Amsterdam)                            |
| Zdroj kódu      | Soukromá kopie repozitáře u jednoho člena týmu, větev `main`. Každý push spustí nasazení.    |
| Model           | Claude (`claude-opus-5-5`), klíč jen v proměnných Railway                                    |
| Přihlášení      | Projekt „Sladit“ v Google Cloudu, režim Testing                                              |
| Kdo se přihlásí | Testovací uživatelé v Google Auth Platform (Audience), kteří jsou zároveň v `ALLOWED_EMAILS` |

**Nový člen týmu:** přidej jeho e-mail do Test users v Google Auth Platform (Audience) a do `ALLOWED_EMAILS` v Railway.

## Railway

Railway sestaví a spustí aplikaci sám (Railpack): `npm install`, `npm run build`, `npm start`. Verzi Node bere z `.nvmrc` (22). Migrace databáze spustí server při startu.

Nastavení od nuly:

1. **Databáze:** v projektu „+ New“, Database, PostgreSQL. Veřejný přístup nezapínej, aplikace se připojí po vnitřní síti.
2. **Služba:** „+ New“, GitHub Repository, větev `main`. V Settings, Networking dej Generate Domain.
3. **Region:** aplikace i databáze ve stejném regionu (EU West).
4. **Proměnné služby:**
   - `NODE_ENV=production`
   - `APP_ORIGIN=https://<adresa služby>` bez lomítka na konci
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
   - `LLM_PROVIDER` a klíč k modelu
   - `TOKEN_ENCRYPTION_KEY`: vyrob ho příkazem `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Po změně je potřeba kalendáře připojit znovu.
   - volitelně `ALLOWED_EMAILS`, `READ_LIMIT_PER_USER_PER_DAY`, `READ_LIMIT_TOTAL_PER_DAY`
5. **Kontrola běhu:** Settings, Deploy, Healthcheck Path `/api/health`. Nová verze se pustí ven, až když server odpovídá.

Změny v Railway se nejdřív jen připraví a projeví se po „Deploy“. Před potvrzením zkontroluj v „Details“, co čeká (pozor, ukazuje i hodnoty klíčů).

Bez kompletního nastavení server nenastartuje a v Deploy Logs řekne proč.

**Zálohy** Railway na plánu Hobby automaticky nedělá. Před ukázkou nebo odevzdáním: `pg_dump "$DATABASE_URL" > zaloha.sql`.

## Google Cloud

Nastavení je v Google Auth Platform. Pro vývoj stačí `GOOGLE_FAKE=1`, Google Cloud není potřeba.

1. **Projekt:** console.cloud.google.com, IAM & Admin, Create a Project.
2. **Kalendář:** APIs & Services, Library, Google Calendar API, Enable.
3. **Obrazovka souhlasu:** Google Auth Platform, Branding, Get Started. Název aplikace, kontaktní e-mail, Audience External.
4. **Testovací uživatelé:** Audience, Test users, Add users.
5. **Oprávnění:** Data Access, Add or remove scopes:
   - `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`,
   - `.../auth/calendar.freebusy`, `.../auth/calendar.app.created` (necitlivá),
   - `.../auth/calendar.events.readonly` (citlivé, kvůli místům událostí).
6. **Klient:** Clients, Create Client, Web application. Authorized redirect URI:
   - vývoj: `http://localhost:5173/api/auth/google/callback`,
   - produkce: `https://<adresa>/api/auth/google/callback`.

   Tajemství klienta se ukáže jen jednou.

**Režim Testing:** přihlásí se nejvýš 100 ručně zapsaných uživatelů. Přihlášení nevyprší, přístup ke kalendáři ano, po 7 dnech. Aplikace to pozná a nabídne kalendář připojit znovu. Po zveřejnění bez ověření by uživatelé kvůli citlivému oprávnění viděli varování o neověřené aplikaci.

Po přidání nového oprávnění musí každý, kdo už kalendář připojený má, ho připojit znovu.

## Co hlídat

- Sestavený frontend v `dist/` nesmí obsahovat žádný klíč. Proměnné s předponou `VITE_` by se do něj dostaly.
- Falešný Google v produkci neexistuje: s `GOOGLE_FAKE=1` a `NODE_ENV=production` server nenastartuje.
- Bez přihlášení vrací API `401`, změny bez správné hlavičky `Origin` `403`.
