# Infinite Sands

An endless, no-flag minesweeper in which a lost desert kingdom rises from the sand.
You sweep, and every cell you open brings a little more of it back: towns return to the
land, gather what you harvest and defend themselves against the Sandborn your mistakes
disturb. You don't command them — you remember, and watch. Every world grows from a
seed, a single grain of sand, and the same grain raises the same desert for everyone,
which is what makes [legends](docs/LEGENDS.md) possible.

*God King, your kingdom has vanished. Desert took it…* — read the [prologue](docs/PROLOGUE.md).

100% vibe-coded. With great love and respect to the classic one.

**Play:** https://myakinkii.github.io/infinite-mines/

## How it plays

- **Sweep without flags.** Tap to open, swipe to open a line. Hits don't end the game.
  Mines thicken the farther you go from the origin.
- **Provinces.** The world is cut into 16×16 provinces, named from the seed (*Shi-Bida*, *Hath-Sarun*…)
  and coded by compass from the origin (`S4E1` = 4th row south, 1st column east). Cells inside are
  `A1`…`HH16`, top-left first.
- **Kingdom mode.** Open blank land and the towns that stood there rise again — fixed by the land
  itself, never by the order you open it. Each town rules the cells nearest to it, roads link touching
  zones, and garrisons grow with blank land. Every tick each town collects the cleared mines on its
  land, harvesting their numbers into memories and reinforcements — the possessed ones too.
- **The Sandborn.** Jinn of the sand. Hit a mine and you disturb them: they strike your nearest town
  and strike from the breach 15 s after the hit (time to pay), then every 15 s until its province is cleared, each strike as strong
  as the hits your kingdom has made so far, less the calm you have spent: restoring a province calms it by
  1 per 6 at once, and charges its 7s and 8s with 8 and 64 calm, which tapping spends when you choose. Towns they take
  are possessed (amber), and possessed towns march on your heartland. You give no orders: your
  towns exorcise what they can beat on their own. What you can do is tap a breach and make an
  offering (as many memories as the strike: every hit raises both) so they
  withdraw for good.
- **Relics.** Set a goal (6, 7 or 8) and collect that many cells showing that digit — Shrines,
  Seals or Crowns, each with a name. A relic counts once its province is cleared and it is yours
  (inside your town's zone, or, if sealed in a pocket too small for a town, while no possessed town
  stands in its province).
- **The kingdom falls** when the Sandborn possess all four heartland provinces around the origin.

### The dock

| | |
|---|---|
| ↻ | New world (mode, rules, goal, density, ramp, seed, start) |
| ❚❚ | Pause — the board freezes; pan and zoom, or open the full-screen **🗺 Map** |
| ⌖ | Back to the origin |
| ⚙ | View: roads, clusters (zones), seams (province grid), the corner map |
| ? | Help |
| 🔮 | *(Kingdom)* Dowse: tap a spot on land you have opened, a compass cone points towards the nearest unopened relic (10, 20, 30… memories) |
| 🧭 | *(Kingdom)* Solvers: 🧭 then a province marks it, and a solver opens every provably safe cell there, slowly (3 memories a click), waiting for your guess when stuck. One solver to start, one more each time your towns double from 16 (16, 32, 64 …); 🧭 twice unmarks all |

On desktop the **province map** sits in the corner (key **M**): click or drag to move, scroll to zoom.

## Settings and links

Everything is in the URL, so a link is a challenge:

| Parameter | Values |
|---|---|
| `seed` | up to 7 base-36 characters, e.g. `5XD` |
| `mode` | `kingdom`, `classic` |
| `rules` | `live` (towns act at once, hits stir the Sandborn) or `chunks` (decided when a province is cleared) |
| `density` | `intermediate` (15.6% at the origin) or `expert` (20.6%) |
| `ramp` | `gentle`, `normal`, `steep` — how fast density climbs towards 30% (the sandstorms: see [the ages](docs/LEGENDS.md#the-ages-of-the-sand)) |
| `goal` | `0` (endless), `6`, `7`, `8` |
| `start` | first click, e.g. `0_0`, applied on load |
| `theme` | `night`, `desert`, `storm` — colours only; also in View settings, kept on the device |

**Saves.** Every world (seed, mode, rules, density, ramp, goal) has one slot in the browser's
local storage, saved after each move as its action log; opening a saved world continues it,
starting it again from New world replaces it, and New world → 💾 Saves lists them all. Continuing replays the log, visibly, as the loading
screen (actions that no longer apply under newer rules are skipped and counted).

Example: `?seed=5XD&mode=kingdom&rules=live&density=intermediate&ramp=normal&goal=7&start=0_0`

Each density and ramp is an *age* of the same desert, from **Dawn** (Intermediate · gentle) to
**Dusk** (Expert · steep) — see [the ages](docs/LEGENDS.md#the-ages-of-the-sand).
Higher density only *adds* mines, so a harder setting is the same desert, more broken: towns on
untouched land stay (with their names), others shrink or vanish, and new relics can appear.

## Legends of the Sandborn

[docs/LEGENDS.md](docs/LEGENDS.md) — named seeds with rumours and (spoiler) maps:
*The Six Shrines*, *The Dragon's Lair*, *The Sealed Crypts*, *The Eight Crowns* —
and how the desert changes from age to age (each difficulty setting is the same desert, later).

Maps are drawn with the game's own code:

```sh
npm run legend-map -- --seed 5XD --density intermediate --ramp normal --goal 7 \
  --radius 64 --title "The Sealed Crypts" --out docs/legends/5XD.svg
```

## Logs and reruns

Every game is recorded as an action log, and the game is fully deterministic, so a log reruns
exactly. In the browser console:

```js
game.log           // the log: settings + events (clicks tagged d deducible / g guess / b blind / m mine)
game.exportLog()   // download it as JSON
game.replay(log)   // rerun it from scratch (ends paused)
```

## Development

No build step is needed to play: GitHub Pages serves the files as they are (ES modules).

```sh
npm install
npm run dev        # Vite dev server
npm run build      # optional production bundle
```

| File | What it holds |
|---|---|
| `src/config.js` | settings, seeded hashing, province/cell notation |
| `src/theme.js` | themes: every colour of the board and the page |
| `src/saves.js` | saved games (localStorage slots of action logs) |
| `src/world.js` | the infinite minefield in 16×16 chunks |
| `src/grid.js` | grid helpers: lines, components, distance fields |
| `src/realm.js` | towns, zones, roads, garrisons, the Sandborn, the kingdom tick |
| `src/solver.js` | deduction-only solver (the 🧭 crew, click tags) |
| `src/names.js` | seed-based names for provinces, towns and relics |
| `src/minimap.js` | the province map |
| `src/renderer.js` | drawing the board |
| `src/input.js` | taps, swipes, pan and zoom |
| `src/game.js` | the app: HUD, dock, loop, dowsing, logs |
| `tools/legend-map.mjs` | legend maps (SVG) |
| `tools/route-map.mjs` | routes: a simulated honest player walks or drops in to towns, cells or relics (SVG + JSON); `--scout-for` maps the roads to learn in an easier age for a legend in a harder one |
| `tools/seed-search.mjs` | seeds whose relics lie close to the origin |

Agents answering players (routes, maps, seeds): see [AGENTS.md](AGENTS.md).

## License

See [LICENSE](LICENSE).
