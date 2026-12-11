# Testování a měření

## Přehled

| Příkaz                    | Co spustí                                                            | Stojí peníze |
| ------------------------- | -------------------------------------------------------------------- | ------------ |
| `npm run typecheck`       | Kontrola typů (`vue-tsc`).                                           | ne           |
| `npm run lint`            | ESLint.                                                              | ne           |
| `npx prettier --check .`  | Formátování (`npm run format` ho opraví).                            | ne           |
| `npm test`                | Unit a integrační testy (Vitest).                                    | ne           |
| `npm run test:coverage`   | Totéž s pokrytím do `coverage/`.                                     | ne           |
| `npm run test:e2e`        | Scénáře v Chromiu nad sestavenou aplikací (Playwright).              | ne           |
| `npm run test:profile-db` | Časy otevření PGlite, migrací a scénářů ve dvou integračních sadách. | ne           |
| `npm run eval`            | Měření čtení a návrhů na fiktivních podkladech se skutečným modelem. | **ano**      |

Před pushnutím pusť typecheck, lint, prettier a `npm test`. Testy model nevolají. `npm run eval` volá placený model, pouštěj ho jen po domluvě v týmu.

## Unit a integrační testy (Vitest)

Testy leží vedle kódu (`soubor.ts` → `soubor.test.ts`).

| Kde                    | Co testuje                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`            | Čistou logiku: skládání, plánovač (i náhodný test proti hrubé síle), jistotu termínu, paritu, svátky, čas.                                         |
| `src/llm/`             | Převod čtení na data, kontroly, doptání, instrukce a příklady, převod odpovědí modelu. Model je vždy falešný.                                      |
| `src/ui/`              | Komponenty v `happy-dom`.                                                                                                                          |
| `src/session*.test.ts` | Stav aplikace v prohlížeči nad serverem v paměti nebo skutečným serverem.                                                                          |
| `server/`              | API nad PGlite v paměti s falešným Googlem a modelem (`server/testing.ts`): oprávnění, soukromí, akce, skupiny, přátelé, kalendář, doptání, místa. |

Pomůcky pro testy serveru jsou v `server/testing.ts`: `testServer(...)` vytvoří aplikaci s databází v paměti a nahraditelným čtením, doptáním, návrhem akce a odhadem cesty, `browser(app)` je prohlížeč s cookies a metodou `login`.

Testy soukromí (`server/events.test.ts`, `server/places.test.ts`, oddíl „cizí data“ v `server/app.test.ts`) hledají v odpovědích pro ostatní účastníky časy, označení, text z podkladu, místa a názvy souborů. Při změně toho, co server vrací, je udržuj.

Na pomalém disku pomůže `npx vitest run --maxWorkers=3`.

## E2E (Playwright)

Před prvním během nainstaluj prohlížeč: `npx playwright install chromium`.

`e2e/build.ts` sestaví aplikaci a `e2e/server.ts` ji spustí nad databází v paměti s falešným Googlem a falešným čtením. Text podkladu řídí, co čtení vrátí: „Lichá úterý“ dá rozvrh s otázkami doptání, „Nečitelný rozpis“ chybu nečitelnosti, „Model je vytížený“ přetížení. Server má posuvné hodiny (`advanceDays`) a podává aplikaci i pro adresy stránek jako v produkci.

Scénáře:

| Soubor                  | Co ověřuje                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `schedule.spec.ts`      | Nahrání podkladu, chyby čtení a limity, dvojí odeslání, doptání, parita, oprava vlastními slovy. |
| `actions.spec.ts`       | Validace a úprava akce, pozvánky, soukromí tří stavů, odpovědi na termín, protinávrh.            |
| `relationships.spec.ts` | Přátelé, žádosti, odkazy přes přihlášení, role ve skupině, změna jména, smazání účtu.            |
| `calendar.spec.ts`      | Povolení kalendáře, synchronizace, odpojení, zamítnutý souhlas a vypršení.                       |
| `session.spec.ts`       | Povolené účty, odhlášení, vypršení relace, převzetí dat z prohlížeče, ukázka, opakované načtení. |

Společné kroky (přihlášení, nahrání, založení akce) jsou v `e2e/helpers.ts`. Selektory hledají podle textů a popisků, které vidí uživatel, takže změna textu v rozhraní znamená úpravu testu.

## Měření (eval)

`npm run eval` přečte testovací rozpisy z `eval/data/schedules/` modelem, porovná je se správnými směnami (`expected.json`) a ověří, zda se správný termín objeví mezi třemi návrhy ve skupinách z `eval/data/scenarios/`.

Měří:

- **správně přečtené směny** (recall a precision, i podle formátu),
- **správný termín** mezi třemi návrhy,
- **rozpoznání** typu podkladu,
- **druhé čtení:** kolikrát se spustilo a kolik neshod našlo,
- **chybné směny bez označení nejistoty:** tiché chyby, cíl 0,
- **falešné „může“** v návrzích proti správným směnám, cíl 0,
- **jistý termín:** ve skupinách se schovají rozpisy jednomu nebo dvěma lidem a verdikt „jistý“ nesmí po odkrytí vyjít jinak, cíl 0 porušení.

Přepínače:

- `npm run eval -- --expected-only` počítá jen plánovač nad správnými směnami, bez modelu,
- `npm run eval -- --only s01,s05` měří jen vybrané rozpisy,
- `npm run eval -- --no-cache` ignoruje uloženou cache.

Výsledky jsou v `eval/results/<datum>.md` a `.json`. Surové odpovědi modelu se ukládají do `eval/results/cache/requests/` podle obsahu dotazu, takže změna kódu (`expand`, `checks`, `compose`) se přepočítá zdarma. `PIPELINE_VERSION` v `eval/run.ts` vynutí nové odpovědi pro stejné dotazy.

**Testovací data** vyrábí `npm run eval:data` (jen macOS, používá `cupsfilter` a `sips`): rozpisy `s01`–`s25` a skupiny `g01`–`g23`. Správné směny jsou zdroj pravdy, z nich se vykreslí podklad (xlsx, text, PDF, PNG) i `expected.json`. Už vykreslené podklady se nepřepisují, aby zůstala platná cache, `-- --force` vykreslí vše znovu.

| Skupiny     | Co ověřují                                                        |
| ----------- | ----------------------------------------------------------------- |
| `g01`–`g10` | Běžné skupiny 4–6 lidí na týden.                                  |
| `g11`–`g20` | Skupiny 5–8 lidí, kde termín pro všechny neexistuje.              |
| `g21`–`g23` | Studenti s lichými a sudými bloky v různých časech (`s23`–`s25`). |

Skutečnou anonymizovanou fotku přidej do vlastní složky v `eval/data/schedules/` jako `input.jpg` nebo `input.png` s ručně ověřeným `expected.json` a `meta.json` s `"format": "photo"`. Osobní podklady patří do `eval/data/local/`, která se do gitu nedává.

**Jak čísla číst:** podklady jsou vygenerované (čistý text, tabulky a z nich vykreslené PDF a snímky). Není mezi nimi rozmazaná fotka ani rukou psaný rozpis, takže 100 % znamená, že pipeline nechybuje na čistých podkladech, ne že nechybuje nikdy.
