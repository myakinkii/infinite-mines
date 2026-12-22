// Settings, seeded hashing, seeds, and the province/cell notation.

const CONFIG = {
  CHUNK_SIZE: 16,
  BASE_TILE: 34,
  MIN_ZOOM: 0.35,
  MAX_ZOOM: 2.6,
  ZOOM_STEPS: [0.35, 0.45, 0.55, 0.7, 0.85, 1, 1.2, 1.45, 1.75, 2.1, 2.6], // the +/- buttons
  TRAIL_TTL: 420,
  POPUP_TTL: 900,
  // Density grows with distance r (in cells) from the origin:
  //   p(r) = start + (DENSITY_MAX - start) * (1 - exp(-r / ramp))
  // At r = ramp the world is ~63% of the way from start to max.
  DENSITY_MAX: 0.3,
  DENSITY_RAMPS: { gentle: 128, normal: 64, steep: 32 },
  // Closed-tile tint (colours in src/theme.js): start density -> DENSITY_MAX.
  DENSITY_TINT_GAMMA: 0.6, // < 1 makes the early (near-origin) rise visible
  // Pockets: connected open areas, split into towns' zones of influence (see TOWN_MIN_BLANKS).
  LLOYD_ITERS: 6, // centring passes when a big blank region seats several towns
  POCKET_UPDATE_MS: 80,
  POCKET_COUNT: 6, // zone colours (each theme has this many)
  POCKET_TINT_ALPHA: 0.2, // pocket colour blended over the open-tile base
  // Towns come from the land itself, not from the order it was opened in: a blank region
  // (connected blank cells; it always opens all at once) with at least TOWN_MIN_BLANKS
  // blanks seats towns the moment it opens — one per REGION_BLANKS_PER_TOWN blanks
  // (rounded up), spread over the region and centred in their parts. Each town's zone
  // of influence (its cluster) is every open cell closer to it than to any other town.
  TOWN_MIN_BLANKS: 4,
  REGION_BLANKS_PER_TOWN: 30,
  // Garrison = 1 unit per BLANKS_PER_UNIT blank cells in the zone (min 1), granted as
  // the zone grows, to whoever owns the town.
  BLANKS_PER_UNIT: 2,
  // A town is drawn on its own ground: one cell per TOWN_GROUND_BLANKS blanks of its zone
  // (nearest the seat, at most TOWN_GROUND_MAX); the rest of its land is the outskirts.
  TOWN_GROUND_BLANKS: 3,
  TOWN_GROUND_MAX: 12,
  // Each harvested number >= REINFORCE_MIN_DIGIT gives 1 unit to the green town
  // whose cluster holds the number cell (1s give none). Same rule for hits: each
  // number >= REINFORCE_MIN_DIGIT around a hit mine gives the enemy 1 unit.
  REINFORCE_MIN_DIGIT: 2,
  // Kingdom clock: every TICK_MS each green/amber town takes one action
  // (attack > collect > move), starting at the first click.
  TICK_MS: 3000,
  ASSIST_STEP_MS: 450, // the solver opens one cell (or one flood) per step: slow enough to watch
  LAIR_BRIBE: 100, // kingdom: an offering (tap a breach) costs this, plus as much again per offering made in its province
  ASSIST_FEE: 3,
  PING_FEE_STEP: 10, // kingdom: the n-th dowsing ping costs n × 10 resources (classic: free)
  PING_RADIUS: 192, // how far a ping searches for the nearest unopened relic (cells)
  PING_SHOW_MS: 4000, // a dowsing cone stays this long, then fades out
  PING_FADE_MS: 2000, // kingdom: resources per solver click (a typical click opens ~2, pockets pay more)
  // Upkeep ("idle decay"): every UPKEEP_EVERY_SEC seconds, towns of UPKEEP_SIDES lose
  // 1 unit (never below 1). Standing still bleeds the army; collecting refills it.
  UPKEEP_EVERY_SEC: 15,
  UPKEEP_SIDES: ["player"],
  // Festering: every FESTER_EVERY_SEC seconds, grey towns in a chunk that was hit but
  // is not cleared yet gain 1 unit. Waiting to "activate" a hit chunk feeds the enemy.
  FESTER_EVERY_SEC: 15,
  // Live rules: every crater is a lair that raids the nearest town again every
  // LAIR_WAVE_EVERY_SEC seconds until its chunk is cleared. Wave k is
  // (first raid + k * LAIR_GROWTH), so even a crater with no 2+ numbers around it
  // (first raid 0) grows into a threat: there are no safe hits.
  LAIR_WAVE_EVERY_SEC: 15,
  LAIR_GROWTH: 1,
  // The four chunks around the origin. All cleared tainted (amber) at once = the kingdom falls.
  HEARTLAND: [[-1, -1], [0, -1], [-1, 0], [0, 0]],
  // Colours live in src/theme.js.
};

/**
 * 32-bit integer finalizer (lowbias32). Bijective, good avalanche.
 */
function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministic uniform value in [0, 1) for a cell of a given world seed.
 * Order of chunk generation does not matter: same (seed, gx, gy) -> same value.
 */
function cellRandom(seed, gx, gy) {
  let h = mix32((seed ^ 0x9e3779b9) >>> 0);
  h = mix32((h ^ gx) + 0x85ebca6b);
  h = mix32((h ^ gy) + 0xc2b2ae35);
  return h / 4294967296;
}

function randomSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * Notation. A province is a chunk, named by compass from the origin, which sits
 * where four provinces meet: S1E1 holds (0,0), N1E1 is just north of it, S2W1 is
 * two provinces south and one west. Inside a province, cells read like a page
 * (x right, y down): columns A-H then AA-HH (doubled = east half), rows 1-16, so
 * each 8x8 quarter is a chess board. The origin cell is "S1E1 A1".
 */
function provinceName(cx, cy) {
  return (cy < 0 ? `N${-cy}` : `S${cy + 1}`) + (cx < 0 ? `W${-cx}` : `E${cx + 1}`);
}

function cellAddress(gx, gy) {
  const size = CONFIG.CHUNK_SIZE;
  const cx = Math.floor(gx / size);
  const cy = Math.floor(gy / size);
  const lx = gx - cx * size;
  const ly = gy - cy * size;
  const letter = "ABCDEFGH"[lx % 8];
  return `${provinceName(cx, cy)} ${lx < 8 ? letter : letter + letter}${ly + 1}`;
}

/** A seed as players see it everywhere (stats, links, saves, legends): base 36, no padding. */
function formatSeed(seed) {
  return seed.toString(36).toUpperCase();
}

/**
 * Procedural chunk storage, seam stitching, and BFS flood-fill logic.
 */

export { CONFIG, mix32, cellRandom, randomSeed, provinceName, cellAddress, formatSeed };
