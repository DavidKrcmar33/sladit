-- Místo konání akce a odhady doby cesty mezi místy.
-- Plánovač podle nich pozná, že kdo má schůzku v Praze ve 13:00, nestihne pivo v Brně ve 14:00.

alter table actions add column location text;

-- Odhad od AI pro dvojici míst (bez ohledu na směr a velikost písmen). Prázdné minuty =
-- místo nejde poznat, plánovač pak počítá s výchozí rezervou. Žádná jména ani časy.
create table travel_times (
  pair_key text primary key,
  minutes integer,
  created_at timestamptz not null default now()
);
