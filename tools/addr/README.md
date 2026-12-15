# Address → черга dictionary

Lets the app work out a user's queue from their address instead of asking them to know it.
Every competitor (including the category leader, «Світло», 3.2k ratings) makes the user pick a
region and a черга by hand.

## Why it needs a browser

ДТЕК sits behind an Imperva Incapsula WAF. A plain `fetch` gets a 212-byte JS challenge and no
combination of headers gets past it. Rather than add Playwright — this repo has no dependencies,
and `sources/dtek.mjs` deliberately avoids running its own headless fleet — `chrome.mjs` drives the
already-installed Chrome over the DevTools Protocol using Node's built-in WebSocket. Nothing from npm.

This is **not** part of the 10-minute mirror. The mapping changes about as often as the grid is
re-segmented, so it is a manual or monthly job whose output is committed.

## Endpoints

    POST /ua/ajax  method=getStreets
      city  (kyiv)        -> ["вул. Абрикосова", …]
      oblast             -> {"м. Ізмаїл": ["вул. …", …], …}

    POST /ua/ajax  method=getHomeNum
      city    data[0][name]=street & data[0][value]=<street>
      oblast  data[0][name]=city   & data[0][value]=<settlement>
              data[1][name]=street & data[1][value]=<street>
      -> {"<house>": {sub_type_reason: ["GPV19.1"], …}, …}

One request per **street**, not per address. Works out of season, before any schedule is published.

`sub_type_reason` is a **list**: a building fed by several lines gets one черга per line. In the
Kyiv harvest of 2026-10-01, 6 208 of 50 206 houses (12.4 %, on 449 of 2670 streets) have two or
more, up to four; the oblasts' shares go here once their re-harvests finish. Yasno's own FAQ says
one address can show two schedules, and which line feeds a given flat is known to the ОСББ or
керуюча компанія. A lettered or corpus building is often on a different group from the bare
number (`14` → 51.1 but `14/2` → 3.1 — 2417 such pairs in Kyiv), which is why the app matches house
numbers exactly first.

## Running

    node tools/addr/build-addresses.mjs --region=kyiv
    node tools/addr/build-addresses.mjs --region=odesa        # ~100 min
    node tools/addr/build-addresses.mjs --region=dnipro
    node tools/addr/build-addresses.mjs --region=kyiv-region

Run it from the repo root — the paths are relative. `--limit=N` for a smoke test, `--headful` to watch.
The first progress line only appears after Chrome's cold start (up to ~90 s); that is not a hang. Resumable: existing street files are skipped,
so an interrupted run just carries on.

Because existing files are skipped, a plain run never refreshes a region that is already built.
To re-harvest one, add `--fresh`: it builds into `v1/addr/<region>.new/` and swaps it into place
only once every listed street is in `.new/` — fetched, or, for a name the operator no longer lists,
copied from the last harvest — leaving the replaced copy at `<region>.old/` until someone has
checked the new one. A re-harvest that dies half-way never touches the published region.

`.new/` is resumable, but only by the run that started it: `.harvest.json` inside it records when
that was, whether it was a `--limit` smoke test, and which published lists it was built on. A
`.new/` with no record, a smoke test's under a full run, one more than a day old, or one whose
published lists have changed since is refused — resuming it would swap in streets from two
harvests as one. Delete it to start clean, or pass `--resume` to keep it anyway. Before swapping,
the run also refuses a `.new/` in which many streets that had houses came back empty: ДТЕК answers
some errors with HTTP 200 and `{"result": false}`, and a run that started getting those part-way
would otherwise replace a good region with an empty one (`--allow-emptied` if it really is so).
`.gitignore` and the Hosting `ignore` list in `firebase.json` keep `<region>.new/` and
`<region>.old/` out of commits and deploys, though both sit under `firebase/public`.

    node tools/addr/build-khmelnytskyi.mjs                    # Хмельницька, from the operator's XLSX
    node tools/addr/build-khmelnytskyi.mjs --only Шепетівський   # check one РЕМ, into a temp dir (name as the run prints it)
    node tools/addr/build-khmelnytskyi.mjs --verify           # ~20 requests to their address API
    node tools/addr/write-index.mjs                           # after any build above

