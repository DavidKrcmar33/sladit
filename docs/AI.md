# AI v aplikaci

Kde a jak Sladit volá jazykový model. Kód je ve složce `src/llm/`. Model volá jen server (a měření), klíč do prohlížeče nikdy nejde.

## Zásada

**Model čte a řeší nejednoznačnost, kód počítá.** Model popíše, co vidí v podkladu nebo ve větě. Kód z toho spočítá konkrétní data, ohlídá nesmysly a rozhodne, čemu věřit. Chyba se nesmí stát potichu: když si aplikace není jistá, řekne to poznámkou, označí směnu jako nejistou, nebo se zeptá.

Samotné hledání termínu dělá program bez AI ([PLANOVAC.md](PLANOVAC.md)).

## Volání modelu

| Kdy                                | Soubor           | Model dostane                                                    | Model vrátí                                    |
| ---------------------------------- | ---------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| Nahrání podkladu                   | `extract.ts`     | Podklady (bez názvů souborů), hledané období, instrukce `skill/` | Strukturální čtení (`ReadingSchema`)           |
| Druhé čtení při nejistotě          | `extract.ts`     | Totéž s pokynem číst nezávisle                                   | Druhé čtení k porovnání                        |
| Odpověď na doptání vlastními slovy | `clarify.ts`     | Shrnutí čtení, otevřené otázky, dnešek, věta                     | Období, volné dny, svátky, místo, opravy bloků |
| Akce z jedné věty                  | `actionDraft.ts` | Dnešek, kalendář na 10 týdnů, věta                               | Název, období, délka, denní okno, místo        |
| Odhad cesty                        | `travel.ts`      | Dvojice názvů míst (nejvýš 30)                                   | Minuty cesty, nebo „nevím“                     |

Společné pro všechna volání:

- **Ploché schéma JSON**, které zvládnou Claude i Gemini. Výstup vždy projde schématem Zod.
- **Neplatná odpověď** se jednou zopakuje se seznamem chyb, druhá je chyba.
- **Text od člověka** je v instrukci označený jako data, ne pokyn.
- **Bez osobních údajů:** jména lidí ani názvy souborů se modelu neposílají. Odhad cesty dostane jen názvy míst, bez jmen a časů.
- **Denní limit:** každé volání se předem započítá (`READ_LIMIT_PER_USER_PER_DAY`, `READ_LIMIT_TOTAL_PER_DAY`).

## Poskytovatelé

`LLM_PROVIDER` vybere Claude (`claude.ts`, `@anthropic-ai/sdk`, výchozí model `claude-opus-5-5`) nebo Gemini (`gemini.ts`, REST). Obě implementace mají stejné rozhraní `GenerateJson` z `model.ts`, takže zbytek kódu poskytovatele nezná. Nastavení čte `config.ts`.

## Čtení podkladu

```
soubory ─► ingest.ts ─► 1 Rozpoznání ─► 2 Strukturální čtení ─► 3 Převod na data ─► 4 Kontroly ─► zdroj
           (prohlížeč)   (model)          (model, stejné volání)   (kód, expand.ts)     (kód, checks.ts)
                                                                                          │
                                                              při nejistotě druhé čtení ◄─┘
```

Vstupní bod je `extractWithReport` v `extract.ts`. Výsledkem je zdroj: celý podklad s vlastním pokrytím, neořezaný na období akce.

### Příprava (`ingest.ts`)

Obrázek a PDF jdou modelu přímo. Z Excelu se vezme jen viditelná část a převede se na text s adresami a barvami buněk. Skryté listy, řádky, sloupce a řádky schované filtrem se neposílají. Když v nich něco bylo, uživatel se to dozví z poznámek ke čtení. Podklady se číslují („Podklad 1:“), název souboru se neposílá, protože v něm bývá jméno.

### Fáze 1: Rozpoznání

První tři pole odpovědi modelu. Model si podklad zařadí dřív, než začne číst, a nestojí to druhé volání. Kód (`triage` v `extract.ts`) na ně reaguje:

