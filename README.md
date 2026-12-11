# Sladit

Webová aplikace, která najde společný termín pro skupinu lidí. Každý nahraje svůj rozpis směn nebo rozvrh v jakémkoli formátu (Excel, fotka, screenshot, PDF, text), AI ho přečte a program spočítá, kdy můžou všichni.

Semestrální projekt do předmětu Umělá inteligence.

## Co aplikace umí

- **Můj rozvrh:** nahrání podkladů, čtení modelem, doptání na nejasnosti (tlačítky i vlastními slovy), ruční úprava dne, místa bloků.
- **Akce:** pozvání přátel a skupin, návrhy termínů, jistota termínu, hlasování, výběr vlastního času, nezbytní lidé, nejmenší počet, ideální začátek, odpovědi „jdu / nejdu / jiný termín“, akce z jedné věty.
- **Cesta:** když má akce místo, AI odhadne dobu cesty z místa, kde člověk předtím je, a plánovač s ní počítá.
- **Lidé:** přátelé přes odkaz i e-mail, skupiny, odkaz rovnou do akce.
- **Google Kalendář:** obsazenost (i místa událostí) do rozpisu a zápis domluvených termínů.
- **Soukromí:** ostatní vidí jen „může / nemůže / nevíme“, nikdy směny, časy ani místa.

Poslední měření na vygenerovaných podkladech: 121 ze 121 směn správně, správný termín u 23 z 23 skupin (model `claude-opus-5-5`).

## Spuštění u sebe

Potřebuješ Git a [Node.js](https://nodejs.org) 22 (s nvm stačí `nvm use`). Databáze ve vývoji běží v procesu (PGlite), nic dalšího se neinstaluje.

1. `git clone <adresa repa>` a `cd sladit`.
2. `npm install`.
3. `cp .env.example .env` a vyplň:
   - `GOOGLE_FAKE=1`: falešné přihlášení i kalendář, Google účet nepotřebuješ,
   - klíč k modelu: `LLM_PROVIDER=claude` a `ANTHROPIC_API_KEY`, nebo `LLM_PROVIDER=gemini`, `GEMINI_API_KEY` a `GEMINI_MODEL`. Bez klíče funguje všechno kromě volání AI. Klíč si vyžádej v týmu soukromou zprávou.
4. `npm run dev` spustí frontend (http://localhost:5173) i server (port 8787).
5. Na „Přihlásit přes Google“ zadej libovolný e-mail a jméno. Druhého uživatele přihlas v anonymním okně.

Ukázka bez přihlášení je na http://localhost:5173/?ukazka: běží celá v prohlížeči a nic neukládá.

### Když něco nejde

- **Chyba při `npm install` nebo `npm run dev`:** zkontroluj `node -v`, má být 22.
- **Obsazený port 5173 nebo 8787:** běží starší `npm run dev`, ukonči ho.
- **Čtení podkladu skončí chybou:** chybí nebo nesedí klíč k modelu. Po změně `.env` restartuj `npm run dev`.
- **Chyba databáze:** zastav `npm run dev` a smaž `.local/pglite`.

## Příkazy

| Příkaz              | Co dělá                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| `npm run dev`       | Vývoj: frontend i server s automatickým restartem.                       |
| `npm run build`     | Kontrola typů, sestavení frontendu (`dist/`) a serveru (`dist-server/`). |
| `npm start`         | Spuštění sestavené aplikace.                                             |
| `npm run typecheck` | Kontrola typů.                                                           |
| `npm run lint`      | ESLint.                                                                  |
| `npm run format`    | Prettier.                                                                |
| `npm test`          | Unit a integrační testy (Vitest), model nevolají.                        |
| `npm run test:e2e`  | Scénáře v Chromiu (Playwright).                                          |
| `npm run eval`      | Měření se skutečným modelem, **placené**, jen po domluvě.                |
| `npm run eval:data` | Znovu vygeneruje testovací data.                                         |

Před pushnutím pusť `npm run typecheck`, `npm run lint` a `npm test`.

## Dokumentace

| Dokument                                | O čem je                                                           |
| --------------------------------------- | ------------------------------------------------------------------ |
| [ARCHITEKTURA.md](docs/ARCHITEKTURA.md) | Vrstvy, složky a soubory, hlavní pojmy, cesty dat, zásady v kódu.  |
| [SERVER.md](docs/SERVER.md)             | Nastavení, přihlášení, databáze, API, oprávnění, soukromí, limity. |
| [AI.md](docs/AI.md)                     | Všechna volání modelu, čtení podkladů, doptání, jak AI měnit.      |
| [PLANOVAC.md](docs/PLANOVAC.md)         | Jak se hledá společný termín a jak se domlouvá.                    |
| [TESTOVANI.md](docs/TESTOVANI.md)       | Unit testy, E2E, měření na testovacích datech.                     |
| [NASAZENI.md](docs/NASAZENI.md)         | Railway, Google Cloud, současné nasazení.                          |

## Technologie

Vue 3, TypeScript, Vite, Tailwind CSS 4, Zod 4, ExcelJS. Server: Node 22, Hono, Postgres (`pg`, ve vývoji PGlite). Model: Claude (`@anthropic-ai/sdk`) nebo Gemini (REST). Testy: Vitest, happy-dom, Playwright. ESLint, Prettier.

## Struktura

```
src/
├─ core/       čistá logika: schémata, skládání rozpisu, plánovač (bez Vue a sítě)
├─ contract/   schémata API, sdílí je prohlížeč i server
├─ client/     rozhraní k serveru (HTTP) a server v paměti pro testy a ukázku
├─ llm/        volání modelu: čtení, doptání, akce z věty, odhad cesty
├─ ui/         Vue: stránky a komponenty
└─ session.ts  stav aplikace v prohlížeči
server/        API, pohled na akci, přihlášení, kalendář, databáze a migrace
e2e/           scénáře v Chromiu
eval/          měření a testovací data
docs/          dokumentace
```

Pravidlo závislostí: v prohlížeči `ui → session → client → contract → core`, na serveru `server → llm → core`. Složka `core` neimportuje nic z ostatních.

## Tým

Ondřej Studničný, Radek Dvořák, David Krčmář, Lukáš Řehořek