Хмельницькобленерго publishes the mapping as one spreadsheet per РЕМ, named with the date the
черги take effect (`…_РЕМ_07122026.xlsx`), and links the set in force from
`hoe.com.ua/page/pogodinni-vidkljuchennja`. The builder reads that page and takes exactly the files
it links to — household lists only, the newest per РЕМ. It used to guess the names (twenty district
names times a few quarter dates) and that failed twice over on 2026-12-07: the operator published
the whole oblast as six enlarged РЕМ under names nobody had guessed, and left October's file of
Хмельницький РЕМ on the server, so the builder would have gone on building one district from a
superseded file. A full run that finds under 80% of the houses already published stops
(`--allow-small`): the page losing a link must not empty a district. On 2026-10-01 `hoe.com.ua`
refused every connection from two different networks outside Ukraine — most likely a geo-block —
and on 2026-12-15 it answered from the same laptop, so the block comes and goes; if it
times out, run it from a Ukrainian connection. `--only` is a check, not a build: it writes to a
fresh temp dir and prints where. Merged over the published region, one РЕМ's file would replace the
houses of every street it shares with another РЕМ by its own and publish the houses a full run
withholds because two РЕМ disagree — so a newly published РЕМ is added by a full run.
`write-index.mjs` only reads what is on disk; it ignores `<region>.new/` and `<region>.old/`.

    node tools/addr/build-cek.mjs                      # ПрАТ «ПЕЕМ «ЦЕК» (Дніпропетровщина вне ДТЕК), from the operator's own page
    node tools/addr/build-cek.mjs --file saved.html    # the same, from a saved copy of the page
    node tools/addr/write-index.mjs                    # after either

ЦЕК's «Визначення черги» page (cek.dp.ua/index.php/cpojivaham/pobutovi-spozhyvachi/viznachennya-chergy.html) inlines the whole
table for its lookup form to filter, as `const locations = {settlement: {street: {house: "Черга 5.2"}}}` — one GET, no request per
street, `robots.txt` `Allow: /`. 14 settlements, 440 streets, 9 049 houses (8 508 on one queue, 541 on several) on 10 November 2026.
The labels: «Черга 2.1 та 6.1» is a house on two lines; a whole «Черга N» with no sub-queue is both N.1 and N.2, because the two carry
different hours on some days (7 November: 2.1 ≠ 2.2); «Група … (АТ "ДТЕК ДЕМ")» is ДТЕК's and is left out (16 houses).

