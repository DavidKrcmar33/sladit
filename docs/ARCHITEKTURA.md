# Architektura

Jak je Sladit postavený: vrstvy, složky, hlavní pojmy a cesta dat od nahraného souboru po návrh termínu. Podrobnosti k jednotlivým částem jsou v dalších dokumentech (viz [README](../README.md#dokumentace)).

## Přehled

```
prohlížeč                                      server (Node, Hono)                      Postgres
─────────                                      ───────────────────                      ────────
src/ui ─► src/session.ts ─► src/client/http.ts ──HTTPS──► server/app.ts ─► server/db/store.ts ─► tabulky
               │              (fetch, ověření                │  (trasy, přihlášení,
               │               odpovědí schématy)            │   kontrola vlastníka)
               ▼                                             ├─► server/view.ts (pohled na akci)
        src/llm/ingest.ts                                    ├─► src/llm/* ─► model (Claude, Gemini)
        (příprava podkladu)                                  └─► server/calendar/* ─► Google Kalendář

       oba konce sdílejí: src/contract/api.ts (schémata API) a src/core (čistá logika)
```

Frontend i API běží na stejné adrese. Ve vývoji to zařídí proxy ve Vite (`vite.config.ts`), v produkci server podává i sestavený frontend z `dist/`. Díky tomu není potřeba CORS a cookie relace funguje bez triků.

Server je záměrně jednoduchý: jeden proces, Postgres, čisté SQL bez ORM, žádná fronta úloh.

## Vrstvy a pravidlo závislostí

```
prohlížeč:  ui ─► session ─► client ─► contract ─► core
server:     server ─► llm ─► core
                  └─► contract ─► core
```

- `src/core` neimportuje nic z ostatních složek. Je to čistá logika bez sítě, databáze a Vue, takže jde použít v prohlížeči, na serveru i v měření a testuje se bez mocků.
- `src/contract` popisuje tvar dat mezi prohlížečem a serverem. Server jím ověřuje požadavky, prohlížeč odpovědi.
- `src/llm` volá model. Kromě `ingest.ts` (příprava podkladu v prohlížeči) běží jen na serveru a v měření, protože klíč k modelu nesmí do prohlížeče.
- `src/ui` nevolá server přímo, jen přes `session.ts`.

## Složky

### `src/core`: čistá logika

| Soubor            | Co dělá                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `schema.ts`       | Sdílený tvar dat celé aplikace (Zod). Typy se odvozují odsud a nikde se nepíšou podruhé.                     |
| `compose.ts`      | Skládání rozpisu člověka z jeho zdrojů a ručních úprav (okruhy, pokrytí, lichý a sudý týden).                |
| `coverage.ts`     | Práce s pokrytím: seznamy úseků dnů, o kterých rozpis něco říká.                                             |
| `parity.ts`       | Lichý a sudý týden: podle kalendáře, nebo podle odpovědi člověka, platné do nejbližší přestávky ve výuce.    |
| `scheduler.ts`    | Plánovač: kdo kdy může, kandidátní časy, návrhy termínů. Viz [PLANOVAC.md](PLANOVAC.md).                     |
| `sensitivity.ts`  | Jistý, nebo křehký termín: zda se nejlepší návrh může změnit, až se doplní chybějící a nejistá data.         |
| `sharedView.ts`   | Pohled na akci pro jednoho účastníka: o cizích lidech jen „může / nemůže / nevíme“. Používá server i ukázka. |
| `calendar.ts`     | Stav dne v kalendáři podle rozpisu (známý, neznámý, se směnami).                                             |
| `calendarBusy.ts` | Převod obsazenosti z Google Kalendáře na směny v pražském čase.                                              |
| `review.ts`       | Odpovědi na doptání k přečtenému podkladu a klíče otázek.                                                    |
| `newAction.ts`    | Založení akce a změna jejích parametrů.                                                                      |
| `holidays.ts`     | České státní svátky včetně Velikonoc.                                                                        |
| `time.ts`         | Počítání s daty a časy (dny, minuty, týdny).                                                                 |
| `ics.ts`          | Soubor `.ics` s potvrzeným termínem pro lidi bez připojeného kalendáře.                                      |
| `storage.ts`      | Načtení dat uložených v prohlížeči z doby před účty (jednorázové převzetí do účtu).                          |
| `sourceFile.ts`   | Druhy podporovaných souborů.                                                                                 |
| `fixtures.ts`     | Ukázková akce pro ukázku bez přihlášení a testy.                                                             |

### `src/llm`: model

| Soubor                   | Co dělá                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `ingest.ts`              | Příprava podkladu v prohlížeči: obrázek a PDF přímo, z Excelu viditelná část jako text, text beze změny. |
| `extract.ts`             | Čtení rozpisu ve čtyřech fázích, vstupní bod `extractWithReport`.                                        |
| `reading.ts`             | Schéma strukturálního čtení (co model v podkladu vidí).                                                  |
| `expand.ts`              | Převod čtení na konkrétní dny (opakování, výjimky, lichý a sudý týden).                                  |
| `checks.ts`              | Kontroly nezávislé na modelu a porovnání dvou čtení.                                                     |
| `review.ts`              | Doptání po čtení: otázky a přepočet podkladu podle odpovědí.                                             |
| `clarify.ts`             | Odpověď na doptání vlastními slovy (věta → odpovědi).                                                    |
| `actionDraft.ts`         | Akce z jedné věty.                                                                                       |
| `travel.ts`              | Odhad doby cesty mezi místy.                                                                             |
| `skill.ts`, `skill/`     | Instrukce pro čtení, slovník zkratek a vzorové rozpisy.                                                  |
| `model.ts`, `config.ts`  | Společné rozhraní k modelu a nastavení z proměnných prostředí.                                           |
| `claude.ts`, `gemini.ts` | Volání Claude (`@anthropic-ai/sdk`) a Gemini (REST přes `fetch`).                                        |

Podrobně v [AI.md](AI.md).

### `src/contract`, `src/client`, `src/session.ts`

| Soubor              | Co dělá                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `contract/api.ts`   | Schémata požadavků a odpovědí API.                                                                                                        |
| `client/backend.ts` | Rozhraní `Backend`: co aplikace v prohlížeči potřebuje od serveru.                                                                        |
| `client/http.ts`    | Skutečný server přes `fetch`. Odpovědi ověřuje schématy z `contract`.                                                                     |
| `client/memory.ts`  | Server v paměti prohlížeče pro testy a ukázku bez přihlášení (`/?ukazka`). Nic neukládá.                                                  |
| `session.ts`        | Stav aplikace v prohlížeči: kopie dat z účtu, nepřečtené soubory, otevřená stránka, doptání, chyby. Všechny akce uživatele jdou přes něj. |

### `src/ui`: Vue

| Část                 | Co v ní je                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `App.vue`, `main.ts` | Kořen aplikace: přihlášení, postranní panel, otevřená stránka, dialogy.                                                                                                                                                                                                                                                            |
| `pages/`             | Stránky: `MySchedulePage` (Můj rozvrh, nahrání podkladů), `ActionPage` (akce), `FriendsPage`, `SettingsPage`.                                                                                                                                                                                                                      |
| `components/`        | Komponenty. Větší celky: `CalendarGrid` a `MonthGrid` (kalendáře), `DayEditor` (úprava dne), `NewActionDialog` (formulář akce), `ReviewChat` (doptání), `PollPanel` (hlasování), `SlotBanner` (navržený termín), `DayPicker` (výběr vlastního času), `InvitePicker` (výběr pozvaných). Základní: `UiButton`, `UiDialog`, `UiIcon`. |
| `route.ts`           | Otevřená stránka v adrese: `/`, `/akce/<id>`, `/skupina/<id>`, `/pratele`, `/nastaveni`.                                                                                                                                                                                                                                           |
| `format.ts`          | Formátování dat, časů a směn do češtiny.                                                                                                                                                                                                                                                                                           |
| `editedDay.ts`       | Data pro editor dne.                                                                                                                                                                                                                                                                                                               |
| `styles.css`         | Barvy a písmo jako proměnné Tailwindu (`bg-ground`, `text-ink`, `bg-accent` …) a sdílené třídy.                                                                                                                                                                                                                                    |

### `server`

| Soubor                | Co dělá                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `main.ts`             | Spuštění: nastavení, databáze, migrace, napojení modelu a kalendáře, HTTP server.                   |
| `config.ts`           | Nastavení z proměnných prostředí. Při chybě server nenastartuje a řekne proč.                       |
| `app.ts`              | Všechny trasy API, přihlášení, ochrana proti CSRF, limity, volání modelu.                           |
| `view.ts`             | Pohled na akci pro jednoho uživatele: návrhy a jistota ze všech rozpisů, o ostatních jen tři stavy. |
| `reading.ts`          | Kontrola souborů od prohlížeče před čtením (velikost, skutečný typ podle prvních bajtů).            |
| `crypto.ts`           | Šifrování obnovovacích tokenů ke kalendáři (AES-256-GCM).                                           |
| `auth/google.ts`      | Přihlášení přes Google (OAuth 2.0, `state`, PKCE) a falešný Google pro vývoj a testy.               |
| `calendar/api.ts`     | Google Calendar API (obsazenost, místa událostí, zápis) a falešný kalendář.                         |
| `calendar/service.ts` | Synchronizace obsazenosti a zápis potvrzených termínů.                                              |
| `db/db.ts`            | Tenká vrstva nad Postgres (`pg`) a PGlite, seznam migrací.                                          |
| `db/store.ts`         | Všechny dotazy do databáze. Každá metoda nad daty člověka dostává id přihlášeného.                  |
| `db/migrations/`      | SQL migrace `001`–`011`.                                                                            |
| `testing.ts`          | Pomůcky pro testy: aplikace nad PGlite v paměti, falešný Google, prohlížeč s cookies.               |

Podrobně v [SERVER.md](SERVER.md).

### Ostatní

| Složka     | Co v ní je                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `e2e/`     | Scénáře v Chromiu (Playwright) nad sestavenou aplikací. Viz [TESTOVANI.md](TESTOVANI.md).                             |
| `eval/`    | Měření čtení a návrhů na fiktivních podkladech.                                                                       |
| `scripts/` | `dev.mjs` (vývojový běh frontendu a serveru s bezpečným restartem), `profile-db.ts` (měření časů databáze v testech). |
| `public/`  | Statické soubory (ikona).                                                                                             |

## Hlavní pojmy

| Pojem            | Význam                                                                                                                                           | Kde              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| **Podklad**      | Nahraný soubor nebo text s rozpisem: Excel, fotka, PDF, text.                                                                                    | `sourceFile.ts`  |
| **Zdroj**        | Přečtený podklad: směny, pokrytí, poznámky, okruh, případně otázky doptání. Neořezává se na období akce, takže platí pro všechny akce.           | `Source`         |
| **Směna (blok)** | Jeden obsazený úsek: datum, začátek, konec, označení, text z podkladu, nejistota, místo. Může přecházet přes půlnoc.                             | `Shift`          |
| **Pokrytí**      | Dny, o kterých zdroj něco říká. Den mimo pokrytí je „nevíme“, ne volno.                                                                          | `coverage.ts`    |
| **Okruh**        | Do čeho zdroj patří: Práce, Škola, Další práce, Kalendář z Googlu. Den je známý, jen když ho pokrývá každý okruh člověka (kalendář se nepočítá). | `compose.ts`     |
| **Ruční úprava** | Úprava jednoho dne v editoru. Pokrývá přesně svůj den a nové čtení ji nepřepíše.                                                                 | `DayOverride`    |
| **Rozpis**       | Složené zdroje a ruční úpravy jednoho člověka pro období akce. S ním počítá plánovač.                                                            | `PersonSchedule` |
| **Akce**         | Co se plánuje: název, období, délka, denní okno (i víkendové), ideální začátek, nejmenší počet lidí, místo, organizátor a pozvaní.               | `actionFields`   |
| **Návrh**        | Termín s tím, kdo může, kdo ne a o kom nevíme.                                                                                                   | `Proposal`       |
| **Tři stavy**    | Jediné, co o člověku vidí ostatní: může, nemůže, nevíme.                                                                                         | `Attendance`     |
| **Doptání**      | Otázky k přečtenému podkladu (platnost, svátky, nejisté bloky, místo, lichý týden).                                                              | `llm/review.ts`  |

## Cesty dat

### Nahrání podkladu

1. Uživatel na stránce Můj rozvrh vloží soubory. `ingest.ts` je v prohlížeči připraví (z Excelu jen viditelná část jako text).
2. `session.ts` je pošle na `POST /api/people/:id/readings`. Server ověří soubory (`server/reading.ts`), započítá čtení do denního limitu a zavolá `extractWithReport`.
3. Model vrátí strukturální čtení, kód ho převede na dny a zkontroluje. Server uloží zdroj, čtení (`basis`) a otázky doptání.
4. Když má zdroj otázky, otevře se okno doptání. Každá odpověď přepočítá zdroj znovu od čtení (`buildSource`).

### Otevření akce

1. `session.ts` načte `GET /api/actions/:id/view`.
2. Server (`server/view.ts`) vezme rozpisy všech účastníků, kteří pozvánku přijali, a složí je pro období akce (`composeSchedule`).
3. Když má akce místo, server zjistí doby cesty (uložené v `travel_times`, chybějící odhadne AI) a předá je plánovači.
4. `sharedView` spočítá návrhy, jistotu termínu a stav dne každého účastníka. Ven jde jen vlastní rozpis uživatele a o ostatních tři stavy.

### Google Kalendář

Po připojení server čte obsazenost (časy, u událostí i místo) nejvýš jednou za 10 minut a ukládá ji jako zdroj v okruhu „Kalendář z Googlu“. Ten jen přidává „nemůže“ a nepokrývá dny. Potvrzený termín zapíše do kalendáře „Sladit“, který si aplikace sama založí.

## Zásady v kódu

- **Model čte, kód počítá.** Model popíše podklad nebo větu, kód z toho spočítá data a rozhodne, čemu věřit. Výstup modelu vždy projde schématem a kontrolami.
- **Nevíme není volno.** Kde chybí data, plánovač neřekne „může“. Hlídá to náhodný test proti hrubé síle.
- **Soukromí v datové vrstvě.** Každý dotaz nad daty člověka má v podmínce id vlastníka. Cizí rozpisy čte jen výpočet pohledu na akci.
- **Jedno schéma.** Typy se odvozují ze schémat v `core/schema.ts` a `contract/api.ts`. Změny `core/schema.ts` se ohlašují týmu.
- **Testy vedle kódu.** `soubor.ts` má `soubor.test.ts` ve stejné složce.
- **Komentáře a texty česky.** Komentář říká proč, ne co.