| Pole           | Hodnoty                                                      | Co udělá kód                                                                 |
| -------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `documentKind` | `timetable`, `table`, `list`, `message`, `calendar`, `other` | Nic, slouží měření. Výchozí okruh určí značky bloků (většina „ŠK“ je Škola). |
| `readability`  | `good`, `partial`, `unreadable`                              | `unreadable` je chyba `UnreadableSourceError`, `partial` spustí druhé čtení. |
| `people`       | `one`, `many`, `unclear`                                     | `many` nevrátí žádnou směnu a přidá poznámku, `unclear` spustí druhé čtení.  |

### Fáze 2: Strukturální čtení

Model nevrací hotové směny, ale popis podkladu (`ReadingSchema` v `reading.ts`):

| Pole         | Význam                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------ |
| `legend`     | Shrnutí legendy, aby si model ujasnil značení dřív, než začne číst.                        |
| `weekParity` | `calendar`, když podklad říká, že se lichý týden počítá podle kalendáře, jinak `unstated`. |
| `coverage`   | Období, která podklad pokrývá. Prázdné, když to nejde poznat.                              |
| `dated`      | Bloky s konkrétním datem (a dnem v týdnu, jak je u data napsaný).                          |
| `weekly`     | Bloky opakované každý týden: den, `weeks` (`every`, `odd`, `even`), `exceptDates`.         |
| `warnings`   | Co model nepřečetl nebo si není jistý, česky.                                              |

Každý blok má `start`, `end`, `label`, `raw` (přesný text z podkladu), `uncertain`, `source` (kde v podkladu je, třeba `Rozpis!C4`) a nepovinné `location` (učebna s areálem, pracoviště, adresa nebo město). Model vrací všechny bloky, i mimo hledané období, takže zdroj platí i pro jiné akce.

Instrukce jsou v `skill/SKILL.md`, slovník značek v `skill/glossary.md` a vzorové dvojice vstup a výstup v `skill/examples/`. Skládá je `skill.ts`, test `skill.test.ts` hlídá, že příklady odpovídají schématu.

### Fáze 3: Převod na data (`expand.ts`)

Čistá funkce `expandReading(reading, from, to)`:

- **Pokrytí:** úseky z `coverage`. Když chybí, u týdenního vzoru se počítá s hledaným obdobím (a doptání se zeptá), u bloků s datem první až poslední den se směnou.
- **Bloky s datem:** všechny. Den mimo pokrytí se k pokrytí přidá.
- **Týdenní vzor:** opakuje se v každém pokrytém dni kromě výjimek. Blok lichého nebo sudého týdne dostane značku `weeks`, který týden je lichý, se rozhodne až při skládání.
- **Kontrola data:** když u data v podkladu stojí jiný den v týdnu, než na který datum vychází, směna je nejistá.
- **Duplicity:** stejná směna ze dvou souborů se vrátí jednou.

Počítání týdnů a dnů je místo, kde se modely pletou, proto ho dělá kód s testy.

### Fáze 4: Kontroly (`checks.ts`)

Pravidla podezřelou směnu nemažou, označí ji jako nejistou a vysvětlí proč:

| Pravidlo                                        | Proč                                     |
| ----------------------------------------------- | ---------------------------------------- |
| Směna delší než 16 hodin                        | Záměna času nebo spojení dvou směn.      |
| Dvě směny se překrývají                         | Špatně přečtený čas nebo dvojí zápis.    |
| Blok z týdenního vzoru vychází na státní svátek | Pravidelný rozvrh ten den nemusí platit. |
| V hledaném období není žádná směna              | Brání tiché chybě „model nic nenašel“.   |

**Druhé čtení:** když si model nebyl jistý (`partial`, `unclear` nebo nejistý blok), přečte se podklad znovu nezávisle a obě čtení se porovnají (`reconcile`). Shoda je jistá, směna jen z jednoho čtení zůstane jako nejistá a poznámka řekne, na čem se čtení neshodla. Vypíná ho `LLM_VERIFY=off`, jiný model nastaví `LLM_VERIFY_MODEL`.

