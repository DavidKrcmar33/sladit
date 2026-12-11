# Server

Serverová část: nastavení, přihlášení, databáze, API, oprávnění a soukromí. Kód je ve složce `server/`. Volání modelu popisuje [AI.md](AI.md), nasazení [NASAZENI.md](NASAZENI.md).

## Proč server

- Klíč k modelu nesmí být v prohlížeči.
- Rozpis patří člověku, ne akci: každý si ho spravuje v účtu a použije ve více akcích.
- Souhlas: každý nahrává svůj rozpis sám, nikdo neposílá modelu rozpisy kamarádů.
- Google Kalendář bez serveru připojit nejde.

## Běh

`server/main.ts` načte nastavení (`config.ts`), otevře databázi, spustí migrace, přepočítá podklady s doptáním (aby se oprava přepočtu projevila i u starých) a spustí Hono na portu `PORT` (výchozí 8787). V produkci podává i sestavený frontend z `dist/` a neznámé adresy vrací jako `index.html`.

Ve vývoji spouští server `scripts/dev.mjs`: po změně v `server/`, `src/core`, `src/contract` nebo `src/llm` starý proces zastaví, počká, až zavře databázi, a pak spustí nový. Server nepouštěj přes `vite-node --watch`, nad adresářem PGlite by běžely dvě instance a databázi by poškodily.

## Nastavení

Všechny proměnné jsou v `.env.example`. Čte je jen server a měření. Žádná nesmí začínat `VITE_`, takové by Vite vložil do aplikace pro prohlížeč.