**The page lost its table on 10 November 2026**, some hours after the first read: the script is still there and refers to `locations`,
but nothing declares it any more (the form is broken for the operator's own visitors too). The builder says so and writes nothing
(`const locations` missing, or fewer than 8 settlements and 4 000 houses) rather than replace the dictionary with an empty one. The
dictionary in the repo is built from the copy read before that; run the builder again when the page has its table back, and compare
`write-index.mjs`'s counts. It is the operator's hand-edited page — the same article carries the schedule announcements, created in
2017 — so expect it to change.

    node tools/addr/build-zhytomyr.mjs                 # Житомирська, from the operator's twelve lists (one per підчерга)
    node tools/addr/build-zhytomyr.mjs --from saved/   # the same, from saved 1.html … 12.html (as served, windows-1251)
    node tools/addr/write-index.mjs                    # after either

Житомиробленерго prints, for each підчерга, every street and building on it (`ztoe.com.ua/unhooking-search.php?pidcherga_id=1…12`):
twelve GETs four seconds apart are the whole oblast, `robots.txt` does not disallow the page. First built on 14 November 2026:
1 547 settlements, 14 192 streets, 303 763 houses on one line and 210 on several (published in `x/` only, as for Хмельницька);
every one of the 306 209 house mentions in the lists was then looked up in the written files and found on its line. Only household
rows are read. What the builder tidies, each seen in that run: a village listed under two apostrophes, names typed in capitals,
«N/A» in place of a street type or of the street itself («Без вулиці»), «0»/«000» for "no number", and land of a village council
(«Оліївська сільрада, масив Крок»). It refuses to write fewer than 1 000 settlements or 200 000 houses (`--allow-small`). The lists
change when the operator re-segments its lines — run it again when letters say a house is on another черга, and compare the counts.

## Output

    v1/addr/kyiv/streets.json          ["вул. Абрикосова", …]      index i -> s/<i>.json
    v1/addr/kyiv/s/<i>.json            {"12": "GPV19.1", …}

    v1/addr/odesa/settlements.json     ["Авангардівська ТГ", …]    index c -> c/<c>/
    v1/addr/odesa/c/<c>/streets.json   ["вул. …", …]               index s -> c/<c>/s/<s>.json
    v1/addr/odesa/c/<c>/s/<s>.json     {"1": "GPV2.2", …}

    v1/addr/kyiv/x/<i>.json            {"95": ["GPV5.1", "GPV3.1"], …}
    v1/addr/odesa/c/<c>/x/<s>.json     {"4": ["GPV1.1", "GPV1.2"], …}

    v1/addr/kyiv/aliases.json          {"v": 1, "list": "streets", "n": 2670, "a": [{"k": "Горького", "ty": "вул.", "t": […]}, …]}
    v1/addr/odesa/aliases.json         the same for settlements (list = "settlements", "cities": [c, …])
    v1/addr/odesa/c/<c>/aliases.json   the same for one city's streets

    v1/addr/index.json                 {"kyiv": {"shape": "flat", "streets": 2670, "built": 2670,
                                                 "addresses": 50206, "lines": true, "multiLine": 6208,
                                                 "aliases": true, "aliasKeys": 1056}, …}

One small file per street keeps the phone's onboarding download at ~1 KB instead of megabytes.

### Several lines per house: `x/`

`s/<i>.json` is exactly what app 1.0.2 decodes, `[String: String]`, and must stay that shape: one
черга per house, the **first** line the operator gives. Every line goes to `x/<i>.json`, a sibling
of `s/`, in the operator's order — and only for houses with two or more, and only for streets that
have such a house. A 404 on `x/<i>.json` means "nobody on this street has a second line".

Хмельницька is the exception in one direction: a house the operator lists under two черги is
published in `x/` **only**, not in `s/`. Its spreadsheet gives no order between the two, so there
is no "first" line, and 1.0.2 keeps saying "not found" for it — what it said when these houses
were withheld — instead of presenting one of the two schedules as the whole answer. A house two
different РЕМ files put on different черги is still withheld: that is most likely two villages of
the same name, not one building on two lines.

### `index.json`

Written by `write-index.mjs`, one entry per region: `shape`, `streets`, `built` (streets with an
`s/` file), `addresses` (houses across `s/`) and, for nested regions, `settlements`. A region with
any `x/` file also gets `"lines": true` and `"multiLine"`, the number of houses across its `x/`
files. The app requests `x/` only where `lines` is true; without it, no extra request per street.
A region without `x/` has exactly the entry it had before these fields existed.

### Old and former names: `aliases.json`

People type «Червоноармійська» for вул. Велика Васильківська. `aliases.json` sits next to each list and
says which old name belongs to which row (by index, so it is only as stale as the harvest). It is built by
`node tools/addr/build-aliases.mjs` from reviewed source tables (Верховна Рада acts, council decisions,
uk.wikipedia and OpenStreetMap) and is **not** part of the harvest or the 10-minute mirror; run it after any
`build-addresses.mjs --fresh` swap, then `node tools/addr/check-aliases.mjs`, the publish gate: strict, it also
rebuilds in memory and compares, so a list that grew since the last build is named. The tests run it too, but in
the lenient mode, because they gate the publish of the SCHEDULES and a harvest that appends one street must not
stop that. The file format, the sources, the join rules and the licence are in
[aliases/README.md](aliases/README.md) and [aliases/LICENCE.md](aliases/LICENCE.md).

A region with any `aliases.json` gets `"aliases": true` and `"aliasKeys"`, the number of entries across its
files, in `index.json`; a region without one keeps the entry it had. The app asks for the files only where
`aliases` is set, so `"aliases": false` in `index.json` switches the feature off for a region without a release,
and a bad pair is removed by adding it to `aliases/manual/vetoes.tsv` and rebuilding.

### Indices are permanent

The phone addresses settlements and streets by their **index** in the published list and caches
the list for a day. If a rebuild reordered it — the operator adds a street and everything after it
shifts — a cached list paired with a fresh `s/<i>.json` would show another street's houses, in
every app version already installed. So both builders keep the previous list as it is, append new
names at the end, and leave a name the operator no longer lists in its slot. A list is in
alphabetical (or the operator's) order only until its first rebuild; after that only its tail
grows, so a rebuilt `streets.json` should only ever differ from git at the end.

The slot keeps its index, not necessarily its houses. `build-khmelnytskyi.mjs` empties it — `{}` in
`s/`, no `x/` — for a street and for every street of a village the operator no longer lists: each
quarter's files replace the last, the old черги may have been redrawn, and "not found" sends the
person to pick their черга by hand rather than presenting last quarter's as theirs. A published
list that does not parse stops that builder instead of being rebuilt in a new order; restore it
from git.

`build-addresses.mjs` does the opposite on purpose: a street ДТЕК does not list right now keeps its
last `s/` and `x/`. ДТЕК's street list flickers — on 2026-10-01 Kyiv's gave 2667 names at 09:07
and 2674 at 11:00, two of the "missing" three back — so a name absent from one harvest is far more
often a blip than a rename, while houses rarely change group (0 of 50 177 Kyiv houses did between
2026-09-07 and 2026-10-01). Emptying it would turn a real street into "not found" until the next
harvest. Хмельницькобленерго's quarterly file sets are not a flickering list, hence the difference.

## Status

| region | settlements | streets | addresses | state |
|---|---|---|---|---|
| kyiv | — | 2670 | 50 206 | **re-harvested 2026-10-01** with `x/`: 6 208 houses (12.4 %) on 2–4 lines, 6 169 of them on lines with different schedules; first lines unchanged for every house since 2026-09-07 |
| odesa | 939 | 14 311 | 381 863 | **re-harvested 2026-10-01** with `x/`: 13 973 houses (3.7 %) on several lines; 120 streets ДТЕК did not list that day kept from the last harvest |
| dnipro | 1153 | 18 304 | 472 195 | **re-harvested 2026-10-01** with `x/`: 30 190 houses (6.4 %) on several lines; 4 settlements and 31 streets appended |
| kyiv-region | 1191 | 25 379 | 628 600 | **re-harvested 2026-10-01** with `x/`: 27 021 houses (4.3 %) on several lines; 1 settlement and 15 streets appended |
| khmelnytskyi | 135 | 3050 | 61 437 | 01.07.2026 set, Хмельницький РЕМ only; 930 houses on two or three черги published to `x/` (23 on four to seven withheld, see `MAX_LINES`). Built 2026-10-01 from a Kyiv VPS: `hoe.com.ua` refuses connections from outside Ukraine. The 01.10.2026 set was not published yet |

## Publishing

The dictionary is ~17 900 files but only **6 MB of actual content** — `du` reports ~70 MB because
17 000 files of ~175 bytes each take a whole filesystem block. Firebase counts bytes, so this is
nowhere near the 10 GB storage limit, and Hosting documents no limit on file count.

`v1/addr/**` is served with `max-age=3600` (the schedules keep their 300 s). The schedule rule
`/v1/*.json` does **not** cover these — a `*` glob does not cross `/` — which is why they need
their own rule.

The hour is deliberate. It was a day until 2026-11-09, and a re-harvest then took a day to reach the
phones that had looked at the street before it: the app reads these files through `URLSession.shared`,
whose disk cache keeps a response for its whole `max-age` and survives closing the app. A person who
searched «вул. Нова, 6» in Фастів that morning still got the old single line that evening. A stale
copy now costs at most an hour, and the next request after it is a conditional one (the files carry
an ETag), answered with a 304 and no body.

### Today: one site

`firebase deploy --only hosting` publishes `firebase/public` whole; Hosting has no partial deploy.
So the dictionary rides along with the schedule deploy. That deploy is conditional
(`if: steps.mirror.outputs.changed == 'true'`), so it runs a few times a day rather than every ten
minutes, and the extra hashing is tolerable — but it is still weight on the one deploy that pushes
are sequenced behind.

### After moving to Blaze: split it out

Multi-site Hosting needs the Blaze plan. Once on it:

1. `firebase hosting:sites:create koly-svitlo-addr`
2. `firebase target:apply hosting main koly-svitlo` and `firebase target:apply hosting addr koly-svitlo-addr`
3. Split `firebase.json` into two hosting entries — `main` serving a public dir without `v1/addr`,
   `addr` serving the dictionary — and keep the header rules with their own site.
4. Mirror workflow deploys `--only hosting:main`; the dictionary is deployed by hand or by a
   monthly job with `--only hosting:addr`.
5. Point `RemoteAddressQueueLookup.baseURL` in the app at the new host.

Step 5 is an App Store release, so do it in the same version that ships address lookup rather than
switching hosts under a shipped build.


## Запоріжжя (the city): `build-zaporizhzhia.mjs`

АТ «Запоріжжяобленерго» answers «Дізнатися свою чергу по м. Запоріжжя» with a Google Apps Script of its own, linked from
`www.zoe.com.ua/outage/` (that page opens from a Ukrainian address only; the script itself from anywhere). The page asks the
script for its whole table once and searches it in the browser, so one request reads everything the operator publishes:

    node tools/addr/build-zaporizhzhia.mjs            # the live table
    node tools/addr/build-zaporizhzhia.mjs --from <saved answer of the call> --out <dir>
    node tools/addr/write-index.mjs

First built 14 November 2026: 13 063 rows → 1 077 streets, 35 626 buildings, 205 on two черги. **The city only** — the
dictionary has one settlement, «Запоріжжя»; the district's sheets say «Відключення відсутні» and the rest of the oblast
has no list, so a person from Мелітополь or Вільнянськ is told their town is not found and picks the черга by hand.

How the table is read (the head of the builder has the evidence):

* a «house» is often a group — «22|24», «1–5», «165-247 непарні», «114 п.4-6». A range is one side of the street
  («1–5» is 1, 3, 5) unless the operator says «поспіль» or its ends differ in parity;
* an empty черга is «Не вимикається» and gives none: 3 601 rows. A house with only such rows is not in the dictionary;
* a house under two черги — its own rows, two entrances, or a range over a house listed apart — has both (`x/`);
* a piece that is no house number («149 корпус 1», «119кв8») is left out and printed in the run's last line.

It refuses to write fewer than 800 streets or 6 000 buildings (`--allow-small`). The call is the page's own, not a
documented API, and the operator has replaced the script before: when it answers 404, take the new link from the
operator's page and put it in `SCRIPT`. Rerun when the operator announces new черги (it did on 1 October).

## Regions whose operator answers an address itself

`v1/addr/operators.json` is a list of region ids — today `["mykolaiv"]`. АТ «Миколаївобленерго» publishes its
address chain as a JSON API (`off.energy.mk.ua/api/addr/filii → ns → street → dom → outage-queue`, robots.txt
allows everything): the queue is asked **house by house**, so nothing is harvested here, and the app's phone asks
for the one building it needs when someone sets an address up (`MykolaivAddressLookup.swift`). The file only
switches the feature on: take the id out and the app stops offering «за адресою» for the region, with no release.
It is a file of its own, not an entry of `index.json`, because an older app that found the region there would
offer a search it has no dictionary for.

What the operator's answer holds (3 November 2026): the ГПВ підчерга 1.1–6.2 of most houses, with the ГАВ and
СГАВ numbers beside it; some villages have only СГАВ and no ГПВ (Дмитрівка, Березанська дільниця), some houses
answer nothing (Дмитрівка, Очаківська дільниця). The app says so for such a house and does not guess.