## Doptání po čtení

Co z podkladu jistě vyčíst nejde, se aplikace zeptá v okně „Doptání k podkladu“. Otázky vznikají pravidly, ne modelem (`findQuestions` v `review.ts`):

| Otázka                  | Kdy vznikne                                          | Odpovědi                            |
| ----------------------- | ---------------------------------------------------- | ----------------------------------- |
| Na jaké období platí?   | Týdenní rozvrh bez data platnosti.                   | Od–do (nejvýš rok), Nevím           |
| Platí i ve svátek?      | Pravidelný blok vychází na státní svátek.            | Ve svátek neplatí, Platí, Nevím     |
| Je to tak?              | Nejistý blok. Stejný text a časy jsou jedna otázka.  | Ano, Jiný čas, Není to směna, Nevím |
| Kde bloky bývají?       | Některé bloky nemají místo. Jedna otázka za podklad. | Místo, Nevím                        |
| Lichý, nebo sudý týden? | Rozvrh má bloky jen v lichých nebo sudých týdnech.   | Lichý, Sudý                         |

Server u zdroje uloží čtení (`basis`) a všechny odpovědi. Po každé odpovědi se zdroj přepočítá od začátku (`buildSource`): odpovědi upraví čtení, pak převod na data, porovnání čtení, opravy bloků a kontroly. Výsledek nezávisí na pořadí odpovědí.

**Vlastními slovy:** věta („platí to od prosince, o Vánocích nepracuju, je to na Kounicově“) jde do `clarify.ts`. Kód z výstupu modelu sestaví stejné odpovědi jako z tlačítek a ověří je. Opravit jde jen blok, na který se aplikace ptá. Nic se neuloží hned: server spočítá, co se změní (`describeChanges`), a člověk to potvrdí.

## Akce z jedné věty

`actionDraft.ts` dostane větu organizátora, dnešek a kalendář na 10 týdnů, takže „příští pátek“ model najde v seznamu a nepočítá ho. Kód časy zaokrouhlí na půlhodiny, období v minulosti posune na dnešek a výsledek ověří stejným schématem jako formulář. Člověk ho před založením vidí ve formuláři.

## Odhad cesty

Když má akce místo, server (`travelRules` v `server/app.ts`) vezme místa bloků účastníků kolem období akce. Dobu cesty pro každou dvojici místo bloku → místo akce hledá nejdřív v tabulce `travel_times`, chybějící dvojice odhadne model (`travel.ts`). Odhad se uloží, na stejnou dvojici se model už neptá. Plánovač pak místo hodinové rezervy kolem bloku počítá s dobou cesty, nejméně 15 minut.

## Jak AI měnit

- **Model čte něco špatně:** uprav `skill/SKILL.md` nebo přidej příklad do `skill/examples/` (dvojice `<název>.txt` a `<název>.json`). Příklad nesmí být z testovací sady v `eval/data/`.
- **Nové pole ve čtení:** přidej ho do `ReadingSchema`, do instrukcí, do příkladů a do `expand.ts`, případně do `checks.ts` (`toShift`), aby se cestou neztratilo.
- **Nová kontrola:** pravidlo do `applyChecks` s testem. Má označit a vysvětlit, ne mazat.
- **Nová otázka doptání:** typ v `SourceQuestionSchema` (`core/schema.ts`), odpověď v `SourceAnswerSchema` (`core/review.ts`), otázka v `findQuestions`, použití odpovědi v `review.ts`, popis pro model v `clarify.ts` a okno `ReviewChat.vue`.
- Po změně pusť `npm test` a po domluvě `npm run eval`. Po změně instrukcí nebo pipeline zvyš `PIPELINE_VERSION` v `eval/run.ts`.

Měření popisuje [TESTOVANI.md](TESTOVANI.md#měření-eval).