| Proměnná                                                  | Význam                                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `LLM_PROVIDER`                                            | `claude` nebo `gemini` (výchozí).                                                  |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`                    | Klíč a model Claude, výchozí model `claude-opus-5-5`.                              |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                          | Klíč a model Gemini.                                                               |
| `LLM_VERIFY`, `LLM_VERIFY_MODEL`                          | `off` vypne druhé čtení nejistých podkladů, model pro druhé čtení.                 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                | Klient pro přihlášení přes Google.                                                 |
| `GOOGLE_FAKE`                                             | `1` zapne falešný Google a falešný kalendář. V produkci server s ním nenastartuje. |
| `TOKEN_ENCRYPTION_KEY`                                    | 32 bajtů v base64 pro šifrování tokenů ke kalendáři. Bez něj je kalendář vypnutý.  |
| `APP_ORIGIN`                                              | Adresa aplikace bez lomítka na konci. Podle ní se kontroluje hlavička `Origin`.    |
| `DATABASE_URL`                                            | Postgres. Bez ní (jen mimo produkci) běží PGlite v `PGLITE_DIR` (`.local/pglite`). |
| `ALLOWED_EMAILS`                                          | E-maily oddělené čárkou, které se smí přihlásit. Prázdné = kdokoli.                |
| `READ_LIMIT_PER_USER_PER_DAY`, `READ_LIMIT_TOTAL_PER_DAY` | Denní limity volání modelu (výchozí 30 a 300).                                     |
| `NODE_ENV`                                                | `production` v nasazení.                                                           |

Bez kompletního nastavení server nenastartuje a vypíše, co chybí.

## Přihlášení a bezpečnost

- **Přihlášení:** OAuth 2.0 s autorizačním kódem na serveru, `state` (v databázi i v cookie) a PKCE. Z účtu Google se bere jen `openid email profile`. O kalendář se žádá zvlášť při připojení.
- **Relace:** náhodný token v cookie `HttpOnly`, `SameSite=Lax`, v produkci `Secure`, platnost 30 dní. V databázi je jen otisk tokenu (SHA-256).
- **CSRF:** změny (`POST`, `PATCH`, `PUT`, `DELETE`) server přijme jen s hlavičkou `Origin` rovnou `APP_ORIGIN`, nebo bez ní se `Sec-Fetch-Site: same-origin`.
- **Odkazy s pozvánkou** (do skupiny, přátel, akce): náhodný token 32 bajtů, v databázi jen otisk, platnost 7 dní, jde zrušit. Prohlížeč adresu s tokenem hned přepíše na `/` a token podrží v `sessionStorage` přes přihlášení.
- **Tajemství:** jen v proměnných prostředí serveru, v repozitáři ani v sestaveném frontendu žádné nejsou.

## Databáze

Postgres přes `pg`, ve vývoji a testech PGlite. Dotazy jsou vždy s parametry. Všechny jsou v `server/db/store.ts`.

**Migrace** jsou v `server/db/migrations/` a spouští je server při startu (`migrate` v `db.ts`). Nová změna schématu je nový soubor a nový řádek v seznamu `MIGRATIONS` v `db.ts`. Test `db.test.ts` kontroluje celý seznam. Staré migrace se nemění.

**Data** se ukládají jako text `RRRR-MM-DD`, ne jako typ `date`, aby je ovladač nepřeváděl přes časové pásmo serveru. Obsah nahraných souborů se neukládá, jen přečtené směny a názvy souborů.

| Tabulka                                | Co drží                                                                                                                |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `users`                                | Účet podle Googlu: `google_sub`, e-mail, jméno.                                                                        |
| `sessions`                             | Přihlášení, jen otisk tokenu.                                                                                          |
| `oauth_states`                         | Rozpracované přihlášení: `state` a ověřovač PKCE, platí 15 minut, jen jednou.                                          |
| `people`                               | Rozpis uživatele (`is_self`).                                                                                          |
| `sources`                              | Přečtený podklad (JSON podle `core/schema.ts`), otázky doptání, čtení (`basis`), odpovědi a skryté poznámky.           |
| `day_overrides`                        | Ruční úprava jednoho dne.                                                                                              |
| `actions`                              | Akce: období, délka, okna, ideální začátek, nejmenší počet lidí, místo, organizátor, navržený termín, lhůta hlasování. |
| `action_invites`                       | Pozvánka (`invited`, `accepted`, `declined`), odpověď na termín, protinávrh, nezbytnost, prosba o rozpis.              |
| `action_candidates`, `candidate_votes` | Hlasování o 1–3 termínech a hlasy `yes`, `maybe`, `no`.                                                                |
| `action_links`                         | Odkaz rovnou do akce.                                                                                                  |
| `friendships`                          | Přátelství, dvojice uložená jednou (menší id první).                                                                   |
| `friend_invites`                       | Osobní odkaz do přátel.                                                                                                |
| `friend_requests`                      | Žádost o přátelství podle e-mailu, platí 30 dní, adresát nemusí mít účet.                                              |
| `groups`, `memberships`, `invites`     | Skupiny, členství (`owner`, `member`) a odkazy do skupiny.                                                             |
| `read_usage`                           | Počet volání modelu za den (podle času v Praze) kvůli limitům.                                                         |
| `travel_times`                         | Odhad doby cesty pro dvojici míst (klíč bez ohledu na směr a velikost písmen).                                         |
| `calendar_connections`                 | Připojený kalendář: zašifrovaný obnovovací token, souhlas se zápisem, stav, kalendář „Sladit“, obsazenost.             |
| `calendar_events`                      | Události zapsané z potvrzených akcí, aby šly změnit a smazat.                                                          |

`action_participants` a hosté v `people` z dřívějších verzí v databázi zůstaly, aplikace je nepoužívá.

## API

Vše pod `/api`. Kromě `/health`, `/me` a přihlášení vyžaduje přihlášení. Požadavky a odpovědi popisuje `src/contract/api.ts`.

### Účet

| Trasa                                           | Co dělá                                                  |
| ----------------------------------------------- | -------------------------------------------------------- |
| `GET /health`                                   | Kontrola pro hosting (databáze odpovídá).                |
| `GET /me`                                       | Přihlášený uživatel, nebo `null`.                        |
| `DELETE /me`                                    | Smaže účet a kaskádou všechna jeho data.                 |
| `GET /auth/google`, `GET /auth/google/callback` | Přihlášení přes Google.                                  |
| `GET /auth/fake-google…`                        | Falešný Google (jen s `GOOGLE_FAKE=1`).                  |
| `POST /auth/logout`                             | Odhlášení.                                               |
| `POST /import`                                  | Jednorázové převzetí akcí z prohlížeče z doby před účty. |

### Můj rozpis

| Trasa                                        | Co dělá                                                 |
| -------------------------------------------- | ------------------------------------------------------- |
| `GET /people`                                | Můj rozpis: zdroje a ruční úpravy.                      |
| `PATCH /people/:id`                          | Jméno, které vidí ostatní.                              |
| `POST /people/:id/readings`                  | Přečte podklady modelem a uloží nový zdroj.             |
| `PATCH /people/:id/sources/:sourceId`        | Okruh zdroje, odpověď na lichý týden.                   |
| `DELETE /people/:id/sources/:sourceId`       | Smazání zdroje.                                         |
| `POST /people/:id/sources/:sourceId/answers` | Odpovědi na doptání, zdroj se hned přepočítá.           |
| `POST /people/:id/sources/:sourceId/clarify` | Věta vlastními slovy: AI vrátí návrh změn, nic neuloží. |
| `POST /people/:id/sources/:sourceId/dismiss` | Skrytí poznámky ke čtení.                               |
| `PUT`, `DELETE /people/:id/overrides/:date`  | Ruční úprava dne a její zrušení.                        |

### Akce

| Trasa                                                   | Kdo         | Co dělá                                             |
| ------------------------------------------------------- | ----------- | --------------------------------------------------- |
| `GET /actions`                                          | každý       | Moje akce a pozvánky.                               |
| `POST /actions`                                         | každý       | Nová akce, s `inviteUserIds` rovnou pozve.          |
| `POST /actions/draft`                                   | každý       | Akce z jedné věty: AI vrátí parametry do formuláře. |
| `PATCH`, `DELETE /actions/:id`                          | organizátor | Úprava a smazání.                                   |
| `GET /actions/:id/view`                                 | účastník    | Návrhy, jistota termínu, stav dne ostatních.        |
| `GET /actions/:id/days/:date`                           | účastník    | Všechny začátky dne a kdo v nich může.              |
| `POST /actions/:id/invites`                             | organizátor | Pozvat další lidi.                                  |
| `PATCH`, `DELETE /actions/:id/invites/:userId`          | organizátor | Nezbytný účastník, zrušení pozvánky.                |
| `POST /actions/:id/invites/:userId/remind`              | organizátor | Prosba o rozpis, nejvýš jednou za 12 hodin.         |
| `POST`, `DELETE /actions/:id/links(/:linkId)`           | organizátor | Odkaz rovnou do akce, zrušení.                      |
| `POST /actions/:id/response`                            | pozvaný     | Přijetí, odmítnutí nebo odchod.                     |
| `PUT`, `DELETE /actions/:id/poll`                       | organizátor | Hlasování o 1–3 termínech s lhůtou, zrušení.        |
| `PUT /actions/:id/poll/votes`                           | účastník    | Hlasy.                                              |
| `POST /actions/:id/poll/candidates/:candidateId/choose` | organizátor | Výběr vítěze hlasování.                             |
| `PUT`, `DELETE /actions/:id/confirmed`                  | organizátor | Navržení termínu a jeho zrušení.                    |
| `POST /actions/:id/slot-response`                       | účastník    | Jdu, nejdu, nebo jiný termín.                       |
| `POST /actions/:id/counters/:userId/adopt`              | organizátor | Přijetí jiného termínu od účastníka.                |
| `POST`, `DELETE /actions/:id/calendar`                  | účastník    | Termín do mého Google Kalendáře a jeho odebrání.    |

### Přátelé, skupiny, pozvánky

| Trasa                                                  | Co dělá                                               |
| ------------------------------------------------------ | ----------------------------------------------------- |
| `GET /friends`, `DELETE /friends/:userId`              | Přátelé a moje odkazy, konec přátelství.              |
| `POST`, `DELETE /friends/invites(/:inviteId)`          | Osobní odkaz do přátel, zrušení.                      |
| `POST /friends/requests`                               | Žádost podle e-mailu, nejvýš 20 za 24 hodin.          |
| `POST /friends/requests/:requestId/accept`, `DELETE …` | Přijetí, odmítnutí nebo zrušení žádosti.              |
| `GET`, `POST /groups`, `DELETE /groups/:id`            | Skupiny, nová skupina, smazání (zakladatel).          |
| `POST /groups/:id/leave`                               | Odchod ze skupiny.                                    |
| `POST`, `DELETE /groups/:id/members(/:userId)`         | Přidání přítele, odebrání člena (zakladatel).         |
| `POST`, `DELETE /groups/:id/invites(/:inviteId)`       | Odkaz do skupiny, zrušení.                            |
| `GET /invites/:token`, `POST /invites/:token/accept`   | Náhled a přijetí odkazu do skupiny, přátel nebo akce. |

### Kalendář

| Trasa                              | Co dělá                                                      |
| ---------------------------------- | ------------------------------------------------------------ |
| `GET`, `PATCH`, `DELETE /calendar` | Stav, automatický zápis, odpojení (odvolá přístup u Googlu). |
| `GET /calendar/connect`            | Souhlas s kalendářem u Googlu.                               |
| `POST /calendar/sync`              | Načíst obsazenost hned.                                      |

### Chyby

Chyby mají tvar `{ "error": "česká zpráva", "code": "…" }`.

| Kód          | Význam                               |
| ------------ | ------------------------------------ |
| `limit`      | Vyčerpaný denní limit volání modelu. |
| `unreadable` | Nečitelný podklad, s polem `notes`.  |
| `busy`       | Přetížený model.                     |
| `invite`     | Neplatný nebo prošlý odkaz.          |
| `full`       | Plná skupina (50 členů).             |
| `self`       | Vlastní odkaz do přátel.             |

Kdo do akce nepatří, dostane `404` (neprozradí se, že akce existuje). Pozvaný, který chce udělat něco za organizátora, dostane `403`.

## Pravidla akcí

- Akci vidí organizátor a pozvaní, kteří pozvánku neodmítli. Do výpočtu se pozvaný počítá až po přijetí.
- Pozvat jde přátele a lidi ze skupin, kde je organizátor členem.
- Upravuje, maže, zve a navrhuje termín jen organizátor.
- Navržený termín i protinávrh musí ležet v období a denním okně akce a mít její délku.
- Domluveno je, když jdou všichni. „Nejdu“ termín nezruší, rozhodne organizátor. Nový termín odpovědi vynuluje. Změna období, délky nebo okna termín i odpovědi smaže.
- Odchod ze skupiny ani konec přátelství se akcí netýkají. Zakladatel při odchodu předá skupinu nejdéle přítomnému členovi.

## Soukromí

**Rozpis** (zdroje, směny, místa, ruční úpravy, názvy souborů, poznámky ke čtení) vidí jen vlastník. Každý dotaz nad daty člověka má v podmínce id vlastníka, takže cizí data nejde přečíst ani změnit, ani kdyby trasa zapomněla na kontrolu. Jediná metoda úložiště, která čte cizí rozpisy, je `actionForView` a volá ji jen výpočet pohledu na akci.

**O ostatních účastnících akce** každý dostane jen:

- jméno a odpověď na pozvánku,
- pro každý den období „může / nemůže / nevíme“,
- zda může v návrzích a v jednotlivých začátcích dne (jen uvnitř okna akce),
- u křehkého termínu den, na kterém záleží, bez důvodu,
- zda má nahraný rozpis,
- hlasy v hlasování.

Přátelé a členové společných skupin o sobě vidí jméno a e-mail. Účastník akce, který s druhým není přítel ani ve skupině, vidí jen jméno. Odesílatel žádosti podle e-mailu se nedozví, zda e-mail patří k účtu.

Testy v `server/events.test.ts`, `server/places.test.ts` a v oddílu „cizí data“ v `server/app.test.ts` hledají v odpovědích skutečné časy, označení, text z podkladu, místa a názvy souborů.

**Zbytkové riziko:** kdo smí měnit denní okno akce, mohl by opakovanou změnou odhadnout konec cizí směny. Proto akci upravuje jen organizátor.

## Limity

| Co                         | Limit                                                |
| -------------------------- | ---------------------------------------------------- |
| Volání modelu na uživatele | `READ_LIMIT_PER_USER_PER_DAY` (30), počítá se předem |
| Volání modelu celkem       | `READ_LIMIT_TOTAL_PER_DAY` (300)                     |
| Soubory v jednom čtení     | nejvýš 6, každý do 10 MB, dohromady do 25 MB         |
| Členové skupiny            | 50                                                   |
| Žádosti o přátelství       | 20 za 24 hodin                                       |
| Prosba o rozpis            | jednou za 12 hodin na pozvaného                      |
| Odkazy s pozvánkou         | platnost 7 dní                                       |

Do limitu volání modelu se počítá čtení podkladu, zpráva v doptání, akce z jedné věty i odhad cesty.

## Google Kalendář

- **Oprávnění:** `calendar.freebusy` (kdy je člověk obsazený), `calendar.events.readonly` (z událostí hlavního kalendáře jen začátek, konec a místo) a `calendar.app.created` (zápis jen do kalendáře „Sladit“).
- **Token:** obnovovací token je zašifrovaný (`server/crypto.ts`).
- **Obsazenost** se čte nejvýš jednou za 10 minut na 13 týdnů a ukládá se jako zdroj, který jen přidává „nemůže“. Celodenní a volné události Google jako obsazené nevrací, úkoly (Google Tasks) vůbec.
- **Zápis:** potvrzený termín se zapíše tomu, kdo jde a má zapnutý automatický zápis. Změna termínu událost změní, „nejdu“, zrušení nebo smazání akce ji smaže.
- **Vypršení:** když Google přístup odvolá (v režimu Testing po 7 dnech), připojení se označí jako vypršelé a aplikace nabídne připojit znovu.
- Bez `TOKEN_ENCRYPTION_KEY` je kalendář vypnutý a zbytek aplikace běží.

## Upozornění v aplikaci

E-maily aplikace neposílá. Nová pozvánka, navržený termín a protinávrh se ukážou nahoře v aplikaci a u akce v menu. Prohlížeč jednou za minutu a po návratu do záložky potichu načte akce a přátele, ve skryté záložce nic nestahuje.
