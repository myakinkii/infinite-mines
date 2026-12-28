# Legends of the Sandborn

*Begin with the [prologue](PROLOGUE.md).*

Hand-picked seeds with a story. Every legend starts at the origin (`start=0_0`) in Kingdom mode;
the land, its towns, roads and names are fixed by the seed, so every player walks the same desert.
Rumours are vague on purpose — the maps below are spoilers.

Play links assume the GitHub Pages build at `https://myakinkii.github.io/infinite-mines/`.

Maps are drawn by `node tools/legend-map.mjs` (see the script for options): sand darkens where
mines thicken, green is blank land, dashed tracks are roads, gold towns are **ancient** — they
stand in every age, with the same name — and stars are relics. The ages add dashed towns (gone
by Dusk), ruins of towns that stood at Dawn, blue oases, and each relic's story in brackets.

## The ages of the sand

The desert keeps time. Every grain of land has its hour, and when the hour comes the sand takes
it: a dune rolls in, a stone goes under, a hearth goes cold. The settings are the ages of one
desert — the same seed seen earlier or later — and each age is an hour of one long day:

| | gentle (calm) | normal | steep (storms) |
|---|---|---|---|
| **Intermediate** (morning) | **Dawn** | **Morning** | **Morning Storm** |
| **Expert** (evening) | **Golden Hour** | **Evening** | **Dusk** |

- **The time of day** (the density) is how old the heartland is. Where you wake, it alone
  decides: every morning comes before every evening.
- **The weather** (the ramp) ages the frontier. The fiercer the sandstorms, the faster the far
  lands are buried; far enough out the weather matters more than the hour, and a stormy morning
  is buried deeper than a calm evening.

Dawn is always the first age and Dusk, the evening in the fiercest storm, always the last.
Between them the order depends on where you stand:

| Out from the origin | From earliest to latest |
|---|---|
| where you wake | the three mornings together, then the three evenings |
| up to ~18 cells (the heartland) | Dawn, Morning, Morning Storm, Golden Hour, Evening, Dusk |
| around 32 cells | Dawn, Morning, Golden Hour, Evening, **Morning Storm**, Dusk |
| 64 cells and beyond | Dawn, **Golden Hour**, Morning, Evening, Morning Storm, Dusk |

(The Morning Storm overtakes the Golden Hour at about 19 cells and the Evening at about 28; past
about 55 cells the calm Golden Hour lags behind the Morning.) The legend maps order the ages cell
by cell, so a relic's story is told in the order its own patch of sand lived through them.

After Dusk comes the night, and nothing stands in it. When the Sandborn possess the whole
heartland, pitch-black night consumes the kingdom.

- **Ancient towns** stand in every age. Other towns shrink as the sand closes in; some fall, and
  what remains is a small pocket of open ground — the **ruins**, still bearing the names they had at Dawn.
- **Oases** are small pockets of open ground that never held a town.
- **Relics** change with the sand around them and keep their names. A Shrine half-buried becomes
  a Seal; a Seal walled in on every side becomes a Crown. Some rise out of plain sand in a later
  age, and some are buried for good. Replay a legend in a later age and you will find it moved:
  not because it was wrong, but because time has passed.

### Echoes

The God King remembers every town he has seen in a kingdom, in any age and any save: that is
the journal of its grain. Sand swallows sound, so an echo comes back only where something still
stands, and only when called. With **Echoes: Recall** (the default; `recall=off` in the address
for a clean run), the echoes of the heartland stir from the first click, and clearing a province makes the echoes in the 8 provinces around it stir: a pale ☾
glows on each seat that is a town in this age too (so it is safe to open). Tap it to call the town
back; the road to it still has to be swept. While paused, the province map marks every echo still
to come back with ☾.

How much of a kingdom carries over (towns of `5XD` within 96 cells of the centre still standing
in the later age):

| seen in | Morning | Golden Hour | Evening | Dusk |
| --- | --- | --- | --- | --- |
| Dawn | 37% | 44% | 25% | 20% |
| Morning | — | 79% | 62% | 42% |
| Golden Hour | 74% | — | 55% | 38% |
| Evening | 79% | 74% | — | 66% |

Dawn has the most towns, but they are the furthest from Dusk: scouting there remembers fewer of
the towns that matter at the end of the day.

---

---

## The Six Shrines — `HVM`

