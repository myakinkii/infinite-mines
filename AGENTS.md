# Notes for agents

How to answer players who ask for routes, maps of the way somewhere, or good seeds. Everything
here runs in Node with the game's own modules (`package.json` has `"type": "module"`), so the
tools see exactly the world the game builds. No browser needed.

| Tool | Answers |
|---|---|
| `tools/route-map.mjs` | "How do I get to X?", "What's on the way?", "How do I collect all the crowns?" |
| `tools/seed-search.mjs` | "Find me a seed where…", new legends, daily/weekly challenges |
| `tools/legend-map.mjs` | a pretty overview of a seed for `docs/LEGENDS.md` (whole area opened, no route) |

## 1. Pin down the world first

A route only means something for one exact world. Get these from the player's link or ask
(one short question): `seed`, `density` (intermediate/expert), `ramp` (gentle/normal/steep),
`goal` (6/7/8 if relics matter). Assume `start=0_0`; the tools start at the origin.

The same seed differs between settings: higher density only adds mines, so towns can shrink or
vanish, and relics can appear, move or disappear. Never reuse a route across settings without
rerunning it. (Far out every ramp saturates near 30%, so far relics are often shared, e.g.
5XD's eight crowns are the same on Intermediate/steep and Expert/steep.)

## 2. Route maps

```sh
node tools/route-map.mjs --seed 5XD --density expert --ramp steep --to "Zir-Zi"
node tools/route-map.mjs --seed 5XD --density expert --ramp steep --to "N7E7 E10" --strategy drop
node tools/route-map.mjs --seed 5XD --density expert --ramp steep --goal 8 --to relics --radius 128 --strategy drop
node tools/route-map.mjs --seed 5XD --density expert --ramp steep --goal 8 --to "N1E3 H2;N7E6 FF15"
```

`--to` takes town names, cell addresses (`N7E7 E10`), `x,y`, or `relics` (every cell showing
`--goal` within `--radius`, nearest first), separated by `;` and visited in that order.
It writes an SVG (`--out`, default `route-<seed>-<setting>-<target>-<strategy>.svg`) and prints
a JSON summary: total guesses and hits, one entry per leg, towns founded on the way (with
guesses so far), each hit with its province, and `openBreaches` (hits in provinces never cleared).

What the simulated player does, so you can explain it honestly:
- It deduces everything it can with `src/solver.js`, everywhere, after every click.
- When stuck it guesses the closed cell with the lowest local mine probability near the
  current target. It never peeks: the seed decides whether the guess opens or explodes, and a
  hit just becomes a known mine (as in the game, play goes on).
- A relic counts once its province is cleared, so a relic leg ends there. An 8 (and any relic
  walled in by mines) is never proven by numbers: it is opened once its ring of mines is proven
  or it is the last unknown cell of its province. In the game that is a 🔮 ping and a click.
- `walk` grows your land towards the target. `drop` clicks blind inside the target's province
  (its least dense cell) and clears that province from there.

It is one honest playthrough with a simple guesser, not an optimum. A good player usually does
somewhat better; the comparison between routes is what holds. Runtime: seconds for one town,
under a minute for eight crowns at radius 128.

### Which strategy to run

- "Route to X" or "what can I reach on the way": `walk`. Also run `drop` when X is far
  (about 60+ cells) and report both: walking leaves breaches along the road but gives a road home
  for garrisons; dropping keeps every hit inside the province you clear anyway.
- "All the relics": run `--to relics` with both strategies and compare totals. Dropping into
  each relic's province was far cheaper on 5XD Expert/steep (≈260 guesses vs ≈700 walking).
- If a leg says `"reached": false`, it hit `--max-guesses` (default 2000): say so.

### Presenting the answer

1. Render a PNG for chat: `rsvg-convert -w 1200 route.svg -o route.png`; look at it before
   sending (labels, window). Send the PNG, and the SVG if they may want it for docs.
2. In words: the legs in order, with the towns along the way and the guesses it took to reach
   them (the town labels are `name · guesses so far`), and the hardest stretch (where the hits
   cluster).
3. The Kingdom consequences, from the JSON:
   - `openBreaches`: provinces where the Sandborn keep coming until cleared — clear them or make
     an offering (100 each). A hit's breach closes when its province is cleared.
   - A dropped-in island has no town at first, so its first hit strikes your heartland.
   - A relic counts only while no possessed town stands in its province (and, for a relic in a
     town's zone, while that zone is yours). Name the towns that stand in a target's province.
4. Spoilers: the map shows the land and the towns; the exact guess cells and which of them hit
   (`hitList`) give the minefield away. Offer them, don't dump them.

### Scouting: learn the roads in a cheaper age

A legend in a hard age (say Dusk) is slow to explore: at 30% mines, two hours to one town.
Its towns and roads mostly exist in easier ages too, on the same cells, so the roads can be
learnt there first:

```sh
node tools/route-map.mjs --seed 5XD --density intermediate --ramp normal --scout-for Dusk --goal 8
```

For every relic of the target age (`--scout-for`, a name like `Dusk` or `Morning Storm`, or
`expert/steep`) the waypoint is the nearest town on the same cell in both ages; the tool walks
to the waypoints in the age played and draws the target relics as dashed stars tied to them.
The JSON lists the waypoints (`relic`, `waypoint`, `cellsApart`).

Which age to scout in: **the same storms, an earlier hour** is the most faithful (Morning Storm
for Dusk), but slow. For 5XD, **Morning** was the sweet spot: the same waypoint as Dusk for 5 of
the 8 crowns, all within 18 cells, the Zir-Zi road at 6 guesses instead of 66. Dawn is nearly free
to walk but its waypoints lie far from the crowns (its big regions break apart later).

## 3. Seed search

```sh
node tools/seed-search.mjs --goal 7 --count 7 --density expert --ramp normal --radius 96
node tools/seed-search.mjs --goal 8 --count 8 --ramp steep --radius 128 --seeds 20000 --top 15
node tools/seed-search.mjs --goal 6 --count 6 --stable 1 --json 1
```

It only asks the seed which cells are mines (nothing is played), scanning `--seeds` seeds in
base-36 order from `--from`. The score is the distance (Chebyshev, cells) of the `count`-th
nearest relic: lower means less land to open. `--stable 1` keeps only relics present on all six
settings, so a legend survives a harder replay. Cost: about 20 ms per seed and setting at
radius 96 (×6 with `--stable`), so 2000 seeds ≈ 40 s.

Distance is only a proxy. For the best few seeds, run `route-map.mjs --to relics` with both
strategies to get the real cost (guesses, hits, breaches), then pick. For a new legend, draw it
with `tools/legend-map.mjs` and add an entry to `docs/LEGENDS.md` (rumours without mechanics,
spoilers below the map, a play link with every URL parameter).

## 4. Daily and weekly challenges (idea, not built)

The pieces are here: a seed from the date (or a search window starting at a date-derived seed),
`seed-search --json` to pick candidates, `route-map` to price them, and a target band per
cadence (say a daily goal 6 ×6 at 20–60 simulated guesses, a weekly goal 7 ×7 or 8 ×8 at a few
hundred). GitHub Pages is static, so a generator would either run in CI and commit a small JSON
(date → link, cost), or run in the browser from the date (seed search is cheap there; the route
simulation takes seconds).

**Playtesting a candidate in the browser: expeditions (hidden params).** Add `kin=N` (1–16) to a
Kingdom link and the 🧭 Solver becomes ⚑ Expedition: tap it, then a place, and N of your kin dig
towards it, up to N proven-safe cells per step, nearest to the flag first, across provinces. They
never guess: when nothing is safe they halt ("…no safe way on — your call"). `fee=N` (0–999)
sets the memories each solver or expedition cell costs (default 3). Both are part of the world's
save slot (`…|kin4|fee5`) and of the log's header; each dig is logged with its price, so replays
are exact. Example: `?seed=5XD&mode=kingdom&rules=live&density=intermediate&ramp=normal&goal=7&kin=4&fee=5`.
