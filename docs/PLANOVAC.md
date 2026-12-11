# Plánovač

Jak Sladit hledá společný termín. Je to obyčejný program bez AI: přesný, opakovatelný a zdarma. Kód je v `src/core/compose.ts`, `src/core/scheduler.ts`, `src/core/sensitivity.ts` a `src/core/sharedView.ts`.

## 1. Skládání rozpisu (`compose.ts`)

`composeSchedule` složí ze zdrojů a ručních úprav jednoho člověka rozpis pro období akce a den před ním i po něm (noční z předvečera blokuje první ráno).

- **Okruhy:** každý zdroj patří do okruhu (Práce, Škola, Další práce). Zdroje stejného okruhu se sčítají. Den je známý, jen když ho pokrývá každý okruh, který člověk má. Rozvrh do 18. 12. a směny do 6. 12. tak dají po 6. 12. „nevíme“, ne volno.
- **Google Kalendář** je okruh, který jen přidává obsazené časy a dny nepokrývá.
- **Ruční úprava dne** pokrývá přesně svůj den a nahradí směny, které ten den začínají.
- **Lichý a sudý týden** (`parity.ts`): podle čísla týdne v roce, když podklad říká „dle kalendáře“, jinak podle odpovědi člověka, platné do nejbližší přestávky ve výuce. Bez odpovědi se počítá s oběma bloky jako s nejistými.
- **Dva zdroje stejného okruhu pro stejné dny** se sečtou a přidá se poznámka (může jít o novou verzi rozpisu).

## 2. Kandidátní časy

Akce má období, délku, denní okno (případně jiné o víkendu, `windowFor`) a nepovinně ideální začátek, nejmenší počet lidí, nezbytné účastníky a místo. `candidateSlots` vyzkouší každý začátek po 30 minutách tak, aby se akce vešla do okna.

## 3. Může, nemůže, nevíme (`attendanceInSlot`)

Pro každého člověka a každý začátek:

- **Nemůže**, když do času zasahuje známý blok i s rezervou kolem:
  - rezerva je doba cesty z místa bloku na místo akce, nejméně 15 minut, když ji známe ([AI.md](AI.md#odhad-cesty)),
  - jinak 60 minut,
  - po noční směně (přes půlnoc) člověk spí do 14:00.
- **Nevíme**, když den není známý, nebo když do času může zasáhnout neznámý sousední den. Nejdelší směna je 12 hodin (zákoník práce), takže směna z neznámého předchozího dne může dosáhnout do dalšího dne.
- **Může** jen tehdy, když nic známého nebrání a nic neznámého nemůže zasáhnout.

„Nevíme“ se nikdy nezmění na „může“. Hlídá to `scheduler.property.test.ts`: pro náhodné rozpisy zkouší každé doplnění neznámých dnů a porovnává výsledek s hrubou silou.

## 4. Návrhy (`findProposals`)

1. Pro každý den se ohodnotí všechny začátky.
2. Vyřadí se ty, kde nikdo nemůže, kde nemůže někdo nezbytný (organizátor je nezbytný vždy), nebo kde je méně lidí než nejmenší počet.
3. Z každého dne se vezme nejlepší čas.
4. Dny se seřadí: víc lidí, kteří můžou → méně lidí, kteří nemůžou → dřívější den. V rámci dne rozhoduje čas nejblíž ideálnímu začátku.
5. Vrátí se tři nejlepší.

Další výstupy pro stránku akce:

- `bestCountPerDay`: kolik lidí nejvíc může v nějakém čase každého dne (přehled nad kalendářem),
- `daySlots`: všechny začátky jednoho dne s tím, kdo může (výběr vlastního času, `GET /actions/:id/days/:date`),
- `dayAttendance`: stav dne každého účastníka v kalendáři akce.

## 5. Jistý, nebo křehký termín (`sensitivity.ts`)

Pro každý čas se spočítají dvě meze účasti: dolní (kdo může, i kdyby chybějící data a nejistá čtení dopadla nejhůř) a horní (kdo by mohl, kdyby dopadla nejlíp). Den nejlepšího návrhu je **jistý**, když žádný jiný den ani v nejlepším případě nepředčí to, co má on v nejhorším. Jinak je **křehký** a aplikace řekne, na kterých dnech a lidech záleží. U cizích lidí bez důvodu (`private`), aby neprozradila jejich rozpis. Žádná pravděpodobnost se nepočítá, jen meze.

## 6. Kde se počítá

- **Akce s dalšími lidmi:** na serveru (`server/view.ts`), protože jen server vidí rozpisy všech. Server předá plánovači i doby cesty.
- **Vlastní akce bez dalších lidí a ukázka:** v prohlížeči stejným kódem (`sharedView.ts`), bez doby cesty.

Ostatní účastníci vždy dostanou jen „může / nemůže / nevíme“.

## 7. Domluva

- Organizátor navrhne termín z návrhů, z výběru dne, nebo spustí hlasování o 1–3 termínech s lhůtou. Hlasy se předvyplní podle rozpisu.
- Účastníci odpoví „jdu“, „nejdu“, nebo navrhnou jiný čas. Organizátor může jiný čas přijmout.
- Domluveno je, když jdou všichni. Potvrzený termín se zapíše do Google Kalendáře tomu, kdo má automatický zápis, ostatní si ho můžou přidat nebo stáhnout jako `.ics`.

## Pravidla (`DEFAULT_SCHEDULING_RULES`)

| Pravidlo                      | Hodnota |
| ----------------------------- | ------- |
| Krok začátků                  | 30 min  |
| Rezerva kolem bloku bez cesty | 60 min  |
| Nejmenší rezerva s cestou     | 15 min  |
| Spánek po noční do            | 14:00   |
| Nejdelší směna                | 12 h    |
| Počet návrhů                  | 3       |