*Morning (Intermediate · normal) · goal 6* — [play](https://myakinkii.github.io/infinite-mines/?seed=HVM&mode=kingdom&rules=live&density=intermediate&ramp=normal&goal=6&start=0_0)

> Six shrines ring the place where you wake. Pilgrims say you can hear their bells from the first step.

A short pilgrimage: all six shrines lie within a dozen cells of the origin, around Gi-Kega,
La-Kaanul and Ror-Khubar. A good first legend.

<details><summary>Map (spoilers)</summary>

![The Six Shrines](legends/HVM.svg)

Shrines of Mozam, Kuli and Fazasi (Gi-Kega, N1W1), Gihugom (La-Kaanul, N1E1), Mori and Rabazi (Ror-Khubar, S1W1).
</details>

---

## The Dragon's Lair — `3834`

*Morning (Intermediate · normal) · goal 6* — [play](https://myakinkii.github.io/infinite-mines/?seed=3834&mode=kingdom&rules=live&density=intermediate&ramp=normal&goal=6&start=0_0)

> The road south runs through Lan-Firal, where something old sleeps under the sand.
> Those who walked it say there is one step no one can know — you take it, or you turn back.
> Beyond, Hik-Naakhal keeps four shrines, and a single small stone opens the way.

One shrine waits next to the origin (Rim-Vati). The rest lie south, past the lair.

<details><summary>Map and walkthrough (spoilers)</summary>

![The Dragon's Lair](legends/3834.svg)

- **Shrine of Zahan** — S1E1 C5, by the origin; it opens without guessing once N1E1, S1E2 and N1W1 are swept.
- **The lair** — Lan-Firal (S2W2): one forced 50/50 at CC16 / DD16. Nothing on your side of the border can break it; S3W2 could, at worse odds than the coin flip.
- **The passage** — through Guth-Niba (S3W2) into Rash-Mafan (S3W1) at E10, where the tiny 1 at G8 opens the way east. No guesses after the lair.
- **Hik-Naakhal (S3E1)** — Shrines of Zaamta, Yosadaar, Yoham and Dasath; plus the Shrine of Semak (S2E1 A16). The shrine pair at E7 / D7 needs two forced guesses; after them the province is pure deduction.
</details>

---

## The Sealed Crypts — `5XD`

*Morning (Intermediate · normal) and later · goal 7* — [play](https://myakinkii.github.io/infinite-mines/?seed=5XD&mode=kingdom&rules=live&density=intermediate&ramp=normal&goal=7&start=0_0)

> Beneath Shi-Bida the seals lie sealed. No town was ever raised above them, and none can be.
> The keepers of Shuze remember the way; the bold need no map, only nerve.
> The trail south is not the only one — the east holds seals of its own.

The crypts survive every setting except Intermediate · gentle; on Expert the desert grows
three more seals (Vak-Nathdam, San-Kishis, Va-Sihom).

At Dawn the crypts were shrines — Kafak and Vurmaas still were, and Kukran was plain
sand. At Dusk (Expert · steep) two seals are gone: the Seal of Doki is buried, and the
Seal of Khizan by Vak-Nathdam is walled in on every side and becomes the **Crown of Khizan** —
the first of the Eight Crowns.

<details><summary>Map and walkthrough (spoilers)</summary>

![The Sealed Crypts](legends/5XD.svg)

- **The crypts** — Shi-Bida (S4E1): the Seals of Kafak (H2), Vurmaas (D3), Kukran (F3) and Lashbokra (H4).
  Vurmaas and Kukran sit in a pocket walled by mines: only guesses reach them, and no town can be founded there —
  they count once Shi-Bida is cleared, as long as no possessed town stands there. The ancient town of **Shuze** stands beside them on every setting.
- **Nal-Virak** — the Seal of Yaaran (S3E1 A11), just north of the crypts.
- **The east** — the Seal of Doki (Lir-Dalal, S1E2 GG3, the nearest to the origin), the Seal of Kivak (Kam-Lata, N2E3 E9)
  and the Seal of Vuleno (Duk-Zimrus, N2E4 B9).
</details>

---

## The Eight Crowns — `5XD`

*Dusk (Expert · steep) · goal 8* — [play](https://myakinkii.github.io/infinite-mines/?seed=5XD&mode=kingdom&rules=live&density=expert&ramp=steep&goal=8&start=0_0)

> At Dusk, in the last of the storms, eight crowns lie under the sand around the place where you wake —
> old shrines and seals, walled in on every side. No number will tell you where one rests;
> only the dowser's cone, and the stillness of the stones around it.
> Two sleep side by side in Nor-Khamlam. One waits beyond Zir-Zi, at the edge of the northern storm.

The same desert as the Sealed Crypts, at Dusk. It is long: the crowns lie 42 to 135 cells out.

<details><summary>Map and walkthrough (spoilers)</summary>

![The Eight Crowns](legends/5XD-crowns.svg)

| Crown | Where | Out | Its ages |
|---|---|---|---|
| Khizan | Vak-Nathdam, N1E3 H2 | 42 | Shrine → Seal → Crown |
| Lome | Fi-Zivin, N2W5 DD4 | 74 | sand → Shrine → Crown |
| Life | Rish-Lezi, S6W1 F11 | 91 | sand → Crown |
| Radar | Di-Sanath, S5E5 FF1 | 101 | a Crown in every age |
| Dolur | Nor-Khamlam, S5W6 DD11 | 113 | sand → Crown |
| Linok | Nor-Khamlam, S5W6 DD13 | 114 | sand → Shrine → Seal → Crown |
| Gesha | Taash-Yafus, S7E5 H6 | 124 | Shrine → Seal → Crown |
| Lager | Ma-Shafin, N7E6 FF15 | 135 | Seal → Crown |

- **No crown is ever proven by numbers** — all eight neighbours are mines. Clear its province
  until the ring of eight mines is proven (or the crown is the last unknown cell there), ping to
  be sure, and click.
- **Every crown is sealed**: it counts once its province is cleared, as long as no possessed town
  stands there.
- **Drop in, don't walk.** In simulation (`tools/route-map.mjs`), clearing only each crown's
  province from a blind click inside it took about 260 guesses and 65 hits, every hit inside a
  province about to be cleared; growing the land out to each crown took about 700 guesses and
  180 hits. Linok comes free with Dolur: their rings share a row of mines.
- **The road to Zir-Zi** (for Lager) runs north past Khizan through Faba, Tath-De and the
  Mas-Dova passes, then east by Vofaa and Lakir: about 66 guesses by land.
- **Learn the roads at Morning first.** Every crown has a waypoint: the nearest town that stands
  on the same cell at Morning and at Dusk, 7 to 18 cells from it. At Morning the whole set costs
  about 49 guesses (Zelabi, Nuvutir and Hasmon open with the first click) — then play Dusk
  knowing where you are going.

![The roads to learn at Morning](legends/5XD-crowns-scout.svg)
</details>
