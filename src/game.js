import { solveProvince, classifyCell } from "./solver.js";

const CONFIG = {
  CHUNK_SIZE: 16,
  BASE_TILE: 34,
  MIN_ZOOM: 0.35,
  MAX_ZOOM: 2.6,
  TRAIL_TTL: 420,
  POPUP_TTL: 900,
  // Density grows with distance r (in cells) from the origin:
  //   p(r) = start + (DENSITY_MAX - start) * (1 - exp(-r / ramp))
  // At r = ramp the world is ~63% of the way from start to max.
  DENSITY_MAX: 0.3,
  DENSITY_RAMPS: { gentle: 128, normal: 64, steep: 32 },
  // Closed-tile tint ramp: start density -> DENSITY_MAX.
  DENSITY_TINT: ["#21262d", "#2c2650", "#4a1f35"],
  DENSITY_TINT_GAMMA: 0.6, // < 1 makes the early (near-origin) rise visible
  // Pockets: connected open areas, split into towns' zones of influence (see TOWN_MIN_BLANKS).
  LLOYD_ITERS: 6,
  POCKET_UPDATE_MS: 80,
  POCKET_COLORS: ["#58a6ff", "#3fb950", "#bc8cff", "#ffa657", "#39c5cf", "#f778ba"],
  POCKET_TINT_ALPHA: 0.2, // pocket colour blended over the open-tile base
  // Towns sit on blank (0) cells: buildable land. A pocket founds a town once it has
  // at least TOWN_MIN_BLANKS blank cells. Each town's zone of influence (its cluster) is
  // every open cell closer to it than to any other town. A zone larger than ZONE_MAX
  // cells founds a new town in its far part, if that part has TOWN_MIN_BLANKS blanks.
  TOWN_MIN_BLANKS: 4,
  ZONE_MAX: 60,
  // Garrison = 1 unit per BLANKS_PER_UNIT blank cells in the zone (min 1), granted as
  // the zone grows, to whoever owns the town.
  BLANKS_PER_UNIT: 2,
  ROAD_COLOR: "#e3b341",
  // Each harvested number >= REINFORCE_MIN_DIGIT gives 1 unit to the green town
  // whose cluster holds the number cell (1s give none). Same rule for hits: each
  // number >= REINFORCE_MIN_DIGIT around a hit mine gives the enemy 1 unit.
  REINFORCE_MIN_DIGIT: 2,
  // Kingdom clock: every TICK_MS each green/amber town takes one action
  // (attack > collect > move), starting at the first click.
  TICK_MS: 3000,
  ASSIST_STEP_MS: 450, // the solver opens one cell (or one flood) per step: slow enough to watch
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
  OWNER_COLORS: { player: "#2ea043", enemy: "#d29922", neutral: "#8b949e" },
  NUMBER_COLORS: {
    1: "#58a6ff",
    2: "#3fb950",
    3: "#f85149",
    4: "#bc8cff",
    5: "#ffa657",
    6: "#39c5cf",
    7: "#f778ba",
    8: "#8b949e"
  }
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

function formatSeed(seed) {
  return seed.toString(36).toUpperCase().padStart(7, "0");
}

/**
 * Procedural chunk storage, seam stitching, and BFS flood-fill logic.
 */
class ChunkWorld {
  constructor(density = 0.15625, seed = randomSeed(), ramp = CONFIG.DENSITY_RAMPS.normal, mode = "kingdom", rules = "live", goal = 0) {
    // A world is fully defined by (mode, rules, seed, density, ramp) + the move sequence.
    // Goal: 0 = endless, or 6 / 7 / 8 = hold that many cells showing exactly that digit.
    this.goal = goal;
    this.relics = []; // { gx, gy } goal-digit cells opened so far
    this.mode = mode; // "classic" = endless minesweeper, "kingdom" = settlements, roads, resources
    // Kingdom rules: "live" = towns are yours when founded, hits raid the nearest town,
    // mines are claimable once all their safe neighbours are open;
    // "chunks" = towns are decided (green/amber) when their chunk is cleared.
    this.rules = rules;
    this.density = density; // starting density at the origin
    this.seed = seed;
    this.ramp = ramp; // distance scale of the density rise (cells)
    this.chunks = new Map();
    this.firstMoveDone = false;
    this.firstClick = null; // { gx, gy }: with the seed and settings it fully defines the minefield
    this.pings = []; // dowsing pings: { gx, gy, sector } (16 compass sectors, 0 = east)
    this.clearedCount = 0;
    this.hits = 0; // mines stepped on; non-fatal, play continues
    this.solvedChunks = 0; // chunks with every safe cell open; their mines are disabled
    this.disabledMines = 0;
    this.solvedLog = []; // { cx, cy, mines, clean } per newly solved chunk, drained by the app
    this.claimedMines = 0;
    this.claimedTotal = 0; // total resources harvested (sum of harvested numbers)
    this.spent = 0; // resources paid to the solver
    this.enemyHarvest = 0; // numbers harvested by enemy towns
    this.resources = new Array(9).fill(0); // resources[d] = harvested number cells showing d
    this.revealedLog = []; // newly opened safe cells [x, y, ...], drained each update
    this.hitLog = []; // { gx, gy, bonus } per mine hit, drained by the app (live raids)
    // (gx, gy) -> owner of the settlement whose land holds this open cell, or null.
    // Installed by the app from the Realm; lets conquered land be claimed before the whole chunk is.
    this.landOwner = null;
    this.provinceHolder = null; // (cx, cy) -> "player" | "enemy" | null, from the towns there (set by GameApp)
  }

  reset(density = this.density, seed = randomSeed(), ramp = this.ramp, mode = this.mode, rules = this.rules, goal = this.goal) {
    this.goal = goal;
    this.relics = [];
    this.mode = mode;
    this.rules = rules;
    this.density = density;
    this.seed = seed;
    this.ramp = ramp;
    this.chunks.clear();
    this.firstMoveDone = false;
    this.firstClick = null; // { gx, gy }: with the seed and settings it fully defines the minefield
    this.pings = []; // dowsing pings: { gx, gy, sector } (16 compass sectors, 0 = east)
    this.clearedCount = 0;
    this.hits = 0;
    this.solvedChunks = 0;
    this.disabledMines = 0;
    this.solvedLog = [];
    this.claimedMines = 0;
    this.claimedTotal = 0;
    this.spent = 0; // resources paid to the solver
    this.enemyHarvest = 0;
    this.resources = new Array(9).fill(0);
    this.revealedLog = [];
    this.hitLog = [];
  }

  /** Live rules: craters in chunks that are not cleared yet keep raiding. */
  activeLairs() {
    const out = [];
    if (this.rules !== "live" || this.mode !== "kingdom") return out;
    for (const chunk of this.chunks.values()) {
      if (chunk.disabled) continue;
      for (const c of chunk.craters) out.push(c);
    }
    return out;
  }

  isActiveLair(gx, gy) {
    if (this.rules !== "live" || this.mode !== "kingdom") return false;
    const { cx, cy } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    return !!chunk && !chunk.disabled && chunk.craters.some((c) => c.gx === gx && c.gy === gy);
  }

  drainHits() {
    const log = this.hitLog;
    this.hitLog = [];
    return log;
  }

  isTainted(cx, cy) {
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    return !!chunk && chunk.tainted;
  }

  /** "open" (not cleared yet), "clean" (cleared, green) or "tainted" (cleared, amber). */
  chunkStatus(cx, cy) {
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk || !chunk.disabled) return "open";
    return chunk.tainted ? "tainted" : "clean";
  }

  /** Conquest cleared the chunk of enemies: it is clean again. Returns true if it changed. */
  purifyChunk(cx, cy) {
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk || !chunk.tainted) return false;
    chunk.tainted = false;
    return true;
  }

  drainSolved() {
    const log = this.solvedLog;
    this.solvedLog = [];
    return log;
  }

  drainRevealed() {
    const log = this.revealedLog;
    this.revealedLog = [];
    return log;
  }

  // Allocation-light check: revealed and not a mine.
  isOpen(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const chunk = this.chunks.get(`${cx},${cy}`);
    if (!chunk) return false;
    const idx = (gy - cy * size) * size + (gx - cx * size);
    return chunk.revealed[idx] === 1 && chunk.mines[idx] === 0;
  }

  chunkKey(cx, cy) {
    return `${cx},${cy}`;
  }

  toChunkCoords(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const lx = ((gx % size) + size) % size;
    const ly = ((gy % size) + size) % size;
    return { cx, cy, lx, ly, idx: ly * size + lx };
  }

  /** Mine or not, straight from the seed (also for land not generated yet). */
  mineAt(gx, gy) {
    const f = this.firstClick;
    if (f && Math.abs(gx - f.gx) <= 1 && Math.abs(gy - f.gy) <= 1) return false;
    return cellRandom(this.seed, gx, gy) < this.densityAt(gx, gy);
  }

  /**
   * Dowsing: the unopened cell showing the goal digit nearest to (gx, gy), within
   * maxR cells (ties: smaller y, then x). Returns { gx, gy } or null.
   */
  nearestUnfoundRelic(gx, gy, maxR = CONFIG.PING_RADIUS) {
    if (!this.goal) return null;
    let best = null;
    let bestD = Infinity;
    const test = (x, y) => {
      if (this.mineAt(x, y) || this.getCellState(x, y).revealed) return;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && this.mineAt(x + dx, y + dy)) n++;
      if (n !== this.goal) return;
      const d = Math.hypot(x - gx, y - gy);
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) < 1e-9 && (y < best.gy || (y === best.gy && x < best.gx)))) {
        bestD = d;
        best = { gx: x, gy: y };
      }
    };
    for (let r = 0; r <= maxR && r <= bestD; r++) {
      if (r === 0) {
        test(gx, gy);
        continue;
      }
      for (let x = gx - r; x <= gx + r; x++) {
        test(x, gy - r);
        test(x, gy + r);
      }
      for (let y = gy - r + 1; y <= gy + r - 1; y++) {
        test(gx - r, y);
        test(gx + r, y);
      }
    }
    return best;
  }

  densityAt(gx, gy) {
    const start = this.density;
    const max = Math.max(start, CONFIG.DENSITY_MAX);
    const r = Math.hypot(gx + 0.5, gy + 0.5);
    return start + (max - start) * (1 - Math.exp(-r / this.ramp));
  }

  ensureChunk(cx, cy, safeZone = null) {
    const key = this.chunkKey(cx, cy);
    let chunk = this.chunks.get(key);
    if (chunk) return chunk;

    const size = CONFIG.CHUNK_SIZE;
    const total = size * size;
    const mines = new Uint8Array(total);
    const revealed = new Uint8Array(total);
    const exploded = new Uint8Array(total);

    for (let ly = 0; ly < size; ly++) {
      for (let lx = 0; lx < size; lx++) {
        const gx = cx * size + lx;
        const gy = cy * size + ly;
        const inSafeZone =
          safeZone &&
          Math.abs(gx - safeZone.gx) <= 1 &&
          Math.abs(gy - safeZone.gy) <= 1;

        mines[ly * size + lx] =
          !inSafeZone && cellRandom(this.seed, gx, gy) < this.densityAt(gx, gy) ? 1 : 0;
      }
    }

    let mineCount = 0;
    for (let i = 0; i < total; i++) mineCount += mines[i];

    // safeLeft: safe cells still closed. When it hits 0 the chunk is solved
    // and its remaining mines are disabled. A chunk solved with no explosions
    // in it is "clean": its defused mines can be claimed one by one.
    chunk = {
      cx,
      cy,
      mines,
      revealed,
      exploded,
      claimed: new Uint8Array(total), // claimed mine, or harvested number cell
      adj: new Int8Array(total).fill(-1), // cached neighbour mine counts (-1 = not computed)
      mineCount,
      safeLeft: total - mineCount,
      hits: 0,
      disabled: false, // solved: every safe cell open, mines defused
      tainted: false, // a mine was hit here and the chunk has not been reconquered
      craters: [] // { gx, gy, bonus, applied } per hit: enemy units, paid out when the chunk is cleared
    };
    this.chunks.set(key, chunk);
    return chunk;
  }

  ensureNeighborhood(gx, gy, safeZone = null) {
    const size = CONFIG.CHUNK_SIZE;
    const cMinX = Math.floor((gx - 1) / size);
    const cMaxX = Math.floor((gx + 1) / size);
    const cMinY = Math.floor((gy - 1) / size);
    const cMaxY = Math.floor((gy + 1) / size);

    for (let cy = cMinY; cy <= cMaxY; cy++) {
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        this.ensureChunk(cx, cy, safeZone);
      }
    }
  }

  get balance() {
    return this.claimedTotal - this.spent;
  }

  getCellState(gx, gy) {
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk) {
      return { exists: false, mine: false, revealed: false, exploded: false, disabled: false, clean: false, claimed: false };
    }
    const mine = chunk.mines[idx] === 1;
    const exploded = chunk.exploded[idx] === 1;
    const claimed = chunk.claimed[idx] === 1;
    const disabled = chunk.disabled && mine && !exploded; // defused: can no longer be hit
    // Live rules: a hidden mine whose safe neighbours are all open is "known";
    // it shows as green (your land) or amber (enemy land) and can be claimed.
    let known = null;
    if (this.rules === "live" && this.mode === "kingdom" && mine && !exploded && !claimed && this.enclosed(gx, gy)) {
      known = this.bordersOwnLand(gx, gy, "player") ? "player" : this.bordersOwnLand(gx, gy, "enemy") ? "enemy" : null;
    }
    // Chunk rules: green if the chunk is clean, or the mine borders land held by one of your towns.
    const clean =
      this.rules === "live" ? known === "player" : disabled && (!chunk.tainted || this.bordersOwnLand(gx, gy));
    return {
      exists: true,
      mine,
      revealed: chunk.revealed[idx] === 1,
      exploded,
      disabled,
      known, // live rules only: null | "player" | "enemy"
      clean, // otherwise amber (tainted)
      claimed,
      claimable: clean && this.mode === "kingdom" && !claimed
    };
  }

  /** Every non-mine neighbour of (gx, gy) is open (so a mine there is certain). */
  enclosed(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const x = gx + dx;
        const y = gy + dy;
        const cx = Math.floor(x / size);
        const cy = Math.floor(y / size);
        const chunk = this.chunks.get(`${cx},${cy}`);
        if (!chunk) return false;
        const i = (y - cy * size) * size + (x - cx * size);
        if (!chunk.mines[i] && !chunk.revealed[i]) return false;
      }
    }
    return true;
  }

  /** The province (chunk) holding the relic is fully cleared: no closed safe cell left there. */
  relicCleared(r) {
    const size = CONFIG.CHUNK_SIZE;
    const chunk = this.chunks.get(`${Math.floor(r.gx / size)},${Math.floor(r.gy / size)}`);
    return !!chunk && chunk.safeLeft === 0;
  }

  /**
   * A relic counts while it is held: its province is cleared (so no lair can still
   * rise there) and, in Kingdom, it lies in the zone of one of your towns.
   */
  relicHeld(r) {
    if (!this.relicCleared(r)) return false;
    if (this.mode !== "kingdom" || this.isOwnLand(r.gx, r.gy, "player")) return true;
    // A relic walled into a pocket too small for a town (often a 7 or an 8) belongs to no zone:
    // it counts while its province is yours (your towns there, no enemy town).
    const size = CONFIG.CHUNK_SIZE;
    return (
      this.landOwner !== null &&
      this.landOwner(r.gx, r.gy) === null &&
      this.provinceHolder !== null &&
      this.provinceHolder(Math.floor(r.gx / size), Math.floor(r.gy / size)) === "player"
    );
  }

  relicsHeld() {
    let n = 0;
    for (const r of this.relics) if (this.relicHeld(r)) n++;
    return n;
  }

  isOwnLand(gx, gy, side = "player") {
    return this.mode === "kingdom" && this.landOwner !== null && this.landOwner(gx, gy) === side;
  }

  bordersOwnLand(gx, gy, side = "player") {
    if (this.mode !== "kingdom" || this.landOwner === null) return false;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy) && this.landOwner(gx + dx, gy + dy) === side) return true;
      }
    }
    return false;
  }

  /** Enemy conquest: the chunk is tainted again (amber), as if a mine had been hit. */
  taintChunk(cx, cy) {
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk || chunk.tainted) return false;
    chunk.tainted = true;
    return true;
  }

  /**
   * Can `side` claim the defused mine at (gx, gy)? Player: clean chunk, or the mine
   * borders player land. Enemy: the mine borders enemy land.
   */
  canClaim(gx, gy, side = "player") {
    if (this.mode !== "kingdom") return false;
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk || !chunk.mines[idx] || chunk.exploded[idx] || chunk.claimed[idx]) return false;
    if (this.rules === "live") {
      // Any mine whose safe neighbours are all open, bordering this side's land.
      return this.enclosed(gx, gy) && this.bordersOwnLand(gx, gy, side);
    }
    if (!chunk.disabled) return false;
    if (side === "player") return !chunk.tainted || this.bordersOwnLand(gx, gy, "player");
    return this.bordersOwnLand(gx, gy, "enemy");
  }

  // Mines never change after generation, so counts are cached per cell.
  countAdjacentMines(gx, gy) {
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const own = this.chunks.get(this.chunkKey(cx, cy));
    if (own && own.adj[idx] >= 0) return own.adj[idx];
    this.ensureNeighborhood(gx, gy);
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        if (this.getCellState(gx + dx, gy + dy).mine) count++;
      }
    }
    this.chunks.get(this.chunkKey(cx, cy)).adj[idx] = count;
    return count;
  }

  solveChunk(chunk) {
    chunk.disabled = true;
    let live = 0;
    for (let i = 0; i < chunk.mines.length; i++) if (chunk.mines[i] && !chunk.exploded[i]) live++;
    this.solvedChunks++;
    this.disabledMines += live;
    this.solvedLog.push({ cx: chunk.cx, cy: chunk.cy, mines: live, clean: !chunk.tainted });
  }

  /**
   * Claim a defused mine for `side` (kingdom mode; see canClaim): the player in a
   * clean chunk or bordering player land, the enemy bordering enemy land. Greedy harvest: the mine takes every
   * not-yet-harvested number cell around it that lies in a clean cleared chunk
   * or on your towns' land. Each number cell is harvested once, so
   * neighbouring mines claimed later get only what is left.
   * Returns { value, harvested: [x, y, ...] }, or null if not claimable.
   */
  claimMine(gx, gy, side = "player") {
    if (!this.canClaim(gx, gy, side)) return null;
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    chunk.claimed[idx] = 1;
    if (side === "player") this.claimedMines++;

    let value = 0;
    const harvested = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = gx + dx;
        const ny = gy + dy;
        const loc = this.toChunkCoords(nx, ny);
        const nc = this.chunks.get(this.chunkKey(loc.cx, loc.cy));
        if (!nc || nc.mines[loc.idx] || nc.claimed[loc.idx]) continue;
        if (this.rules === "live") {
          // Live: open numbers on this side's land.
          if (!nc.revealed[loc.idx] || !this.isOwnLand(nx, ny, side)) continue;
        } else {
          if (!nc.disabled) continue;
          // Player: clean land or own land. Enemy: only its own land.
          if (side === "player" ? nc.tainted && !this.isOwnLand(nx, ny) : !this.isOwnLand(nx, ny, "enemy")) continue;
        }
        const n = this.countAdjacentMines(nx, ny);
        if (n === 0) continue;
        nc.claimed[loc.idx] = 1;
        if (side === "player") this.resources[n]++;
        value += n;
        harvested.push(nx, ny);
      }
    }
    if (side === "player") this.claimedTotal += value;
    else this.enemyHarvest += value;
    return { value, harvested };
  }

  revealCell(gx, gy) {
    if (!this.firstMoveDone) {
      this.firstMoveDone = true;
      this.firstClick = { gx, gy };
      this.ensureNeighborhood(gx, gy, { gx, gy });
    } else {
      this.ensureNeighborhood(gx, gy);
    }

    const start = this.toChunkCoords(gx, gy);
    const startChunk = this.ensureChunk(start.cx, start.cy);
    if (startChunk.revealed[start.idx]) return;

    if (startChunk.mines[start.idx]) {
      if (startChunk.disabled || startChunk.claimed[start.idx]) return; // defused or claimed: harmless
      startChunk.revealed[start.idx] = 1;
      startChunk.exploded[start.idx] = 1;
      startChunk.hits++;
      startChunk.tainted = true; // decides amber vs green once the chunk is cleared
      // Enemy bonus: 1 unit per surrounding number >= REINFORCE_MIN_DIGIT (mirror of harvesting).
      let bonus = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy) && !this.getCellState(gx + dx, gy + dy).mine &&
              this.countAdjacentMines(gx + dx, gy + dy) >= CONFIG.REINFORCE_MIN_DIGIT) bonus++;
        }
      }
      // bonus: size of the first raid; waves: lair waves sent so far (live rules).
      startChunk.craters.push({ gx, gy, bonus, waves: 0, applied: this.rules === "live" });
      this.hitLog.push({ gx, gy, bonus });
      this.hits++;
      return;
    }

    const queue = [[gx, gy]];
    let head = 0;

    while (head < queue.length) {
      const [cxCoord, cyCoord] = queue[head++];
      this.ensureNeighborhood(cxCoord, cyCoord);

      const loc = this.toChunkCoords(cxCoord, cyCoord);
      const chunk = this.ensureChunk(loc.cx, loc.cy);
      if (chunk.revealed[loc.idx] || chunk.mines[loc.idx]) continue;

      chunk.revealed[loc.idx] = 1;
      this.clearedCount++;
      if (--chunk.safeLeft === 0) this.solveChunk(chunk);
      this.revealedLog.push(cxCoord, cyCoord);
      const adj = this.countAdjacentMines(cxCoord, cyCoord);
      if (this.goal && adj === this.goal) this.relics.push({ gx: cxCoord, gy: cyCoord });

      if (adj === 0) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cxCoord + dx;
            const ny = cyCoord + dy;
            const next = this.getCellState(nx, ny);
            if (!next.revealed && !next.mine) {
              queue.push([nx, ny]);
            }
          }
        }
      }
    }
  }

  revealLine(x0, y0, x1, y1) {
    walkLine(x0, y0, x1, y1, (x, y) => this.revealCell(x, y));
  }
}

/** Bresenham walk over grid cells from (x0, y0) to (x1, y1), inclusive. */
function walkLine(x0, y0, x1, y1, visit) {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    visit(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

// Unique numeric key for a cell (|gy| < 2^19, |gx| < 2^33).
const packCell = (gx, gy) => gx * 1048576 + gy;

const NEIGHBORS_8 = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]
];

/**
 * Tiny binary min-heap of (priority, value) pairs.
 */
class MinHeap {
  constructor() {
    this.p = [];
    this.v = [];
  }
  get size() {
    return this.p.length;
  }
  push(priority, value) {
    const { p, v } = this;
    let i = p.length;
    p.push(priority);
    v.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (p[parent] <= p[i]) break;
      [p[parent], p[i]] = [p[i], p[parent]];
      [v[parent], v[i]] = [v[i], v[parent]];
      i = parent;
    }
  }
  pop() {
    const { p, v } = this;
    const topP = p[0];
    const topV = v[0];
    const lastP = p.pop();
    const lastV = v.pop();
    if (p.length > 0) {
      p[0] = lastP;
      v[0] = lastV;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < p.length && p[l] < p[m]) m = l;
        if (r < p.length && p[r] < p[m]) m = r;
        if (m === i) break;
        [p[m], p[i]] = [p[i], p[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    this.lastPriority = topP;
    return topV;
  }
}

/**
 * 8-connected component of open cells containing (gx, gy), with a precomputed
 * adjacency table (8 slots per cell, -1 = none) so Dijkstra stays off the Map.
 */
function collectComponent(world, gx, gy, seen) {
  const xs = [gx];
  const ys = [gy];
  const index = new Map([[packCell(gx, gy), 0]]);
  seen.add(packCell(gx, gy));
  for (let head = 0; head < xs.length; head++) {
    const x = xs[head];
    const y = ys[head];
    for (const [dx, dy] of NEIGHBORS_8) {
      const nx = x + dx;
      const ny = y + dy;
      const k = packCell(nx, ny);
      if (index.has(k) || !world.isOpen(nx, ny)) continue;
      index.set(k, xs.length);
      seen.add(k);
      xs.push(nx);
      ys.push(ny);
    }
  }
  const n = xs.length;
  const nbr = new Int32Array(n * 8).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < 8; d++) {
      const j = index.get(packCell(xs[i] + NEIGHBORS_8[d][0], ys[i] + NEIGHBORS_8[d][1]));
      if (j !== undefined) nbr[i * 8 + d] = j;
    }
  }
  return { xs, ys, index, nbr };
}

/**
 * Multi-source Dijkstra (octile metric) inside a component.
 * owner: seed slot per cell, dist: walking distance, parent: previous cell on the shortest path.
 */
function geodesic(comp, seedCells) {
  const n = comp.xs.length;
  const field = {
    owner: new Int32Array(n).fill(-1),
    dist: new Float64Array(n).fill(Infinity),
    parent: new Int32Array(n).fill(-1)
  };
  seedCells.forEach((li, slot) => relaxFrom(comp, field, li, slot));
  return field;
}

// Dijkstra from one new source; only expands where it beats existing distances,
// so adding seeds one at a time (farthest-point insertion) stays cheap.
function relaxFrom(comp, field, src, slot) {
  const { nbr } = comp;
  const { dist, owner, parent } = field;
  const heap = new MinHeap();
  dist[src] = 0;
  owner[src] = slot;
  parent[src] = -1;
  heap.push(0, src);
  while (heap.size > 0) {
    const li = heap.pop();
    const d = heap.lastPriority;
    if (d > dist[li]) continue;
    for (let k = 0; k < 8; k++) {
      const nj = nbr[li * 8 + k];
      if (nj < 0) continue;
      const nd = d + NEIGHBORS_8[k][2];
      if (nd < dist[nj] - 1e-9) {
        dist[nj] = nd;
        owner[nj] = slot;
        parent[nj] = li;
        heap.push(nd, nj);
      }
    }
  }
}

/**
 * The realm: pockets, clusters, settlements and roads in one structure.
 *
 * Pockets are 8-connected components of open cells. Each pocket is split into
 * zones of influence: geodesic Voronoi regions (octile walking distance inside
 * the pocket) around its towns. A pocket founds its first town once it has
 * TOWN_MIN_BLANKS blank cells, on the blank cell nearest its centre of mass;
 * a zone that grows past ZONE_MAX cells founds a new town in its far part if
 * that part has enough blanks. New towns are centred with Lloyd iterations
 * around the fixed ones. Garrisons grow with the blank cells of the zone.
 * Zones whose regions touch are joined by roads along the shortest open path
 * through their contact (geodesic Delaunay).
 *
 * Updates are incremental: only pockets touched by new reveals are
 * re-partitioned. Towns are permanent from the moment they are founded: they
 * never move or disappear, wherever the fog reveals more land. A pocket that
 * outgrows its towns founds new ones (seated with Lloyd among the fixed ones);
 * merging pockets keep all their towns.
 */
class Realm {
  constructor(world) {
    this.world = world;
    this.reset();
  }

  reset() {
    this.cellIds = new Map(); // chunkKey -> Int32Array of cluster ids (0 = none)
    // The zone field, kept between updates so new reveals only propagate local changes:
    this.cellDist = new Map(); // chunkKey -> Float64Array: walking distance to the cell's town
    this.cellDir = new Map(); // chunkKey -> Int8Array: NEIGHBORS_8 step that reached the cell (-1 = seat / none)
    // id -> { id, size, blanks, mx, my (centre of mass), gx, gy (seat), cx, cy (seat chunk), color, xs, ys,
    //         owner: null (not a settlement) | "neutral" | "player" | "enemy", units, granted }
    this.clusters = new Map();
    this.edges = new Map(); // "a:b" (a < b) -> { a, b, xs, ys, length, minX, maxX, minY, maxY }
    this.incident = new Map(); // settlement id -> Set of edge keys
    this.seatAt = new Map(); // packCell(seat) -> settlement id
    this.nextId = 1;
  }

  // ---------- lookups

  idAt(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const arr = this.cellIds.get(`${cx},${cy}`);
    return arr ? arr[(gy - cy * size) * size + (gx - cx * size)] : 0;
  }

  setId(gx, gy, id) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const key = `${cx},${cy}`;
    let arr = this.cellIds.get(key);
    if (!arr) {
      arr = new Int32Array(size * size);
      this.cellIds.set(key, arr);
    }
    arr[(gy - cy * size) * size + (gx - cx * size)] = id;
  }

  get(id) {
    return this.clusters.get(id);
  }

  // Zone field accessors (distance to the town, step back towards it).
  fieldArrays(gx, gy) {
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(gx / size);
    const cy = Math.floor(gy / size);
    const key = `${cx},${cy}`;
    let d = this.cellDist.get(key);
    if (!d) {
      d = new Float64Array(size * size).fill(Infinity);
      this.cellDist.set(key, d);
      this.cellDir.set(key, new Int8Array(size * size).fill(-1));
    }
    return [d, this.cellDir.get(key), (gy - cy * size) * size + (gx - cx * size)];
  }

  distAt(gx, gy) {
    const [d, , i] = this.fieldArrays(gx, gy);
    return d[i];
  }

  setField(gx, gy, dist, dir) {
    const [d, r, i] = this.fieldArrays(gx, gy);
    d[i] = dist;
    r[i] = dir;
  }

  // Walks the stored steps back from (gx, gy) to its town's seat: [xs, ys] from the cell to the seat.
  traceToSeat(gx, gy) {
    const xs = [gx];
    const ys = [gy];
    for (let guard = 0; guard < 100000; guard++) {
      const [, r, i] = this.fieldArrays(gx, gy);
      const k = r[i];
      if (k < 0) break;
      gx -= NEIGHBORS_8[k][0];
      gy -= NEIGHBORS_8[k][1];
      xs.push(gx);
      ys.push(gy);
    }
    return [xs, ys];
  }

  isTownCell(gx, gy) {
    const c = this.clusters.get(this.idAt(gx, gy));
    return !!(c && c.owner);
  }

  settlements() {
    const out = [];
    for (const c of this.clusters.values()) if (c.owner) out.push(c);
    return out;
  }

  settlementAt(gx, gy) {
    return this.seatAt.get(packCell(gx, gy));
  }

  neighbors(id) {
    const out = [];
    const keys = this.incident.get(id);
    if (!keys) return out;
    for (const key of keys) {
      const e = this.edges.get(key);
      out.push(e.a === id ? e.b : e.a);
    }
    return out;
  }

  // ---------- settlement rules

  static ownerFor(status) {
    return status === "clean" ? "player" : status === "tainted" ? "enemy" : "neutral";
  }

  // Cluster growth grants units to the current owner (never takes them back).
  grow(c) {
    const target = Math.max(1, Math.floor(c.blanks / CONFIG.BLANKS_PER_UNIT));
    if (target > c.granted) {
      c.units += target - c.granted;
      c.granted = target;
    }
  }

  /** Chunk (cx, cy) was cleared: its neutral settlements become green or amber. Returns how many. */
  settleChunk(cx, cy) {
    const owner = Realm.ownerFor(this.world.chunkStatus(cx, cy));
    let n = 0;
    for (const c of this.clusters.values()) {
      if (c.cx === cx && c.cy === cy && c.owner === "neutral") {
        c.owner = owner;
        n++;
      }
    }
    return n;
  }

  /**
   * Pay out crater bonuses of a cleared tainted chunk: each crater's units go to
   * the enemy town whose land touches it, else the nearest enemy town in the chunk.
   * Returns [{ id, units }].
   */
  applyCraters(cx, cy) {
    const chunk = this.world.chunks.get(`${cx},${cy}`);
    if (!chunk || !chunk.tainted) return [];
    const amber = this.settlements().filter((c) => c.owner === "enemy" && c.cx === cx && c.cy === cy);
    const out = [];
    for (const crater of chunk.craters) {
      if (crater.applied || crater.bonus === 0 || amber.length === 0) continue;
      let town = null;
      for (let dy = -1; dy <= 1 && !town; dy++) {
        for (let dx = -1; dx <= 1 && !town; dx++) {
          const c = this.get(this.idAt(crater.gx + dx, crater.gy + dy));
          if (c && amber.includes(c)) town = c;
        }
      }
      if (!town) {
        let bestD = Infinity;
        for (const c of amber) {
          const d = (c.gx - crater.gx) ** 2 + (c.gy - crater.gy) ** 2;
          if (d < bestD) {
            bestD = d;
            town = c;
          }
        }
      }
      town.units += crater.bonus;
      crater.applied = true;
      out.push({ id: town.id, units: crater.bonus });
    }
    return out;
  }

  /**
   * Live rules: a mine hit at (gx, gy) sends a raid of `bonus` enemy units at the
   * nearest town. An enemy town just absorbs it; otherwise bigger number wins and
   * a captured town turns amber with the raiders left. Returns an event or null.
   */
  raid(gx, gy, bonus) {
    let town = null;
    let bestD = Infinity;
    for (const c of this.settlements()) {
      const d = (c.gx - gx) ** 2 + (c.gy - gy) ** 2;
      if (d < bestD || (d === bestD && c.id < town.id)) {
        bestD = d;
        town = c;
      }
    }
    if (!town || bonus <= 0) return null;
    if (town.owner === "enemy") {
      town.units += bonus;
      return { kind: "raid", town: town.id, force: bonus, joined: true };
    }
    const defenders = town.units;
    const captured = bonus > defenders;
    if (captured) {
      town.owner = "enemy";
      town.units = bonus - defenders;
    } else {
      town.units = defenders - bonus;
    }
    return { kind: "raid", town: town.id, force: bonus, defenders, captured };
  }

  /** Move all but one unit from own settlement `fromId` to own road neighbour `toId`. */
  move(fromId, toId) {
    const from = this.get(fromId);
    const to = this.get(toId);
    if (!from || !to || from.owner !== "player" || to.owner !== "player" || from.units < 2) return null;
    if (!this.neighbors(fromId).includes(toId)) return null;
    const sent = from.units - 1;
    from.units = 1;
    to.units += sent;
    return { sent };
  }

  /** Own settlements on a road to `targetId` that can contribute (all but one unit each). */
  supporters(targetId) {
    return this.neighbors(targetId)
      .map((id) => this.get(id))
      .filter((v) => v.owner === "player" && v.units >= 2);
  }

  /**
   * Attack enemy settlement `targetId` with every road-connected own garrison
   * (each sends all but one unit). Bigger number wins, winner keeps the difference.
   * Returns { captured, force, defenders, left, from } or null if nobody can attack.
   */
  attack(targetId) {
    const target = this.get(targetId);
    if (!target || target.owner !== "enemy") return null;
    const from = this.supporters(targetId);
    if (from.length === 0) return null;
    let force = 0;
    for (const v of from) {
      force += v.units - 1;
      v.units = 1;
    }
    const defenders = target.units;
    const captured = force > defenders;
    if (captured) {
      target.owner = "player";
      target.units = force - defenders;
    } else {
      target.units = defenders - force;
    }
    return { captured, force, defenders, left: target.units, from: from.map((v) => v.id) };
  }

  /**
   * Harvest reinforcements: each harvested number cell ([x, y, ...]) showing
   * REINFORCE_MIN_DIGIT or more adds 1 unit to the town whose cluster holds it,
   * if that town belongs to `side`. Returns [{ id, units }] per reinforced town.
   */
  reinforceFromHarvest(harvested, side = "player") {
    const gains = new Map();
    for (let i = 0; i < harvested.length; i += 2) {
      const c = this.get(this.idAt(harvested[i], harvested[i + 1]));
      if (!c || c.owner !== side) continue;
      if (this.world.countAdjacentMines(harvested[i], harvested[i + 1]) < CONFIG.REINFORCE_MIN_DIGIT) continue;
      gains.set(c.id, (gains.get(c.id) || 0) + 1);
    }
    const out = [];
    for (const [id, units] of gains) {
      this.get(id).units += units;
      out.push({ id, units });
    }
    return out;
  }

  /**
   * Attack `targetId` with the given towns (all of the opposite owner), each sending
   * all but one unit. Bigger number wins and keeps the difference.
   */
  strike(targetId, attackerIds) {
    const target = this.get(targetId);
    const from = attackerIds.map((id) => this.get(id)).filter((c) => c && c.units >= 2);
    if (!target || from.length === 0) return null;
    const side = from[0].owner;
    if (!(side === "player" || side === "enemy") || target.owner === side || target.owner === "neutral") return null;
    let force = 0;
    for (const c of from) {
      force += c.units - 1;
      c.units = 1;
    }
    const defenders = target.units;
    const captured = force > defenders;
    if (captured) {
      target.owner = side;
      target.units = force - defenders;
    } else {
      target.units = defenders - force;
    }
    return { captured, force, defenders, side, target: targetId, from: from.map((c) => c.id) };
  }

  // Road distance (in hops through `side`'s own towns) to that side's front line:
  // own towns with a road to an enemy town.
  frontDistance(side) {
    const foe = side === "player" ? "enemy" : "player";
    const dist = new Map();
    const queue = [];
    for (const c of this.clusters.values()) {
      if (c.owner !== side) continue;
      if (this.neighbors(c.id).some((id) => this.get(id).owner === foe)) {
        dist.set(c.id, 0);
        queue.push(c.id);
      }
    }
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      for (const n of this.neighbors(id)) {
        if (dist.has(n) || this.get(n).owner !== side) continue;
        dist.set(n, dist.get(id) + 1);
        queue.push(n);
      }
    }
    return dist;
  }

  // Nearest mine (to the seat) that `town` may claim, bordering its own land.
  nearestClaim(town) {
    let best = null;
    let bestD = Infinity;
    const seen = new Set();
    for (let i = 0; i < town.xs.length; i++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = town.xs[i] + dx;
          const y = town.ys[i] + dy;
          const k = packCell(x, y);
          if (seen.has(k)) continue;
          seen.add(k);
          if (!this.world.canClaim(x, y, town.owner)) continue;
          const d = (x - town.gx) ** 2 + (y - town.gy) ** 2;
          if (d < bestD || (d === bestD && (x < best.gx || (x === best.gx && y < best.gy)))) {
            bestD = d;
            best = { gx: x, gy: y };
          }
        }
      }
    }
    return best;
  }

  /**
   * One kingdom tick. Every green/amber town takes one action, decided from a
   * snapshot of garrisons at the start of the tick:
   *   attack  - pool with same-side road neighbours of a beatable enemy town,
   *   collect - claim the nearest mine bordering its land (harvest -> units),
   *   move    - send spare units one road closer to its side's front line.
   * Resolution: collects, moves, upkeep, festering, then attacks (side order alternates by tick).
   * Returns a list of events for the UI.
   */
  tick(tickNo) {
    const events = [];
    const towns = this.settlements()
      .filter((c) => c.owner === "player" || c.owner === "enemy")
      .sort((a, b) => a.id - b.id);
    const snap = new Map(towns.map((c) => [c.id, c.units]));
    const foeOf = (side) => (side === "player" ? "enemy" : "player");
    const busy = new Set();

    // 1. Plan attacks per side: best margins first, each town joins at most one.
    const plans = { player: [], enemy: [] };
    for (const side of ["player", "enemy"]) {
      const options = [];
      for (const t of towns) {
        if (t.owner !== foeOf(side)) continue;
        const sup = this.neighbors(t.id)
          .map((id) => this.get(id))
          .filter((c) => c.owner === side && snap.get(c.id) >= 2);
        const force = sup.reduce((n, c) => n + snap.get(c.id) - 1, 0);
        if (force > snap.get(t.id)) options.push({ t, sup, margin: force - snap.get(t.id) });
      }
      options.sort((a, b) => b.margin - a.margin || a.t.id - b.t.id);
      for (const { t, sup } of options) {
        const free = sup.filter((c) => !busy.has(c.id));
        const force = free.reduce((n, c) => n + snap.get(c.id) - 1, 0);
        if (force <= snap.get(t.id)) continue;
        for (const c of free) busy.add(c.id);
        plans[side].push({ target: t.id, attackers: free.map((c) => c.id) });
      }
    }

    // 2. Collect: idle towns claim the nearest mine on their land.
    for (const c of towns) {
      if (busy.has(c.id)) continue;
      const spot = this.nearestClaim(c);
      if (!spot) continue;
      const res = this.world.claimMine(spot.gx, spot.gy, c.owner);
      if (!res) continue;
      busy.add(c.id);
      const gains = this.reinforceFromHarvest(res.harvested, c.owner);
      events.push({ kind: "collect", side: c.owner, town: c.id, spot, value: res.value, gains });
    }

    // 3. Move: idle towns behind the front send spare units one road forward.
    const front = { player: this.frontDistance("player"), enemy: this.frontDistance("enemy") };
    for (const c of towns) {
      if (busy.has(c.id) || snap.get(c.id) < 2) continue;
      const dist = front[c.owner];
      const d = dist.get(c.id);
      if (d === undefined || d === 0) continue;
      const next = this.neighbors(c.id)
        .filter((id) => this.get(id).owner === c.owner && dist.get(id) === d - 1)
        .sort((a, b) => a - b)[0];
      if (next === undefined) continue;
      const sent = Math.min(snap.get(c.id), c.units) - 1;
      if (sent < 1) continue;
      c.units -= sent;
      this.get(next).units += sent;
      events.push({ kind: "move", side: c.owner, from: c.id, to: next, sent });
    }

    // True on the tick where the clock crosses a multiple of `sec` seconds.
    const every = (sec) => {
      const period = sec * 1000;
      return Math.floor((tickNo * CONFIG.TICK_MS) / period) > Math.floor(((tickNo - 1) * CONFIG.TICK_MS) / period);
    };

    // 4. Upkeep (idle decay). Towns in a fully cleared chunk where every town is
    // yours are at peace and pay nothing.
    if (every(CONFIG.UPKEEP_EVERY_SEC)) {
      const held = new Map(); // chunk key -> all towns there are green
      for (const c of this.settlements()) {
        const k = `${c.cx},${c.cy}`;
        held.set(k, (held.get(k) ?? true) && c.owner === "player");
      }
      for (const c of towns) {
        if (!CONFIG.UPKEEP_SIDES.includes(c.owner) || c.units <= 1) continue;
        if (this.world.chunkStatus(c.cx, c.cy) !== "open" && held.get(`${c.cx},${c.cy}`)) continue;
        c.units -= 1;
        events.push({ kind: "upkeep", side: c.owner, town: c.id });
      }
    }

    // 5. Lair waves (live rules): every active crater raids the nearest town again.
    if (every(CONFIG.LAIR_WAVE_EVERY_SEC)) {
      for (const lair of this.world.activeLairs()) {
        lair.waves = (lair.waves || 0) + 1;
        const size = lair.bonus + lair.waves * CONFIG.LAIR_GROWTH;
        const ev = this.raid(lair.gx, lair.gy, size);
        if (ev) events.push({ ...ev, lair: { gx: lair.gx, gy: lair.gy, bonus: size } });
      }
    }

    // 6. Festering: undecided towns in hit-but-uncleared chunks grow (future enemies).
    if (every(CONFIG.FESTER_EVERY_SEC)) {
      for (const c of this.clusters.values()) {
        if (c.owner !== "neutral" || !this.world.isTainted(c.cx, c.cy)) continue;
        c.units += 1;
        events.push({ kind: "fester", town: c.id });
      }
    }

    // 7. Attacks. Plans may be stale after earlier strikes; re-check ownership.
    const order = tickNo % 2 === 0 ? ["player", "enemy"] : ["enemy", "player"];
    for (const side of order) {
      for (const plan of plans[side]) {
        const target = this.get(plan.target);
        if (!target || target.owner !== foeOf(side)) continue;
        const attackers = plan.attackers.filter((id) => this.get(id).owner === side);
        const res = this.strike(plan.target, attackers);
        if (!res) continue;
        events.push({ kind: "attack", ...res });
        if (res.captured) {
          if (this.world.rules === "chunks") {
            if (side === "enemy") this.world.taintChunk(target.cx, target.cy);
            else if (this.chunkSecured(target.cx, target.cy)) this.world.purifyChunk(target.cx, target.cy);
          }
        }
      }
    }
    return events;
  }

  /** True if no enemy settlement remains in chunk (cx, cy) (and at least one settlement is there). */
  chunkSecured(cx, cy) {
    let any = false;
    for (const c of this.clusters.values()) {
      if (!c.owner || c.cx !== cx || c.cy !== cy) continue;
      if (c.owner === "enemy") return false;
      any = true;
    }
    return any;
  }

  // ---------- incremental partition

  /** Process newly revealed cells ([x, y, ...]). Returns true if anything changed. */
  update(log) {
    if (log.length === 0) return false;
    // New open cells (not yet in any cluster), grouped into 8-connected regions.
    const fresh = new Set();
    for (let i = 0; i < log.length; i += 2) {
      const x = log[i];
      const y = log[i + 1];
      if (this.world.isOpen(x, y) && !this.idAt(x, y)) fresh.add(packCell(x, y));
    }
    const touched = [];
    const done = new Set();
    for (let i = 0; i < log.length; i += 2) {
      const start = packCell(log[i], log[i + 1]);
      if (!fresh.has(start) || done.has(start)) continue;
      const region = [start];
      done.add(start);
      for (let h = 0; h < region.length; h++) {
        const x = Math.round(region[h] / 1048576);
        const y = region[h] - x * 1048576;
        for (const [dx, dy] of NEIGHBORS_8) {
          const k = packCell(x + dx, y + dy);
          if (fresh.has(k) && !done.has(k)) {
            done.add(k);
            region.push(k);
          }
        }
      }
      // Cells of this region already absorbed by an earlier step of this update are skipped.
      const cells = region.filter((k) => {
        const x = Math.round(k / 1048576);
        return !this.idAt(x, k - x * 1048576);
      });
      if (cells.length === 0) continue;
      for (const id of this.absorb(cells)) touched.push(id);
    }
    this.recolor(touched);
    return true;
  }

  // New open cells: grow the towns' zones incrementally if they touch a town pocket,
  // otherwise (a pocket without towns yet) re-partition that small pocket from scratch.
  absorb(cells) {
    const towns = new Set();
    const bare = new Set(); // clusters of town-less pockets touching the new cells
    for (const k of cells) {
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      for (const [dx, dy] of NEIGHBORS_8) {
        const id = this.idAt(x + dx, y + dy);
        if (!id) continue;
        const c = this.clusters.get(id);
        if (!c) continue;
        if (c.owner) towns.add(id);
        else bare.add(id);
      }
    }
    if (towns.size === 0) {
      const x = Math.round(cells[0] / 1048576);
      const comp = collectComponent(this.world, x, cells[0] - x * 1048576, new Set());
      return this.partition(comp);
    }
    // The town-less pockets join the town pocket: their cells are re-assigned too.
    const added = new Set(cells);
    for (const id of bare) {
      const c = this.clusters.get(id);
      for (let i = 0; i < c.xs.length; i++) {
        added.add(packCell(c.xs[i], c.ys[i]));
        this.setId(c.xs[i], c.ys[i], 0);
        this.setField(c.xs[i], c.ys[i], Infinity, -1);
      }
      this.dropCluster(c);
    }
    // Spread from the town cells bordering the new land (shortcuts may also reach old cells).
    const changed = new Map(); // packed cell -> previous cluster id
    const heap = new MinHeap();
    const seeded = new Set();
    for (const k of added) {
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      for (const [dx, dy] of NEIGHBORS_8) {
        const nk = packCell(x + dx, y + dy);
        if (seeded.has(nk) || added.has(nk) || !this.isTownCell(x + dx, y + dy)) continue;
        seeded.add(nk);
        heap.push(this.distAt(x + dx, y + dy), nk);
      }
    }
    this.propagate(heap, added, changed, null);
    return this.commitChanges(changed, added);
  }

  /**
   * Dijkstra relaxation over town land (cells with a town id, plus `extra` cells not yet
   * assigned). Each improved cell takes the owner of the cell it was reached from (or
   * `forceId` for a new town's region). Records previous owners in `changed`.
   */
  propagate(heap, extra, changed, forceId) {
    while (heap.size > 0) {
      const k = heap.pop();
      const d = heap.lastPriority;
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      if (d > this.distAt(x, y)) continue;
      const id = this.idAt(x, y);
      for (let s = 0; s < 8; s++) {
        const nx = x + NEIGHBORS_8[s][0];
        const ny = y + NEIGHBORS_8[s][1];
        const nk = packCell(nx, ny);
        if (!(extra && extra.has(nk)) && !this.isTownCell(nx, ny)) continue;
        const nd = d + NEIGHBORS_8[s][2];
        if (nd < this.distAt(nx, ny) - 1e-9) {
          if (!changed.has(nk)) changed.set(nk, this.idAt(nx, ny));
          this.setField(nx, ny, nd, s);
          this.setId(nx, ny, forceId || id);
          heap.push(nd, nk);
        }
      }
    }
  }

  // The region a new town seated at `seat` would win from the current zones (nothing is changed).
  trialRegion(seat) {
    const won = new Map(); // packed cell -> tentative distance
    const heap = new MinHeap();
    won.set(seat, 0);
    heap.push(0, seat);
    while (heap.size > 0) {
      const k = heap.pop();
      const d = heap.lastPriority;
      if (d > won.get(k)) continue;
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      for (const [dx, dy, w] of NEIGHBORS_8) {
        const nx = x + dx;
        const ny = y + dy;
        const nk = packCell(nx, ny);
        if (!this.isTownCell(nx, ny)) continue;
        const nd = d + w;
        if (nd < this.distAt(nx, ny) - 1e-9 && nd < (won.has(nk) ? won.get(nk) : Infinity) - 1e-9) {
          won.set(nk, nd);
          heap.push(nd, nk);
        }
      }
    }
    return won;
  }

  // Seat for a region: its blank cell nearest the centre of mass (any cell if it has no blank).
  seatOf(cells) {
    let sx = 0;
    let sy = 0;
    const pts = [];
    for (const k of cells) {
      const x = Math.round(k / 1048576);
      const y = k - x * 1048576;
      pts.push([k, x, y]);
      sx += x;
      sy += y;
    }
    sx /= pts.length;
    sy /= pts.length;
    let best = null; // packed cells can be negative: null means none
    let bestD = Infinity;
    let bestBlank = false;
    for (const [k, x, y] of pts) {
      const isBlank = this.world.countAdjacentMines(x, y) === 0;
      if (bestBlank && !isBlank) continue;
      const d = (x - sx) ** 2 + (y - sy) ** 2;
      if ((isBlank && !bestBlank) || d < bestD) {
        bestD = d;
        best = k;
        bestBlank = isBlank;
      }
    }
    return best;
  }

  /**
   * Applies changed cells to the clusters (membership, size, garrison growth), founds
   * new towns in oversized zones, and rebuilds the roads of every zone whose field moved.
   * Returns the ids touched (for recolouring).
   */
  commitChanges(changed, added) {
    const affected = new Set();
    const rebuild = () => {
      // Re-derive members of every cluster that lost or gained cells.
      const gained = new Map();
      for (const [k, prev] of changed) {
        const x = Math.round(k / 1048576);
        const y = k - x * 1048576;
        const id = this.idAt(x, y);
        if (prev) affected.add(prev);
        affected.add(id);
        if (id !== prev) {
          if (!gained.has(id)) gained.set(id, [[], []]);
          gained.get(id)[0].push(x);
          gained.get(id)[1].push(y);
        }
      }
      for (const id of affected) {
        const c = this.clusters.get(id);
        if (!c) continue;
        const xs = [];
        const ys = [];
        for (let i = 0; i < c.xs.length; i++) {
          if (this.idAt(c.xs[i], c.ys[i]) === id) {
            xs.push(c.xs[i]);
            ys.push(c.ys[i]);
          }
        }
        const g = gained.get(id);
        if (g) {
          for (let i = 0; i < g[0].length; i++) {
            xs.push(g[0][i]);
            ys.push(g[1][i]);
          }
          gained.delete(id); // count each gain once even if rebuild() runs again
        }
        let sx = 0;
        let sy = 0;
        let blanks = 0;
        for (let i = 0; i < xs.length; i++) {
          sx += xs[i] + 0.5;
          sy += ys[i] + 0.5;
          if (this.world.countAdjacentMines(xs[i], ys[i]) === 0) blanks++;
        }
        Object.assign(c, { xs, ys, size: xs.length, blanks, mx: sx / xs.length, my: sy / xs.length });
        if (this.world.rules !== "live" && c.owner === "neutral") c.owner = Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
        this.grow(c);
      }
      changed.clear();
    };
    rebuild();

    // Oversized zones found a new town in their far part, if it has enough blank land.
    const tried = new Set();
    for (let guard = 0; guard < 200; guard++) {
      let big = null;
      for (const id of affected) {
        const c = this.clusters.get(id);
        if (c && c.owner && c.size > CONFIG.ZONE_MAX && !tried.has(id) && (!big || c.size > big.size || (c.size === big.size && c.id < big.id))) big = c;
      }
      if (!big) break;
      // Far part: around the zone's blank cell farthest (by walking) from its town.
      let far = null; // packed cells can be negative: null means none
      let farD = -1;
      for (let i = 0; i < big.xs.length; i++) {
        if (this.world.countAdjacentMines(big.xs[i], big.ys[i]) !== 0) continue;
        const d = this.distAt(big.xs[i], big.ys[i]);
        if (d > farD) {
          farD = d;
          far = packCell(big.xs[i], big.ys[i]);
        }
      }
      if (far === null || farD === 0) {
        tried.add(big.id);
        continue;
      }
      const blanksIn = (won) => {
        let n = 0;
        for (const k of won.keys()) {
          const x = Math.round(k / 1048576);
          if (this.world.countAdjacentMines(x, k - x * 1048576) === 0) n++;
        }
        return n;
      };
      let won = this.trialRegion(far);
      if (blanksIn(won) < CONFIG.TOWN_MIN_BLANKS) {
        tried.add(big.id);
        continue;
      }
      // Lloyd for the new town among the fixed ones: re-seat on its region's blank cell nearest the centre.
      let seat = far;
      for (let iter = 0; iter < CONFIG.LLOYD_ITERS; iter++) {
        const next = this.seatOf(won.keys());
        if (next === seat || next === null) break;
        seat = next;
        won = this.trialRegion(seat);
      }
      // Found it: the seat and everything it wins.
      const id = this.nextId++;
      const gx = Math.round(seat / 1048576);
      const gy = seat - gx * 1048576;
      const c = { id, color: -1, owner: null, units: 0, granted: 0, xs: [], ys: [], size: 0, blanks: 0, gx, gy,
        cx: Math.floor(gx / CONFIG.CHUNK_SIZE), cy: Math.floor(gy / CONFIG.CHUNK_SIZE), mx: gx + 0.5, my: gy + 0.5 };
      c.owner = this.world.rules === "live" ? "player" : Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
      this.clusters.set(id, c);
      this.seatAt.set(seat, id);
      this.incident.set(id, new Set());
      changed.set(seat, this.idAt(gx, gy));
      this.setField(gx, gy, 0, -1);
      this.setId(gx, gy, id);
      const heap = new MinHeap();
      heap.push(0, seat);
      this.propagate(heap, null, changed, id);
      rebuild();
    }

    this.rebuildRoads(affected);
    return [...affected].filter((id) => this.clusters.has(id));
  }

  // Roads of the given zones: cheapest contact with each touching zone, traced back to both seats.
  rebuildRoads(ids) {
    for (const id of ids) {
      const keys = this.incident.get(id);
      if (!keys) continue;
      for (const key of [...keys]) {
        const e = this.edges.get(key);
        this.edges.delete(key);
        if (!e) continue;
        const other = e.a === id ? e.b : e.a;
        const ok = this.incident.get(other);
        if (ok) ok.delete(key);
        keys.delete(key);
      }
    }
    const best = new Map();
    for (const id of ids) {
      const c = this.clusters.get(id);
      if (!c || !c.owner) continue;
      for (let i = 0; i < c.xs.length; i++) {
        const x = c.xs[i];
        const y = c.ys[i];
        const di = this.distAt(x, y);
        for (const [dx, dy, w] of NEIGHBORS_8) {
          const b = this.idAt(x + dx, y + dy);
          if (!b || b === id || !this.isTownCell(x + dx, y + dy)) continue;
          const cost = di + w + this.distAt(x + dx, y + dy);
          const a1 = Math.min(id, b);
          const b1 = Math.max(id, b);
          const key = `${a1}:${b1}`;
          const cur = best.get(key);
          // contact stored as (cell in zone a1, cell in zone b1)
          const pa = id === a1 ? [x, y] : [x + dx, y + dy];
          const pb = id === a1 ? [x + dx, y + dy] : [x, y];
          if (!cur || cost < cur.cost - 1e-9) best.set(key, { a: a1, b: b1, pa, pb, cost });
        }
      }
    }
    for (const [key, { a, b, pa, pb, cost }] of best) {
      const [lx, ly] = this.traceToSeat(pa[0], pa[1]);
      const [rx, ry] = this.traceToSeat(pb[0], pb[1]);
      const xs = lx.reverse().concat(rx);
      const ys = ly.reverse().concat(ry);
      this.edges.set(key, { a, b, xs, ys, length: cost, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
      this.incident.get(a).add(key);
      this.incident.get(b).add(key);
    }
  }

  dropCluster(c) {
    this.clusters.delete(c.id);
    this.seatAt.delete(packCell(c.gx, c.gy));
    const keys = this.incident.get(c.id);
    if (keys) {
      for (const key of keys) {
        const e = this.edges.get(key);
        if (!e) continue;
        this.edges.delete(key);
        const other = e.a === c.id ? e.b : e.a;
        const ok = this.incident.get(other);
        if (ok) ok.delete(key);
      }
    }
    this.incident.delete(c.id);
  }

  partition(comp) {
    const n = comp.xs.length;
    const blank = new Uint8Array(n);
    let blanks = 0;
    for (let i = 0; i < n; i++) {
      blank[i] = this.world.countAdjacentMines(comp.xs[i], comp.ys[i]) === 0 ? 1 : 0;
      blanks += blank[i];
    }

    // Towns already in this pocket are permanent: founded = settled, never moved or dropped.
    // Non-town clusters (pockets without enough blank land) are just recomputed.
    const seeds = []; // { id, li, prev (old cluster or null), pinned }
    const oldIds = new Set();
    for (let i = 0; i < n; i++) {
      const id = this.idAt(comp.xs[i], comp.ys[i]);
      if (id) oldIds.add(id);
    }
    let legacy = null; // largest old non-town cluster: its id/colour carries over
    for (const id of oldIds) {
      const c = this.clusters.get(id);
      if (!c) continue;
      this.dropCluster(c);
      if (c.owner) {
        const li = comp.index.get(packCell(c.gx, c.gy));
        if (li !== undefined) seeds.push({ id, li, prev: c, pinned: true });
      } else if (!legacy || c.size > legacy.size) {
        legacy = c;
      }
    }
    const isTown = seeds.length > 0 || blanks >= CONFIG.TOWN_MIN_BLANKS;
    if (seeds.length === 0) {
      // Founding (or a pocket without enough blank land to hold a town).
      seeds.push({ id: legacy ? legacy.id : 0, li: this.seatNear(comp, blank, null, -1), prev: legacy, pinned: false });
    }

    // Lloyd for the new towns only: each is seated on its region's blank cell
    // nearest the centre of mass, around the fixed towns.
    const settle = () => {
      let f = null;
      for (let iter = 0; iter <= CONFIG.LLOYD_ITERS; iter++) {
        f = geodesic(comp, seeds.map((s) => s.li));
        if (iter === CONFIG.LLOYD_ITERS) break;
        let moved = false;
        seeds.forEach((s, slot) => {
          if (s.pinned) return;
          const li = this.seatNear(comp, blank, f.owner, slot);
          if (li !== s.li) {
            s.li = li;
            moved = true;
          }
        });
        if (!moved) break;
      }
      return f;
    };
    let field = settle();

    // Oversized zones found a new town in their far part, if it has enough blank land.
    if (isTown) {
      const tried = new Set(); // zones whose far part cannot host a town (right now)
      for (let guard = 0; guard < 200; guard++) {
        const sizes = new Array(seeds.length).fill(0);
        for (let i = 0; i < n; i++) sizes[field.owner[i]]++;
        let big = -1;
        for (let slot = 0; slot < seeds.length; slot++) {
          if (sizes[slot] > CONFIG.ZONE_MAX && !tried.has(seeds[slot]) && (big < 0 || sizes[slot] > sizes[big])) big = slot;
        }
        if (big < 0) break;
        // Far part: around the zone's blank cell farthest (by walking) from its town.
        let far = -1;
        for (let i = 0; i < n; i++) {
          if (field.owner[i] === big && blank[i] && (far < 0 || field.dist[i] > field.dist[far])) far = i;
        }
        if (far < 0 || field.dist[far] === 0) {
          tried.add(seeds[big]);
          continue;
        }
        const trial = geodesic(comp, seeds.map((s) => s.li).concat(far));
        let farBlanks = 0;
        for (let i = 0; i < n; i++) if (trial.owner[i] === seeds.length && blank[i]) farBlanks++;
        if (farBlanks < CONFIG.TOWN_MIN_BLANKS) {
          tried.add(seeds[big]);
          continue;
        }
        seeds.push({ id: 0, li: far, prev: null, pinned: false });
        field = settle();
      }
    }
    const { owner, dist, parent } = field;

    // Commit clusters.
    const groups = seeds.map(() => ({ xs: [], ys: [], sx: 0, sy: 0, blanks: 0, idx: [] }));
    for (let i = 0; i < n; i++) {
      const g = groups[owner[i]];
      g.idx.push(i);
      g.xs.push(comp.xs[i]);
      g.ys.push(comp.ys[i]);
      g.sx += comp.xs[i] + 0.5;
      g.sy += comp.ys[i] + 0.5;
      g.blanks += blank[i];
    }
    const touched = [];
    const bySlot = [];
    seeds.forEach((s, slot) => {
      const g = groups[slot];
      if (g.xs.length === 0) return;
      const id = s.id || this.nextId++;
      for (let i = 0; i < g.xs.length; i++) this.setId(g.xs[i], g.ys[i], id);
      // Keep the field (distance, step back to the seat) so later reveals can be incremental.
      for (const li of g.idx) {
        const p = parent[li];
        let dir = -1;
        if (p >= 0) {
          const dx = comp.xs[li] - comp.xs[p];
          const dy = comp.ys[li] - comp.ys[p];
          dir = NEIGHBORS_8.findIndex(([ax, ay]) => ax === dx && ay === dy);
        }
        this.setField(comp.xs[li], comp.ys[li], isTown ? dist[li] : Infinity, isTown ? dir : -1);
      }
      const gx = comp.xs[s.li];
      const gy = comp.ys[s.li];
      const c = s.prev || { id, color: -1, owner: null, units: 0, granted: 0 };
      Object.assign(c, {
        id,
        size: g.xs.length,
        blanks: g.blanks, // buildable land in the zone; drives the garrison
        mx: g.sx / g.xs.length,
        my: g.sy / g.xs.length,
        gx,
        gy,
        cx: Math.floor(gx / CONFIG.CHUNK_SIZE),
        cy: Math.floor(gy / CONFIG.CHUNK_SIZE),
        xs: g.xs,
        ys: g.ys
      });
      if (isTown) {
        // Undecided settlements take their seat chunk's status (neutral until cleared).
        if (this.world.rules === "live") c.owner = c.owner || "player"; // live: yours from founding
        else if (!c.owner || c.owner === "neutral") c.owner = Realm.ownerFor(this.world.chunkStatus(c.cx, c.cy));
        this.grow(c);
        this.seatAt.set(packCell(gx, gy), id);
        this.incident.set(id, new Set());
      }
      this.clusters.set(id, c);
      bySlot[slot] = c;
      touched.push(id);
    });

    if (isTown && seeds.length >= 2) this.buildRoads(comp, bySlot, owner, dist, parent);
    return touched;
  }

  // Roads: cheapest contact between each pair of touching clusters, traced back to both seats.
  buildRoads(comp, bySlot, owner, dist, parent) {
    const n = comp.xs.length;
    const best = new Map();
    for (let i = 0; i < n; i++) {
      const a = owner[i];
      for (let k = 0; k < 8; k++) {
        const j = comp.nbr[i * 8 + k];
        if (j < 0) continue;
        const b = owner[j];
        if (b <= a) continue;
        const cost = dist[i] + NEIGHBORS_8[k][2] + dist[j];
        const key = a * 65536 + b;
        const cur = best.get(key);
        if (!cur || cost < cur.cost) best.set(key, { a, b, i, j, cost });
      }
    }
    for (const { a, b, i, j, cost } of best.values()) {
      const ca = bySlot[a];
      const cb = bySlot[b];
      if (!ca || !cb) continue;
      const left = [];
      for (let c = i; c >= 0; c = parent[c]) left.push(c);
      left.reverse();
      const right = [];
      for (let c = j; c >= 0; c = parent[c]) right.push(c);
      const path = left.concat(right);
      const xs = path.map((c) => comp.xs[c]);
      const ys = path.map((c) => comp.ys[c]);
      const key = ca.id < cb.id ? `${ca.id}:${cb.id}` : `${cb.id}:${ca.id}`;
      this.edges.set(key, {
        a: Math.min(ca.id, cb.id),
        b: Math.max(ca.id, cb.id),
        xs,
        ys,
        length: cost,
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys)
      });
      this.incident.get(ca.id).add(key);
      this.incident.get(cb.id).add(key);
    }
  }

  // Seat for a region (owner slot, or the whole pocket): the blank cell nearest its
  // centre of mass, or the nearest cell of any kind if the region has no blank.
  seatNear(comp, blank, owner, slot) {
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    const n = comp.xs.length;
    for (let i = 0; i < n; i++) {
      if (owner && owner[i] !== slot) continue;
      sx += comp.xs[i];
      sy += comp.ys[i];
      cnt++;
    }
    sx /= cnt;
    sy /= cnt;
    let best = -1;
    let bestD = Infinity;
    let bestBlank = false;
    for (let i = 0; i < n; i++) {
      if (owner && owner[i] !== slot) continue;
      const isBlank = blank[i] === 1;
      if (bestBlank && !isBlank) continue;
      const d = (comp.xs[i] - sx) ** 2 + (comp.ys[i] - sy) ** 2;
      if ((isBlank && !bestBlank) || d < bestD) {
        bestD = d;
        best = i;
        bestBlank = isBlank;
      }
    }
    return best;
  }

  /** Greedy colouring; clusters within 2 cells of each other are neighbours. */
  recolor(ids) {
    const palette = CONFIG.POCKET_COLORS.length;
    const list = ids.map((id) => this.clusters.get(id)).filter(Boolean);
    list.sort((a, b) => b.size - a.size || a.id - b.id);

    for (const c of list) {
      const neighborColors = new Array(palette).fill(0);
      const checked = new Set([c.id]);
      for (let i = 0; i < c.xs.length; i++) {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nid = this.idAt(c.xs[i] + dx, c.ys[i] + dy);
            if (!nid || checked.has(nid)) continue;
            checked.add(nid);
            const nc = this.clusters.get(nid);
            if (nc && nc.color >= 0) neighborColors[nc.color]++;
          }
        }
      }
      if (c.color >= 0 && neighborColors[c.color] === 0) continue;
      const free = [];
      for (let k = 0; k < palette; k++) if (neighborColors[k] === 0) free.push(k);
      if (free.length > 0) {
        c.color = free[(c.id * 7) % free.length]; // spread hues, deterministic
      } else {
        c.color = neighborColors.indexOf(Math.min(...neighborColors));
      }
    }
  }
}

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgbToHex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mixHex = (a, b, t) => {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex(ca.map((v, i) => v + (cb[i] - v) * t));
};

// Precomputed colour ramp for the closed-tile density tint.
const DENSITY_LUT_SIZE = 64;
const DENSITY_LUT = Array.from({ length: DENSITY_LUT_SIZE }, (_, i) => {
  const stops = CONFIG.DENSITY_TINT;
  const t = Math.pow(i / (DENSITY_LUT_SIZE - 1), CONFIG.DENSITY_TINT_GAMMA) * (stops.length - 1);
  const k = Math.min(stops.length - 2, Math.floor(t));
  return mixHex(stops[k], stops[k + 1], t - k);
});

const OPEN_BASE = "#161b22";
const DEFUSED = {
  clean: { ink: "#3fb950" }, // yours / clean
  tainted: { ink: "#d29922" } // enemy's / tainted
};
const POCKET_FILLS = CONFIG.POCKET_COLORS.map((c) => mixHex(OPEN_BASE, c, CONFIG.POCKET_TINT_ALPHA));

/**
 * Handles Canvas 2D rendering, camera projection, and swipe trajectory trails.
 */
class BoardRenderer {
  constructor(canvas, world, realm) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.realm = realm;
    this.showClusters = false;
    this.showRoads = true;
    this.selected = null; // selected settlement id

    this.width = 0;
    this.height = 0;
    this.camX = 0;
    this.camY = 0;
    this.zoom = 1;
    this.showSeams = false;
    this.heartStatus = null; // (cx, cy) -> "open" | "clean" | "tainted", installed by the app

    this.hoverCell = null;
    this.trail = [];
    this.popups = []; // floating "+N" texts: { gx, gy, text, t }
  }

  resize() {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  screenToWorld(sx, sy) {
    const tilePx = CONFIG.BASE_TILE * this.zoom;
    return {
      gx: Math.floor((sx - this.width / 2) / tilePx + this.camX),
      gy: Math.floor((sy - this.height / 2) / tilePx + this.camY)
    };
  }

  // quiet: small and dim, for routine events (towns collecting, upkeep) that
  // should not pull the eye away from sweeping.
  addPopup(gx, gy, text, quiet = false) {
    this.popups.push({ gx, gy, text, quiet, t: performance.now() });
  }

  renderPopups(now, tilePx) {
    const { ctx, popups, camX, camY, width, height } = this;
    while (popups.length > 0 && now - popups[0].t > CONFIG.POPUP_TTL) popups.shift();
    if (popups.length === 0) return;
    ctx.save();
    const loud = `800 ${Math.max(12, Math.floor(tilePx * 0.5))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const soft = `700 ${Math.max(9, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of popups) {
      const life = (now - p.t) / CONFIG.POPUP_TTL;
      const x = (p.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (p.gy + 0.5 - camY) * tilePx + height / 2 - life * tilePx * (p.quiet ? 0.6 : 1.2);
      ctx.font = p.quiet ? soft : loud;
      ctx.globalAlpha = (1 - life * life) * (p.quiet ? 0.5 : 1);
      ctx.lineWidth = p.quiet ? 2 : 3;
      ctx.strokeStyle = "rgba(13, 17, 23, 0.9)";
      ctx.strokeText(p.text, x, y);
      ctx.fillStyle = p.text === "+0" || p.text === "−1" ? "#8b949e" : p.text.endsWith("☠") ? "#e3b341" : "#7ee787";
      ctx.fillText(p.text, x, y);
    }
    ctx.restore();
  }

  addTrailPoint(x, y) {
    this.trail.push({ x, y, t: performance.now() });
  }

  render(now) {
    const { ctx, width, height, camX, camY, zoom, world } = this;
    ctx.clearRect(0, 0, width, height);

    const tilePx = CONFIG.BASE_TILE * zoom;
    const halfCols = Math.ceil(width / (2 * tilePx)) + 1;
    const halfRows = Math.ceil(height / (2 * tilePx)) + 1;

    const minGx = Math.floor(camX - halfCols);
    const maxGx = Math.ceil(camX + halfCols);
    const minGy = Math.floor(camY - halfRows);
    const maxGy = Math.ceil(camY + halfRows);

    ctx.font = `700 ${Math.max(10, Math.floor(tilePx * 0.52))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Density ramp normalisation: 0 at the starting density, 1 at the cap.
    const dStart = world.density;
    const dSpan = Math.max(1e-6, Math.max(dStart, CONFIG.DENSITY_MAX) - dStart);
    // Numbers and mine dots are drawn after roads so roads never cover them.
    const glyphs = [];
    const lairs = []; // active lair centres (live rules), drawn as pulsing halos on top

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const sx = (gx - camX) * tilePx + width / 2;
        const sy = (gy - camY) * tilePx + height / 2;
        const pad = Math.max(1, tilePx * 0.045);
        const size = tilePx - pad * 2;

        const state = world.getCellState(gx, gy);
        const isHovered = this.hoverCell && this.hoverCell.gx === gx && this.hoverCell.gy === gy;

        if (state.revealed) {
          let fill = OPEN_BASE;
          if (state.exploded) {
            fill = "#da3633";
          } else if (this.showClusters && world.mode === "kingdom") {
            const cluster = this.realm.clusters.get(this.realm.idAt(gx, gy));
            if (cluster && cluster.color >= 0) fill = POCKET_FILLS[cluster.color];
          }
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();
          if (state.exploded && world.isActiveLair(gx, gy)) lairs.push(sx + tilePx / 2, sy + tilePx / 2);

          if (state.mine) {
            glyphs.push(0, sx + tilePx / 2, sy + tilePx / 2);
          } else {
            // Harvested numbers stay as faint digits (still needed for sweeping across seams).
            const adj = world.countAdjacentMines(gx, gy);
            if (adj > 0) glyphs.push(state.claimed ? adj + 100 : adj, sx + tilePx / 2, sy + tilePx / 2);
          }
        } else if (state.mine && state.claimed && !state.exploded) {
          // Claimed mine: stays a raised (closed-looking) tile with a faint dot, so it
          // still reads as a mine and the numbers around it still add up.
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          ctx.fillStyle = DENSITY_LUT[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();
          glyphs.push(-4, sx + tilePx / 2, sy + tilePx / 2);
        } else if (state.disabled || state.known) {
          // Known / defused mine: a closed tile with a thin ring (green = yours, amber = enemy's).
          // Kept subtle so towns claiming nearby do not pull the eye while sweeping.
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          const tint = DENSITY_LUT[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.fillStyle = isHovered && state.claimable ? mixHex(tint, "#3fb950", 0.18) : tint;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();
          glyphs.push(state.clean ? -1 : -2, sx + tilePx / 2, sy + tilePx / 2);
        } else {
          const t = Math.min(1, Math.max(0, (world.densityAt(gx, gy) - dStart) / dSpan));
          const tint = DENSITY_LUT[Math.round(t * (DENSITY_LUT_SIZE - 1))];
          ctx.fillStyle = isHovered ? mixHex(tint, "#58a6ff", 0.12) : tint;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.14));
          ctx.fill();

          ctx.strokeStyle = isHovered ? "#58a6ff" : "rgba(255, 255, 255, 0.06)";
          ctx.lineWidth = isHovered ? 1.5 : 1;
          ctx.stroke();
        }

        if (this.showSeams) {
          const lx = ((gx % CONFIG.CHUNK_SIZE) + CONFIG.CHUNK_SIZE) % CONFIG.CHUNK_SIZE;
          const ly = ((gy % CONFIG.CHUNK_SIZE) + CONFIG.CHUNK_SIZE) % CONFIG.CHUNK_SIZE;
          ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
          ctx.lineWidth = 1;
          if (lx === 0) {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx, sy + tilePx);
            ctx.stroke();
          }
          if (ly === 0) {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + tilePx, sy);
            ctx.stroke();
          }
        }
      }
    }

    const kingdom = world.mode === "kingdom";
    if (this.showSeams) this.renderProvinceLabels(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom && this.showRoads) this.renderRoads(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom || (this.assistTarget && this.assistTarget())) this.renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx);

    for (let i = 0; i < glyphs.length; i += 3) {
      const kind = glyphs[i];
      if (kind === -1 || kind === -2) {
        // Defused mine: hollow ring with a small core (green clean, amber tainted).
        const look = kind === -1 ? DEFUSED.clean : DEFUSED.tainted;
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = look.ink;
        ctx.lineWidth = Math.max(1, tilePx * 0.05);
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (kind === -4) {
        ctx.fillStyle = "rgba(139, 148, 158, 0.35)";
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], Math.max(1.5, tilePx * 0.11), 0, Math.PI * 2);
        ctx.fill();
      } else if (kind > 100) {
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = CONFIG.NUMBER_COLORS[kind - 100] || "#e6edf3";
        ctx.fillText(String(kind - 100), glyphs[i + 1], glyphs[i + 2] + 1);
        ctx.globalAlpha = 1;
      } else if (kind === 0) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.24, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = CONFIG.NUMBER_COLORS[kind] || "#e6edf3";
        ctx.fillText(String(kind), glyphs[i + 1], glyphs[i + 2] + 1);
      }
    }

    if (kingdom) this.renderVertices(minGx, maxGx, minGy, maxGy, tilePx);
    if (world.relics.length) this.renderRelics(minGx, maxGx, minGy, maxGy, tilePx);
    if (world.pings.length) this.renderPings(tilePx, now);
    if (lairs.length) {
      // Active lairs: pulsing amber halo until their chunk is cleared.
      const pulse = 0.5 + 0.5 * Math.sin(now / 260);
      ctx.save();
      ctx.strokeStyle = `rgba(227, 179, 65, ${0.5 + 0.45 * pulse})`;
      ctx.lineWidth = Math.max(2, tilePx * 0.1);
      for (let i = 0; i < lairs.length; i += 2) {
        ctx.beginPath();
        ctx.arc(lairs[i], lairs[i + 1], tilePx * (0.62 + 0.12 * pulse), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Lair labels go on top of everything on the board so they stay readable.
    if (kingdom) this.renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx, true);
    this.renderPopups(now, tilePx);
    this.renderTrail(now);
  }

  /**
   * Meaningful chunk borders (independent of the Seams debug view):
   *  - the 4 heartland chunks, outlined in their status colour (green / amber / grey dashed);
   *  - red: a chunk that must be cleared — active lairs (live rules) or a hit that is
   *    festering (chunk rules) — labelled with the safe cells still to open.
   */
  renderChunkBorders(minGx, maxGx, minGy, maxGy, tilePx, labelsOnly = false) {
    const { ctx, camX, camY, width, height, world } = this;
    const size = CONFIG.CHUNK_SIZE;
    const toX = (gx) => (gx - camX) * tilePx + width / 2;
    const toY = (gy) => (gy - camY) * tilePx + height / 2;
    const outline = (cx, cy, inset, color, lineWidth, dash) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.roundRect(
        toX(cx * size) + inset,
        toY(cy * size) + inset,
        size * tilePx - 2 * inset,
        size * tilePx - 2 * inset,
        Math.max(4, tilePx * 0.4)
      );
      ctx.stroke();
    };
    const w = Math.max(1, Math.min(1.75, tilePx * 0.05));
    ctx.save();

    if (this.heartStatus && !labelsOnly && world.mode === "kingdom") {
      for (const [cx, cy] of CONFIG.HEARTLAND) {
        const st = this.heartStatus(cx, cy);
        const color =
          st === "clean" ? "rgba(63, 185, 80, 0.38)" : st === "tainted" ? "rgba(210, 153, 34, 0.5)" : "rgba(139, 148, 158, 0.28)";
        outline(cx, cy, 3, color, w, st === "open" ? [6, 6] : []);
      }
    }

    const assist = this.assistTarget && this.assistTarget();
    if (assist && !labelsOnly) {
      ctx.lineDashOffset = -performance.now() / 60; // marching ants while the solver works
      outline(assist.cx, assist.cy, 2, "rgba(56, 189, 248, 0.7)", w + 0.5, [5, 5]);
      ctx.lineDashOffset = 0;
    }

    const cx0 = Math.floor(minGx / size);
    const cx1 = Math.floor(maxGx / size);
    const cy0 = Math.floor(minGy / size);
    const cy1 = Math.floor(maxGy / size);
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.32))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (!this.mustClear(cx, cy)) continue;
        const chunk = world.chunks.get(`${cx},${cy}`);
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 400);
        if (!labelsOnly) outline(cx, cy, 1, `rgba(248, 81, 73, ${0.35 + 0.2 * pulse})`, w, []);
        if (labelsOnly && tilePx >= 10) {
          const label = `☠ ${provinceName(cx, cy)} · ${chunk.safeLeft} left`;
          const x = toX(cx * size) + 8;
          const y = toY(cy * size) + 6;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = "rgba(13, 17, 23, 0.88)"; // solid enough to read over numbers
          ctx.beginPath();
          ctx.roundRect(x - 4, y - 2, tw + 8, Math.max(13, tilePx * 0.32) + 4, 5);
          ctx.fill();
          ctx.fillStyle = "rgba(255, 123, 114, 0.85)";
          ctx.fillText(label, x, y);
        }
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // A province that must be cleared: active lairs (live rules) or a festering hit (chunk rules).
  mustClear(cx, cy) {
    const { world } = this;
    if (world.mode !== "kingdom") return false;
    const chunk = world.chunks.get(`${cx},${cy}`);
    if (!chunk || chunk.disabled) return false;
    return world.rules === "live" ? chunk.craters.length > 0 : chunk.tainted;
  }

  // Seams view: each province's name in its top-left corner (lair provinces carry it in their red label).
  renderProvinceLabels(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const size = CONFIG.CHUNK_SIZE;
    ctx.save();
    ctx.font = `600 ${Math.max(10, Math.floor(tilePx * 0.34))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(56, 189, 248, 0.6)";
    for (let cy = Math.floor(minGy / size); cy <= Math.floor(maxGy / size); cy++) {
      for (let cx = Math.floor(minGx / size); cx <= Math.floor(maxGx / size); cx++) {
        if (this.mustClear(cx, cy)) continue;
        ctx.fillText(provinceName(cx, cy), (cx * size - camX) * tilePx + width / 2 + 4, (cy * size - camY) * tilePx + height / 2 + 3);
      }
    }
    ctx.restore();
  }

  // Relics (goal digits opened): thin dotted gold ring, denser and brighter while held.
  // Dowsing cones: a soft gold compass sector (22.5°) from each ping spot, fading with distance.
  // Cones fade out after a few seconds: remembering them is the player's job.
  renderPings(tilePx, now) {
    const { ctx, camX, camY, width, height, world } = this;
    const reach = CONFIG.PING_RADIUS * tilePx;
    const half = Math.PI / 16;
    ctx.save();
    for (const p of world.pings) {
      const age = now - p.born;
      const fade = age < CONFIG.PING_SHOW_MS ? 1 : 1 - (age - CONFIG.PING_SHOW_MS) / CONFIG.PING_FADE_MS;
      if (!(fade > 0)) continue;
      ctx.globalAlpha = fade;
      const x = (p.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (p.gy + 0.5 - camY) * tilePx + height / 2;
      const a = (p.sector * Math.PI) / 8;
      const g = ctx.createRadialGradient(x, y, tilePx * 0.5, x, y, reach);
      g.addColorStop(0, "rgba(255, 215, 90, 0.16)");
      g.addColorStop(0.35, "rgba(255, 215, 90, 0.07)");
      g.addColorStop(1, "rgba(255, 215, 90, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, reach, a - half, a + half);
      ctx.closePath();
      ctx.fill();
      // Edges, faint and dotted, so overlapping cones stay readable.
      ctx.strokeStyle = "rgba(255, 215, 90, 0.28)";
      ctx.lineWidth = Math.max(1, tilePx * 0.03);
      ctx.setLineDash([Math.max(2, tilePx * 0.1), Math.max(4, tilePx * 0.25)]);
      for (const e of [a - half, a + half]) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(e) * reach * 0.6, y + Math.sin(e) * reach * 0.6);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      // The spot itself: a small gold diamond.
      const r = tilePx * 0.22;
      ctx.fillStyle = "rgba(255, 215, 90, 0.85)";
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  renderRelics(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height, world } = this;
    ctx.save();
    ctx.lineWidth = Math.max(1, tilePx * 0.035);
    ctx.lineCap = "round";
    const dot = Math.max(0.5, tilePx * 0.01);
    for (const r of world.relics) {
      if (r.gx < minGx || r.gx > maxGx || r.gy < minGy || r.gy > maxGy) continue;
      const held = world.relicHeld(r);
      // Thin dotted ring: brighter and denser while held, faint and sparse while not.
      ctx.strokeStyle = held ? "rgba(255, 215, 90, 0.85)" : "rgba(255, 215, 90, 0.4)";
      ctx.setLineDash(held ? [dot, Math.max(2, tilePx * 0.08)] : [dot, Math.max(3, tilePx * 0.16)]);
      ctx.beginPath();
      ctx.arc((r.gx + 0.5 - camX) * tilePx + width / 2, (r.gy + 0.5 - camY) * tilePx + height / 2, tilePx * 0.44, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Roads as smoothed polylines through cell centres (quadratic curves via midpoints).
  renderRoads(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const toX = (gx) => (gx + 0.5 - camX) * tilePx + width / 2;
    const toY = (gy) => (gy + 0.5 - camY) * tilePx + height / 2;
    ctx.save();
    ctx.beginPath();
    for (const e of this.realm.edges.values()) {
      if (e.maxX < minGx || e.minX > maxGx || e.maxY < minGy || e.minY > maxGy) continue;
      const { xs, ys } = e;
      ctx.moveTo(toX(xs[0]), toY(ys[0]));
      for (let i = 1; i < xs.length - 1; i++) {
        const mx = (toX(xs[i]) + toX(xs[i + 1])) / 2;
        const my = (toY(ys[i]) + toY(ys[i + 1])) / 2;
        ctx.quadraticCurveTo(toX(xs[i]), toY(ys[i]), mx, my);
      }
      ctx.lineTo(toX(xs[xs.length - 1]), toY(ys[ys.length - 1]));
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0, 0, 0, 0.45)"; // casing
    ctx.lineWidth = Math.max(3, tilePx * 0.3);
    ctx.stroke();
    ctx.strokeStyle = CONFIG.ROAD_COLOR;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(1.5, tilePx * 0.16);
    ctx.stroke();
    ctx.restore();
  }

  // Settlements: owner-coloured badge with the garrison size; selection highlights its roads.
  renderVertices(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height, realm } = this;
    const toX = (gx) => (gx + 0.5 - camX) * tilePx + width / 2;
    const toY = (gy) => (gy + 0.5 - camY) * tilePx + height / 2;
    const sel = this.selected !== null ? realm.get(this.selected) : null;
    // Own neighbours of the selection are move targets.
    const targets = sel ? new Set(realm.neighbors(sel.id).filter((id) => realm.get(id).owner === "player")) : null;
    const r = Math.max(5, tilePx * 0.42);

    // Hovering an enemy settlement previews the combined attack.
    let threat = null;
    if (this.hoverCell) {
      const id = realm.settlementAt(this.hoverCell.gx, this.hoverCell.gy);
      if (id !== undefined && realm.get(id).owner === "enemy") threat = realm.get(id);
    }
    const helpers = threat ? realm.supporters(threat.id) : [];
    const force = helpers.reduce((n, v) => n + v.units - 1, 0);

    const strokeRoads = (centre, ids, color) => {
      ctx.beginPath();
      for (const key of realm.incident.get(centre.id)) {
        const e = realm.edges.get(key);
        const other = e.a === centre.id ? e.b : e.a;
        if (!ids.has(other)) continue;
        ctx.moveTo(toX(e.xs[0]), toY(e.ys[0]));
        for (let i = 1; i < e.xs.length; i++) ctx.lineTo(toX(e.xs[i]), toY(e.ys[i]));
      }
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, tilePx * 0.1);
      ctx.stroke();
    };

    ctx.save();
    if (sel) strokeRoads(sel, targets, "rgba(165, 214, 255, 0.7)");
    if (threat && helpers.length) {
      strokeRoads(threat, new Set(helpers.map((v) => v.id)), force > threat.units ? "rgba(63, 185, 80, 0.8)" : "rgba(255, 123, 114, 0.8)");
    }

    ctx.font = `800 ${Math.max(9, Math.floor(r * 1.05))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const v of realm.settlements()) {
      if (v.gx < minGx - 1 || v.gx > maxGx + 1 || v.gy < minGy - 1 || v.gy > maxGy + 1) continue;
      const x = toX(v.gx);
      const y = toY(v.gy);
      ctx.fillStyle = CONFIG.OWNER_COLORS[v.owner];
      ctx.strokeStyle = "#0d1117";
      ctx.lineWidth = Math.max(1.5, tilePx * 0.07);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (v.owner === "neutral" && this.world.isTainted(v.cx, v.cy)) {
        // Festering: undecided, but its chunk was hit.
        ctx.strokeStyle = CONFIG.OWNER_COLORS.enemy;
        ctx.lineWidth = Math.max(1.5, tilePx * 0.09);
        ctx.beginPath();
        ctx.arc(x, y, r - ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      const helping = threat && helpers.includes(v);
      if ((sel && (v.id === sel.id || targets.has(v.id))) || helping) {
        ctx.strokeStyle = sel && v.id === sel.id ? "#ffffff" : helping ? "#3fb950" : "#a5d6ff";
        ctx.lineWidth = Math.max(1.5, tilePx * 0.08);
        ctx.setLineDash(sel && v.id === sel.id ? [] : [4, 3]);
        ctx.beginPath();
        ctx.arc(x, y, r + Math.max(2, tilePx * 0.12), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (tilePx >= 14) {
        ctx.fillStyle = "#0d1117";
        ctx.fillText(String(v.units), x, y + 1);
      }
    }

    if (threat) {
      const win = force > threat.units;
      const label = helpers.length ? `⚔ ${force} vs ${threat.units}` : "no road-connected garrison";
      const x = toX(threat.gx);
      const y = toY(threat.gy) - r - Math.max(10, tilePx * 0.45);
      ctx.font = `700 ${Math.max(11, Math.floor(tilePx * 0.4))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const w = ctx.measureText(label).width + 12;
      const h = Math.max(16, tilePx * 0.55);
      ctx.fillStyle = "rgba(13, 17, 23, 0.9)";
      ctx.strokeStyle = !helpers.length ? "#8b949e" : win ? "#3fb950" : "#f85149";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = !helpers.length ? "#8b949e" : win ? "#7ee787" : "#ffa198";
      ctx.fillText(label, x, y + 1);
    }
    ctx.restore();
  }

  renderTrail(now) {
    const { ctx, trail } = this;
    while (trail.length > 0 && now - trail[0].t > CONFIG.TRAIL_TTL) {
      trail.shift();
    }

    if (trail.length < 2) return;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (let i = 1; i < trail.length; i++) {
      const p0 = trail[i - 1];
      const p1 = trail[i];
      const life = 1 - (now - p1.t) / CONFIG.TRAIL_TTL;
      if (life <= 0) continue;

      ctx.strokeStyle = `rgba(56, 189, 248, ${life * 0.85})`;
      ctx.shadowColor = "rgba(56, 189, 248, 0.9)";
      ctx.shadowBlur = 12 * life;
      ctx.lineWidth = Math.max(2, 7 * life);

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }

    ctx.restore();
  }
}

/**
 * Context-aware pointer & wheel controller (swipe-reveal vs. pan vs. zoom).
 */
class InputController {
  constructor(canvas, world, renderer, onStateChange, onTap) {
    this.canvas = canvas;
    this.world = world;
    this.renderer = renderer;
    this.onStateChange = onStateChange;
    this.onTap = onTap; // (worldX, worldY) float coords; fired for a click without drag on open ground
    this.onClaim = null; // (result) after a successful claim
    this.act = null; // (event) applies and logs a world change (set by GameApp)
    this.isFrozen = () => false; // paused: only panning/zooming is allowed
    this.isTargeting = () => false; // solver armed: a tap picks a province instead of revealing
    this.onTarget = null; // (cell) the tapped cell while targeting
    this.downX = 0;
    this.downY = 0;
    this.dragged = false;

    this.gestureMode = null;
    this.activePointerId = null;
    this.lastScreenX = 0;
    this.lastScreenY = 0;
    this.lastSwipeCell = null;
    this.spacePressed = false;
    this.bindEvents();
  }
  bindEvents() {
    const { canvas } = this;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space") this.spacePressed = true;
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this.spacePressed = false;
    });
    canvas.addEventListener("pointerdown", (e) => this.handlePointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.handlePointerMove(e));
    canvas.addEventListener("pointerup", (e) => this.endGesture(e));
    canvas.addEventListener("pointercancel", (e) => this.endGesture(e));
    canvas.addEventListener("pointerleave", (e) => {
      if (this.activePointerId === null && e.pointerType === "mouse") this.renderer.hoverCell = null;
    });
    canvas.addEventListener("wheel", (e) => this.handleWheel(e), { passive: false });
  }
  handlePointerDown(e) {
    if (this.activePointerId !== null) return;
    this.activePointerId = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.dragged = false;
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.renderer.hoverCell = cell; // touch has no hover: the last tapped cell shows in the HUD
    const state = this.world.getCellState(cell.gx, cell.gy);
    const panButton = e.button === 1 || e.button === 2 || this.spacePressed || this.isFrozen() || this.isTargeting();
    if (!panButton && state.claimable) {
      // Claim gesture: tap a claimable mine, or swipe to claim every one you cross.
      this.gestureMode = "claim";
      this.lastSwipeCell = cell;
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      this.claim(cell.gx, cell.gy);
      this.onStateChange();
    } else if (panButton || state.revealed || state.disabled) {
      this.gestureMode = "pan";
      this.canvas.style.cursor = "grabbing";
    } else {
      this.gestureMode = "swipe";
      this.lastSwipeCell = cell;
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      this.act(["r", cell.gx, cell.gy]);
      this.onStateChange();
    }
  }
  handlePointerMove(e) {
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.renderer.hoverCell = cell;
    if (e.pointerId !== this.activePointerId) return;
    if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 6) this.dragged = true;
    if (this.gestureMode === "pan") {
      const tilePx = CONFIG.BASE_TILE * this.renderer.zoom;
      this.renderer.camX -= (e.clientX - this.lastScreenX) / tilePx;
      this.renderer.camY -= (e.clientY - this.lastScreenY) / tilePx;
    } else if (this.gestureMode === "claim") {
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      if (this.lastSwipeCell && (cell.gx !== this.lastSwipeCell.gx || cell.gy !== this.lastSwipeCell.gy)) {
        walkLine(this.lastSwipeCell.gx, this.lastSwipeCell.gy, cell.gx, cell.gy, (x, y) => this.claim(x, y));
        this.lastSwipeCell = cell;
        this.onStateChange();
      }
    } else if (this.gestureMode === "swipe") {
      this.renderer.addTrailPoint(e.clientX, e.clientY);
      if (this.lastSwipeCell && (cell.gx !== this.lastSwipeCell.gx || cell.gy !== this.lastSwipeCell.gy)) {
        this.act(["l", this.lastSwipeCell.gx, this.lastSwipeCell.gy, cell.gx, cell.gy]);
        this.lastSwipeCell = cell;
        this.onStateChange();
      }
    }
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
  }
  claim(gx, gy) {
    const result = this.act(["c", gx, gy]);
    if (!result) return;
    this.renderer.addPopup(gx, gy, `+${result.value}`);
    if (this.onClaim) this.onClaim(result);
  }
  endGesture(e) {
    if (e.pointerId !== this.activePointerId) return;
    if (e.type === "pointerup" && this.gestureMode === "pan" && !this.dragged && e.button === 0 && this.isTargeting()) {
      if (this.onTarget) this.onTarget(this.renderer.screenToWorld(e.clientX, e.clientY));
    } else if (e.type === "pointerup" && this.gestureMode === "pan" && !this.dragged && e.button === 0 && !this.isFrozen()) {
      const r = this.renderer;
      const tilePx = CONFIG.BASE_TILE * r.zoom;
      this.onTap((e.clientX - r.width / 2) / tilePx + r.camX, (e.clientY - r.height / 2) / tilePx + r.camY);
    }
    this.activePointerId = null;
    this.gestureMode = null;
    this.lastSwipeCell = null;
    this.canvas.style.cursor = "crosshair";
  }
  handleWheel(e) {
    e.preventDefault();
    const { renderer } = this;
    const oldTilePx = CONFIG.BASE_TILE * renderer.zoom;
    const worldXBefore = (e.clientX - renderer.width / 2) / oldTilePx + renderer.camX;
    const worldYBefore = (e.clientY - renderer.height / 2) / oldTilePx + renderer.camY;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    renderer.zoom = Math.min(CONFIG.MAX_ZOOM, Math.max(CONFIG.MIN_ZOOM, renderer.zoom * factor));
    const newTilePx = CONFIG.BASE_TILE * renderer.zoom;
    renderer.camX = worldXBefore - (e.clientX - renderer.width / 2) / newTilePx;
    renderer.camY = worldYBefore - (e.clientY - renderer.height / 2) / newTilePx;
    this.onStateChange();
  }
}
/**
• Main application bootstrap and HUD synchronization.
*/
class GameApp {
  constructor() {
    this.canvas = document.getElementById("board");
    this.ui = {
      modeSelect: document.getElementById("modeSelect"),
      rulesSelect: document.getElementById("rulesSelect"),
      densitySelect: document.getElementById("densitySelect"),
      rampSelect: document.getElementById("rampSelect"),
      solvedStat: document.getElementById("solvedStat"),
      resourcesStat: document.getElementById("resourcesStat"),
      townsStat: document.getElementById("townsStat"),
      armyStat: document.getElementById("armyStat"),
      enemyStat: document.getElementById("enemyStat"),
      lairsStat: document.getElementById("lairsStat"),
      lairsBox: document.getElementById("lairsBox"),
      heartStat: document.getElementById("heartStat"),
      fallen: document.getElementById("fallen"),
      fallenStats: document.getElementById("fallenStats"),
      replayBtn: document.getElementById("replayBtn"),
      fallenNewBtn: document.getElementById("fallenNewBtn"),
      pauseBtn: document.getElementById("pauseBtn"),
      assistBtn: document.getElementById("assistBtn"),
      pingBtn: document.getElementById("pingBtn"),
      pingBadge: document.getElementById("pingBadge"),
      clockStat: document.getElementById("clockStat"),
      resourcesBox: document.getElementById("resourcesBox"),
      goalSelect: document.getElementById("goalSelect"),
      relicsBox: document.getElementById("relicsBox"),
      relicsStat: document.getElementById("relicsStat"),
      victoryModal: document.getElementById("victoryModal"),
      victoryTitle: document.getElementById("victoryTitle"),
      victoryStats: document.getElementById("victoryStats"),
      victoryReplay: document.getElementById("victoryReplay"),
      victoryNew: document.getElementById("victoryNew"),
      toastText: document.getElementById("toastText"),
      seamsBtn: document.getElementById("seamsBtn"),
      centerBtn: document.getElementById("centerBtn"),
      resetBtn: document.getElementById("resetBtn"),
      helpBtn: document.getElementById("helpBtn"),
      helpModal: document.getElementById("helpModal"),
      settingsBtn: document.getElementById("settingsBtn"),
      settingsModal: document.getElementById("settingsModal"),
      newWorldModal: document.getElementById("newWorldModal"),
      newWorldStart: document.getElementById("newWorldStart"),
      rulesRow: document.getElementById("rulesRow"),
      seedInput: document.getElementById("seedInput"),
      seedError: document.getElementById("seedError"),
      seedBox: document.getElementById("seedBox"),
      toast: document.getElementById("toast"),
      hitsStat: document.getElementById("hitsStat"),
      clearedStat: document.getElementById("clearedStat"),
      chunksStat: document.getElementById("chunksStat"),
      zoomStat: document.getElementById("zoomStat"),
      cellStat: document.getElementById("cellStat"),
      densityStat: document.getElementById("densityStat"),
      seedStat: document.getElementById("seedStat"),
      clustersStat: document.getElementById("clustersStat"),
      clustersBtn: document.getElementById("clustersBtn"),
      roadsBtn: document.getElementById("roadsBtn")
    };
    this.lastDensityText = "";
    this.lastHits = 0;
    this.toastTimer = null;
    // URL: ?seed=3834&mode=kingdom&rules=live&density=intermediate&ramp=normal&start=0_0
    const url = this.readUrl();
    this.world = new ChunkWorld(
      parseFloat(this.ui.densitySelect.value),
      url.seed ?? randomSeed(),
      this.selectedRamp(),
      this.ui.modeSelect.value,
      this.ui.rulesSelect.value,
      parseInt(this.ui.goalSelect.value, 10)
    );
    this.won = false; // goal reached once (stays won while playing on)
    this.lastRelics = 0;
    this.lastHeld = 0;
    this.urlStart = url.start; // autostart: first click applied once the app is ready
    document.body.dataset.mode = this.world.mode;
    this.realm = new Realm(this.world);
    this.tickNo = 0;
    this.tickAccum = 0;
    this.elapsedMs = 0; // kingdom clock (excludes pauses)
    this.lastFrame = 0;
    this.paused = false;
    this.world.landOwner = (gx, gy) => {
      const c = this.realm.clusters.get(this.realm.idAt(gx, gy));
      return c ? c.owner : null;
    };
    this.world.provinceHolder = (cx, cy) => {
      let player = false;
      for (const c of this.realm.settlements()) {
        if (c.cx !== cx || c.cy !== cy) continue;
        if (c.owner === "enemy") return "enemy";
        if (c.owner === "player") player = true;
      }
      return player ? "player" : null;
    };
    this.lastPocketUpdate = 0;
    this.renderer = new BoardRenderer(this.canvas, this.world, this.realm);
    this.renderer.heartStatus = (cx, cy) => this.heartlandStatus(cx, cy);
    this.input = new InputController(
      this.canvas,
      this.world,
      this.renderer,
      () => this.syncHUD(),
      (wx, wy) => this.handleTap(wx, wy)
    );
    this.input.act = (ev) => this.act(ev);
    this.input.onClaim = (result) => {
      for (const { id, units } of result.gains) {
        const town = this.realm.get(id);
        this.renderer.addPopup(town.gx, town.gy, `+${units}⚑`);
      }
    };
    this.bindUI();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.renderer.selected = null;
    });
    window.addEventListener("resize", () => this.renderer.resize());
    this.renderer.resize();
    this.newLog();
    this.syncHUD();
    this.applyStart(); // ?start=x_y from the URL
    requestAnimationFrame((now) => this.loop(now));
  }
  bindUI() {
    // World setup lives in the New world sheet: nothing resets until Start.
    this.ui.modeSelect.addEventListener("change", () => this.syncRulesRow());
    this.ui.newWorldStart.addEventListener("click", () => this.startNewWorld());
    this.ui.seedInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.startNewWorld();
    });
    this.ui.seedInput.addEventListener("input", () => (this.ui.seedError.textContent = ""));
    this.ui.settingsBtn.addEventListener("click", () => this.openModal(this.ui.settingsModal));
    this.ui.seedBox.addEventListener("click", () => this.copySeed());
    this.ui.seamsBtn.addEventListener("click", () => {
      this.renderer.showSeams = !this.renderer.showSeams;
      this.ui.seamsBtn.textContent = `Seams: ${this.renderer.showSeams ? "On" : "Off"}`;
      this.ui.seamsBtn.classList.toggle("active", this.renderer.showSeams);
    });
    this.ui.clustersBtn.addEventListener("click", () => {
      this.renderer.showClusters = !this.renderer.showClusters;
      this.ui.clustersBtn.textContent = `Clusters: ${this.renderer.showClusters ? "On" : "Off"}`;
      this.ui.clustersBtn.classList.toggle("active", this.renderer.showClusters);
    });
    this.ui.roadsBtn.addEventListener("click", () => {
      this.renderer.showRoads = !this.renderer.showRoads;
      this.ui.roadsBtn.textContent = `Roads: ${this.renderer.showRoads ? "On" : "Off"}`;
      this.ui.roadsBtn.classList.toggle("active", this.renderer.showRoads);
    });
    this.ui.centerBtn.addEventListener("click", () => {
      this.renderer.camX = 0;
      this.renderer.camY = 0;
    });
    this.ui.resetBtn.addEventListener("click", () => this.openNewWorld(false));
    this.ui.helpBtn.addEventListener("click", () => this.openModal(this.ui.helpModal));
    // Modals: one open at a time; it holds the kingdom clock. Close with ✕/Cancel,
    // a tap on the backdrop, or Esc.
    this.modal = null;
    for (const m of document.querySelectorAll(".modal")) {
      m.addEventListener("click", (e) => {
        if (e.target === m || e.target.closest("[data-close]")) this.closeModal();
      });
    }
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.modal) this.closeModal();
    });
    this.ui.pauseBtn.addEventListener("click", () => this.setPaused(!this.paused));
    this.input.isFrozen = () => this.paused;
    this.assist = null; // { cx, cy, queue, lastX, lastY } while the solver works a province
    this.assistArmed = false;
    this.assistAccum = 0;
    this.pingArmed = false;
    this.input.isTargeting = () => this.assistArmed || this.pingArmed;
    this.input.onTarget = (cell) => (this.pingArmed ? this.ping(cell) : this.startAssist(cell));
    this.ui.pingBtn.addEventListener("click", () => {
      if (this.pingArmed) return this.armPing(false);
      if (this.assistArmed) this.armAssist(false);
      if (!this.world.firstMoveDone) return this.flashToast("Open a cell first", "warn", 1600);
      const fee = this.pingFee();
      if (fee > this.world.balance) {
        return this.flashToast(`🔮 Dowsing costs ${fee} resources now — claim some mines first`, "warn", 2400);
      }
      this.armPing(true);
    });
    this.renderer.assistTarget = () => this.assist;
    this.ui.assistBtn.addEventListener("click", () => {
      if (this.assist || this.assistArmed) this.stopAssist(this.assist ? "🧭 Solver stopped" : null);
      else this.armAssist(true);
    });
    window.addEventListener("resize", () => this.layoutDock());
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.assistArmed) this.armAssist(false);
      if (e.key === "Escape" && this.pingArmed) this.armPing(false);
    });
    this.ui.replayBtn.addEventListener("click", () => this.openNewWorld(true));
    this.ui.victoryReplay.addEventListener("click", () => this.openNewWorld(true));
    this.ui.victoryNew.addEventListener("click", () => this.openNewWorld(false));
    this.ui.fallenNewBtn.addEventListener("click", () => this.openNewWorld(false));
  }
  openModal(el) {
    if (this.modal) this.modal.classList.remove("show");
    this.modal = el;
    el.classList.add("show");
  }

  closeModal() {
    if (this.modal) this.modal.classList.remove("show");
    this.modal = null;
  }

  syncRulesRow() {
    this.ui.rulesRow.style.display = this.ui.modeSelect.value === "kingdom" ? "" : "none";
  }

  /** New world sheet, pre-set to the current world; `replay` fills in its seed. */
  openNewWorld(replay) {
    const w = this.world;
    this.ui.modeSelect.value = w.mode;
    this.ui.rulesSelect.value = w.rules;
    this.ui.goalSelect.value = String(w.goal);
    this.ui.densitySelect.value = String(w.density);
    const ramp = Object.keys(CONFIG.DENSITY_RAMPS).find((k) => CONFIG.DENSITY_RAMPS[k] === w.ramp);
    if (ramp) this.ui.rampSelect.value = ramp;
    this.ui.seedInput.value = replay ? formatSeed(w.seed) : "";
    this.ui.seedError.textContent = "";
    this.syncRulesRow();
    this.openModal(this.ui.newWorldModal);
  }

  startNewWorld() {
    const text = this.ui.seedInput.value.trim();
    let seed = randomSeed();
    if (text) {
      const n = /^[0-9a-z]{1,7}$/i.test(text) ? parseInt(text, 36) : NaN;
      if (!(n >= 0 && n <= 0xffffffff)) {
        this.ui.seedError.textContent = "A seed is up to 7 letters/digits, like the one shown in the stats.";
        return;
      }
      seed = n >>> 0;
    }
    this.closeModal();
    this.resetGame(parseFloat(this.ui.densitySelect.value), seed);
  }

  // Copies a link that reproduces this world (seed, settings and first click).
  copySeed() {
    const seed = this.world.seed.toString(36).toUpperCase();
    this.writeUrl();
    const link = location.href;
    const done = () => this.flashToast(`📋 Link to seed ${seed} copied`, "success", 1800);
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(done, () => this.flashToast(`Seed: ${seed}`, "success", 3000));
    } else {
      this.flashToast(`Seed: ${seed}`, "success", 3000);
    }
  }

  selectedRamp() {
    return CONFIG.DENSITY_RAMPS[this.ui.rampSelect.value] ?? CONFIG.DENSITY_RAMPS.normal;
  }
  // Real pause (kingdom): the clock stops and the board takes no game actions;
  // panning and zooming still work.
  setPaused(paused) {
    this.paused = paused;
    const btn = this.ui.pauseBtn;
    btn.classList.toggle("active", paused);
    btn.title = paused ? "Resume" : "Pause";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-pressed", String(paused));
    document.body.classList.toggle("paused", paused);
    if (paused) this.renderer.selected = null;
  }

  /** Reads world settings from the URL into the New world controls; returns { seed, start }. */
  readUrl() {
    const q = new URLSearchParams(location.search);
    const pick = (sel, val, allowed) => {
      if (val && allowed.includes(val)) sel.value = val;
    };
    pick(this.ui.modeSelect, q.get("mode"), ["classic", "kingdom"]);
    pick(this.ui.rulesSelect, q.get("rules"), ["live", "chunks"]);
    pick(this.ui.goalSelect, q.get("goal"), ["6", "7", "8"]);
    pick(this.ui.rampSelect, q.get("ramp"), Object.keys(CONFIG.DENSITY_RAMPS));
    const dens = { intermediate: "0.15625", expert: "0.20625" }[q.get("density")];
    if (dens) this.ui.densitySelect.value = dens;
    let seed;
    const sq = q.get("seed");
    if (sq && /^[0-9a-z]{1,7}$/i.test(sq) && parseInt(sq, 36) <= 0xffffffff) seed = parseInt(sq, 36) >>> 0;
    let start = null;
    const m = /^(-?\d+)_(-?\d+)$/.exec(q.get("start") || "");
    if (m) start = { gx: parseInt(m[1], 10), gy: parseInt(m[2], 10) };
    return { seed, start };
  }

  /** Mirrors the current world (and, once made, its first click) into the address bar. */
  writeUrl() {
    const w = this.world;
    const q = new URLSearchParams();
    q.set("seed", w.seed.toString(36).toUpperCase());
    q.set("mode", w.mode);
    if (w.mode === "kingdom") q.set("rules", w.rules);
    q.set("density", w.density === 0.20625 ? "expert" : "intermediate");
    q.set("ramp", Object.keys(CONFIG.DENSITY_RAMPS).find((k) => CONFIG.DENSITY_RAMPS[k] === w.ramp) || "normal");
    if (w.goal) q.set("goal", String(w.goal));
    if (w.firstClick) q.set("start", `${w.firstClick.gx}_${w.firstClick.gy}`);
    const next = `?${q.toString()}`;
    if (next !== location.search) history.replaceState(null, "", next);
  }

  /** Applies a pending autostart: centres on the cell and makes it the first click. */
  applyStart() {
    const s = this.urlStart;
    this.urlStart = null;
    if (!s || this.world.firstMoveDone) return;
    this.renderer.camX = s.gx + 0.5;
    this.renderer.camY = s.gy + 0.5;
    this.act(["r", s.gx, s.gy]);
    this.syncHUD();
  }

  resetGame(density = this.world.density, seed = randomSeed()) {
    this.world.reset(
      density,
      seed,
      this.selectedRamp(),
      this.ui.modeSelect.value,
      this.ui.rulesSelect.value,
      parseInt(this.ui.goalSelect.value, 10)
    );
    this.won = false;
    this.lastRelics = 0;
    this.lastHeld = 0;
    this.renderer.selected = null;
    this.fallen = false;
    this.ui.fallen.classList.remove("show");
    document.body.dataset.mode = this.world.mode;
    this.setPaused(false);
    this.realm.reset();
    this.tickNo = 0;
    this.tickAccum = 0;
    this.elapsedMs = 0;
    this.renderer.trail.length = 0;
    this.renderer.popups.length = 0;
    this.lastHits = 0;
    clearTimeout(this.toastTimer);
    this.ui.toast.classList.remove("show");
    this.armyHistory = [];
    this.stopAssist(null);
    if (this.pingArmed) this.armPing(false);
    this.newLog();
    this.syncHUD();
  }
  syncHUD() {
    this.writeUrl();
    this.syncRelics();
    this.ui.clearedStat.textContent = this.world.clearedCount;
    this.ui.chunksStat.textContent = this.world.chunks.size;
    this.ui.zoomStat.textContent = `${Math.round(this.renderer.zoom * 100)}%`;
    this.ui.seedStat.textContent = formatSeed(this.world.seed);
    this.ui.clustersStat.textContent = this.realm.clusters.size;
    let mine = 0;
    let enemy = 0;
    let army = 0;
    for (const v of this.realm.settlements()) {
      if (v.owner === "player") {
        mine++;
        army += v.units;
      } else if (v.owner === "enemy") enemy++;
    }
    this.ui.townsStat.innerHTML = `<span class="own">${mine}</span>·<span class="foe">${enemy}</span>`;
    let foes = 0;
    for (const v of this.realm.settlements()) if (v.owner === "enemy") foes += v.units;
    // Trend over the last 15 s (5 ticks): sampled per tick in runTick.
    const h = this.armyHistory || [];
    const old = h.length ? h[0] : null;
    const trend = (now, then) => {
      if (then === null || then === undefined || now === then) return "";
      const d = now - then;
      return ` <small class="${d > 0 ? "up" : "down"}">${d > 0 ? "▲" : "▼"}${Math.abs(d)}</small>`;
    };
    this.ui.armyStat.innerHTML = `${army}${trend(army, old && old.army)}`;
    this.ui.enemyStat.innerHTML = `${foes}${trend(foes, old && old.foes)}`;
    this.syncLairs();
    this.syncClock();
    this.ui.heartStat.innerHTML = CONFIG.HEARTLAND.map(([cx, cy]) => {
      const st = this.heartlandStatus(cx, cy);
      return `<i class="${st === "tainted" ? "foe" : st === "clean" ? "own" : ""}"></i>`;
    }).join("");
    this.ui.hitsStat.textContent = this.world.hits;
    this.ui.hitsStat.classList.toggle("danger", this.world.hits > 0);
    this.ui.solvedStat.textContent = this.world.solvedChunks;
    this.ui.resourcesStat.textContent = this.world.balance;
    const parts = [];
    for (let d = 1; d <= 8; d++) if (this.world.resources[d]) parts.push(`${d}s ×${this.world.resources[d]}`);
    this.ui.resourcesBox.title =
      `Resources: ${this.world.claimedTotal} harvested${parts.length ? " (" + parts.join(", ") + ")" : ""}` +
      `, ${this.world.spent} spent on the solver`;
    if (this.world.hits > this.lastHits) this.flashToast("💥 Mine hit — keep going!", "danger");
    this.lastHits = this.world.hits;
  }
  flashToast(text, kind, ms = 1400) {
    const { toast, toastText } = this.ui;
    toastText.textContent = text;
    toast.classList.remove("show", "danger", "success", "warn");
    void toast.offsetWidth; // restart the CSS animation on rapid consecutive toasts
    toast.classList.add("show", kind);
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => toast.classList.remove("show"), ms);
  }
  // One kingdom tick: towns act on their own; show what happened.
  // Applies what the reveals since the last update caused: pockets, towns, raids, solved chunks.
  // Logged as "u" when there was anything to do, so reruns process at the same moments.
  processUpdate() {
    const w = this.world;
    if (!w.revealedLog.length && !w.hitLog.length && !w.solvedLog.length) return;
    this.log.events.push(["u"]);
    const log = w.drainRevealed();
    // Classic mode has no settlements/roads/clusters; the logs are just discarded.
    if (w.mode === "kingdom") {
      if (this.realm.update(log)) this.syncHUD();
      this.processHits(); // after the realm update, so a town founded by the same reveal counts
    } else {
      w.drainHits();
      if (log.length && w.goal) this.syncHUD(); // relic toasts / victory in Classic
    }
    // After the road graph, so settlements founded by the clearing reveal get settled too.
    this.processSolved();
  }

  // ---- Action log (game.log): every world change in order, for exact reruns (game.replay) ----
  // Events: ["r", x, y, tag] tap reveal · ["l", x0, y0, x1, y1, tags] swipe segment · ["c", x, y] claim ·
  // (tags, see clickTag: s first click · d deducible · g guess · b blind · m provable mine)
  // ["A", "S1E1"] solver asked to sweep a province · ["a", x, y, fee] solver click ·
  // ["p", x, y, fee] dowsing ping ·
  // ["k", town] attack · ["m", from, to] move ·
  // ["u"] reveal processing (towns, raids) · ["t"] kingdom tick (3 s).
  newLog() {
    const w = this.world;
    this.log = {
      v: 1,
      seed: w.seed.toString(36).toUpperCase(),
      mode: w.mode,
      rules: w.rules,
      density: w.density,
      ramp: this.ui.rampSelect.value,
      goal: w.goal,
      events: []
    };
  }

  // Applies one world-changing action and logs it. Returns the action's result (null if nothing happened).
  act(ev) {
    const w = this.world;
    let out = true;
    switch (ev[0]) {
      case "r":
        // Live taps get a tag: how the click looked from what was visible (reruns keep theirs).
        if (ev.length === 3) ev.push(this.clickTag(ev[1], ev[2]));
        w.revealCell(ev[1], ev[2]);
        break;
      case "l": {
        // A swipe segment: one tag per closed cell it opened, in order ("" if it opened none).
        const tagging = ev.length === 5;
        let tags = "";
        walkLine(ev[1], ev[2], ev[3], ev[4], (x, y) => {
          if (tagging && !w.getCellState(x, y).revealed) tags += this.clickTag(x, y);
          w.revealCell(x, y);
        });
        if (tagging) ev.push(tags);
        break;
      }
      case "a":
        w.spent += ev[3] || 0;
        w.revealCell(ev[1], ev[2]);
        break;
      case "c":
        out = w.claimMine(ev[1], ev[2]);
        if (out) out.gains = this.realm.reinforceFromHarvest(out.harvested);
        break;
      case "k":
        out = this.realm.attack(ev[1]);
        if (out && out.captured) {
          const v = this.realm.get(ev[1]);
          out.purified = this.realm.chunkSecured(v.cx, v.cy) && w.purifyChunk(v.cx, v.cy);
        }
        break;
      case "m":
        out = this.realm.move(ev[1], ev[2]);
        break;
      case "A": // the player asked the solver to sweep this province: a marker, changes nothing
        break;
      case "p": {
        // Dowsing ping from (x, y): a compass cone towards the nearest unopened relic.
        const t = w.nearestUnfoundRelic(ev[1], ev[2]);
        if (!t) return null;
        w.spent += ev[3] || 0;
        const a = Math.atan2(t.gy - ev[2], t.gx - ev[1]);
        const sector = ((Math.round(a / (Math.PI / 8)) % 16) + 16) % 16;
        out = { gx: ev[1], gy: ev[2], sector, born: performance.now() };
        w.pings.push(out);
        break;
      }
      default:
        return null;
    }
    if (!out) return null;
    this.log.events.push(ev);
    return out;
  }

  // "s" first click · "d" deducible · "g" guess next to numbers · "b" blind · "m" a provable mine.
  clickTag(x, y) {
    if (!this.world.firstMoveDone) return "s";
    return classifyCell(this.assistView(), x, y, CONFIG.CHUNK_SIZE);
  }

  /** Downloads game.log as a JSON file (call from the browser console: game.exportLog()). */
  exportLog() {
    const text = JSON.stringify(this.log);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = `infinite-mines-${this.log.seed}-${this.log.events.length}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    return `${this.log.events.length} events, ${text.length} bytes`;
  }

  /**
   * Reruns a log (object or JSON text) from scratch: same world, same actions, same
   * processing moments, so towns, raids and battles come out the same. Kingdom ends paused.
   */
  replay(log) {
    if (typeof log === "string") log = JSON.parse(log);
    this.stopAssist(null);
    this.closeModal();
    this.ui.modeSelect.value = log.mode;
    this.ui.rulesSelect.value = log.rules;
    this.ui.rampSelect.value = log.ramp;
    this.ui.goalSelect.value = String(log.goal);
    this.ui.densitySelect.value = String(log.density);
    this.resetGame(log.density, parseInt(log.seed, 36) >>> 0);
    let diverged = -1;
    log.events.forEach((ev, i) => {
      const before = this.log.events.length;
      if (ev[0] === "u") this.processUpdate();
      else if (ev[0] === "t") this.runTick();
      else this.act(ev);
      if (diverged < 0 && JSON.stringify(this.log.events.slice(before)) !== JSON.stringify([ev])) diverged = i;
    });
    this.processUpdate();
    for (const p of this.world.pings) p.born = -Infinity; // replayed pings are long gone
    this.elapsedMs = this.tickNo * CONFIG.TICK_MS;
    this.tickAccum = 0;
    const first = this.world.firstClick;
    if (first) {
      this.renderer.camX = first.gx + 0.5;
      this.renderer.camY = first.gy + 0.5;
    }
    if (this.world.mode === "kingdom" && !this.fallen) this.setPaused(true);
    this.syncHUD();
    this.syncClock();
    return diverged < 0 ? `replayed ${log.events.length} events, identical` : `diverged at event ${diverged}`;
  }

  runTick() {
    this.log.events.push(["t"]);
    this.tickNo++;
    // Sample both armies for the 15 s trend in the HUD.
    let army = 0;
    let foes = 0;
    for (const v of this.realm.settlements()) {
      if (v.owner === "player") army += v.units;
      else if (v.owner === "enemy") foes += v.units;
    }
    this.armyHistory = (this.armyHistory || []).concat({ army, foes }).slice(-Math.round(15000 / CONFIG.TICK_MS));
    const r = this.renderer;
    let lost = 0;
    let won = 0;
    const lostIn = new Set(); // provinces where towns fell this tick
    for (const ev of this.realm.tick(this.tickNo)) {
      if (ev.kind === "collect") {
        for (const { id, units } of ev.gains) {
          const town = this.realm.get(id);
          r.addPopup(town.gx, town.gy, ev.side === "player" ? `+${units}⚑` : `+${units}☠`, true);
        }
      } else if (ev.kind === "fester") {
        const town = this.realm.get(ev.town);
        r.addPopup(town.gx, town.gy, "+1☠", true);
      } else if (ev.kind === "upkeep") {
        const town = this.realm.get(ev.town);
        r.addPopup(town.gx, town.gy, "−1", true);
      } else if (ev.kind === "raid") {
        this.renderer.addPopup(ev.lair.gx, ev.lair.gy, `${ev.lair.bonus}☠`);
        if (this.showRaid(ev)) {
          lost++;
          const t = this.realm.get(ev.town);
          lostIn.add(provinceName(t.cx, t.cy));
        }
      } else if (ev.kind === "attack") {
        const t = this.realm.get(ev.target);
        r.addPopup(t.gx, t.gy, ev.captured ? `⚔${ev.force}>${ev.defenders}` : `⚔${ev.force}≤${ev.defenders}`);
        if (ev.captured && ev.side === "enemy") {
          lost++;
          lostIn.add(provinceName(t.cx, t.cy));
        }
        if (ev.captured && ev.side === "player") won++;
      }
    }
    if (lost) this.flashToast(`🔥 The enemy took ${lost} of your town${lost === 1 ? "" : "s"} in ${[...lostIn].join(", ")}!`, "danger", 2200);
    else if (won) this.flashToast(`🏰 Your armies took ${won} town${won === 1 ? "" : "s"}`, "success", 1600);
    const sel = r.selected !== null ? this.realm.get(r.selected) : null;
    if (sel && sel.owner !== "player") r.selected = null;
    this.checkFall();
    this.syncHUD();
  }

  /**
   * Heartland chunk status for the HUD and the fall: chunk rules use the chunk's own
   * status; live rules look at its towns ("clean" = has a green town, "tainted" =
   * only amber towns, "open" = no towns yet).
   */
  heartlandStatus(cx, cy) {
    if (this.world.rules !== "live") return this.world.chunkStatus(cx, cy);
    let any = false;
    for (const c of this.realm.settlements()) {
      if (c.cx !== cx || c.cy !== cy) continue;
      if (c.owner === "player") return "clean";
      any = true;
    }
    return any ? "tainted" : "open";
  }

  checkFall() {
    if (this.fallen || this.world.mode !== "kingdom") return;
    const st = CONFIG.HEARTLAND.map(([cx, cy]) => this.heartlandStatus(cx, cy));
    const fallen =
      this.world.rules === "live"
        ? st.includes("tainted") && !st.includes("clean") // the heartland has towns, none of them yours
        : st.every((x) => x === "tainted");
    if (fallen) this.fall();
  }

  // Popups for a raid event; returns true if the raid captured a town.
  showRaid(ev) {
    if (!ev) return false;
    const t = this.realm.get(ev.town);
    if (ev.joined) {
      this.renderer.addPopup(t.gx, t.gy, `+${ev.force}☠`);
      return false;
    }
    this.renderer.addPopup(t.gx, t.gy, ev.captured ? `⚔${ev.force}>${ev.defenders}` : `⚔${ev.force}≤${ev.defenders}`);
    return !!ev.captured;
  }

  // Live rules: each mine hit raids the nearest town.
  processHits() {
    const hits = this.world.drainHits();
    if (hits.length === 0 || this.world.mode !== "kingdom" || this.world.rules !== "live") return;
    let lost = 0;
    const lostIn = new Set();
    for (const h of hits) {
      this.renderer.addPopup(h.gx, h.gy, `${h.bonus}☠`);
      const ev = this.realm.raid(h.gx, h.gy, h.bonus);
      if (this.showRaid(ev)) {
        lost++;
        const t = this.realm.get(ev.town);
        lostIn.add(provinceName(t.cx, t.cy));
      }
    }
    if (lost) this.flashToast(`🔥 A raid took ${lost === 1 ? "a town" : lost + " towns"} in ${[...lostIn].join(", ")}!`, "danger", 2200);
    const sel = this.renderer.selected !== null ? this.realm.get(this.renderer.selected) : null;
    if (sel && sel.owner !== "player") this.renderer.selected = null;
    this.checkFall();
    this.syncHUD();
  }

  // Click on open ground: attack an enemy settlement with every road-connected
  // garrison, or select one of yours and click a road neighbour to move units.
  // ---- Solver assist: deduction-only sweeping of one province ----
  /**
   * Dock outline: one SVG path around the strip and, when shown, the raised middle that
   * holds the dowsing/solver pair — the same margin around every button, round caps and
   * smooth concave joins. Redrawn only when the layout changes.
   */
  layoutDock() {
    const dock = document.querySelector(".dock");
    const path = dock && dock.querySelector(".dock-shape path");
    if (!path) return;
    const d = dock.getBoundingClientRect();
    if (!d.width) return;
    const m = 6; // margin around buttons (matches the dock padding)
    const f = 12; // radius of the concave joins
    // Path coordinates: the dock's border box, with 0.5 offsets for a crisp 1px stroke.
    const x0 = 0.5;
    const y0 = 0.5;
    const x1 = d.width - 0.5;
    const y1 = d.height - 0.5;
    const R = (y1 - y0) / 2;
    const tools = [...dock.querySelectorAll(".dock-tools .dock-btn")]
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.width > 0);
    let p = `M ${x0 + R} ${y0} `;
    if (tools.length) {
      const hl = Math.min(...tools.map((r) => r.left)) - d.left - m;
      const hr = Math.max(...tools.map((r) => r.right)) - d.left + m;
      const ht = Math.min(...tools.map((r) => r.top)) - d.top - m;
      const rt = Math.min((hr - hl) / 2, tools[0].height / 2 + m);
      p +=
        `L ${hl - f} ${y0} A ${f} ${f} 0 0 0 ${hl} ${y0 - f} ` +
        `L ${hl} ${ht + rt} A ${rt} ${rt} 0 0 1 ${hl + rt} ${ht} ` +
        `L ${hr - rt} ${ht} A ${rt} ${rt} 0 0 1 ${hr} ${ht + rt} ` +
        `L ${hr} ${y0 - f} A ${f} ${f} 0 0 0 ${hr + f} ${y0} `;
    }
    p += `L ${x1 - R} ${y0} A ${R} ${R} 0 0 1 ${x1 - R} ${y1} L ${x0 + R} ${y1} A ${R} ${R} 0 0 1 ${x0 + R} ${y0} Z`;
    if (path.getAttribute("d") !== p) path.setAttribute("d", p);
  }

  // ---- Dowsing: point towards the nearest unopened relic from a chosen spot ----
  pingFee() {
    return this.world.mode === "kingdom" ? (this.world.pings.length + 1) * CONFIG.PING_FEE_STEP : 0;
  }

  armPing(on) {
    if (on && this.pingArmed) return;
    this.pingArmed = on;
    const fee = this.pingFee();
    this.ui.pingBadge.textContent = `🔮 Tap a spot to dowse for the nearest relic${fee ? ` (−${fee})` : ""}`;
    document.body.classList.toggle("ping-arming", on);
    this.ui.pingBtn.classList.toggle("active", on);
    this.ui.pingBtn.setAttribute("aria-pressed", String(on));
  }

  ping(cell) {
    this.armPing(false);
    const fee = this.pingFee();
    if (fee > this.world.balance) return this.flashToast(`🔮 Not enough resources (${fee})`, "warn", 2000);
    const p = this.act(["p", cell.gx, cell.gy, fee]);
    if (!p) return this.flashToast(`🔮 No unopened relic within ${CONFIG.PING_RADIUS} cells`, "warn", 2400);
    const names = ["E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW", "N", "NNE", "NE", "ENE"];
    this.flashToast(`🔮 The nearest relic lies ${names[p.sector]} of ${cellAddress(cell.gx, cell.gy)}${fee ? ` (−${fee})` : ""}`, "success", 3000);
    this.syncHUD();
  }

  armAssist(on) {
    this.assistArmed = on;
    document.body.classList.toggle("assist-arming", on);
    this.syncAssistBtn();
  }

  syncAssistBtn() {
    const on = this.assistArmed || !!this.assist;
    this.ui.assistBtn.classList.toggle("active", on);
    this.ui.assistBtn.setAttribute("aria-pressed", String(on));
  }

  startAssist(cell) {
    this.armAssist(false);
    if (!this.world.firstMoveDone) {
      this.flashToast("Open a cell first — the solver needs numbers to read", "warn", 2000);
      return;
    }
    if (this.world.mode === "kingdom" && this.world.balance < CONFIG.ASSIST_FEE) {
      this.flashToast(`🧭 The solver costs ${CONFIG.ASSIST_FEE} resources per click — claim some mines first`, "warn", 2400);
      return;
    }
    const size = CONFIG.CHUNK_SIZE;
    const cx = Math.floor(cell.gx / size);
    const cy = Math.floor(cell.gy / size);
    this.assist = { cx, cy, queue: [], lastX: cell.gx, lastY: cell.gy };
    this.act(["A", provinceName(cx, cy)]);
    this.assistAccum = CONFIG.ASSIST_STEP_MS; // first step right away
    this.syncAssistBtn();
    this.flashToast(`🧭 Solver sweeping ${provinceName(cx, cy)}`, "success", 1600);
  }

  stopAssist(message, kind = "warn") {
    const was = this.assist;
    this.assist = null;
    if (this.assistArmed) this.armAssist(false);
    this.syncAssistBtn();
    if (was && message) this.flashToast(message, kind, 2400);
  }

  // What the player can see, and nothing more: hidden mines stay hidden from the solver.
  assistView() {
    const w = this.world;
    return {
      isOpen: (x, y) => {
        const s = w.getCellState(x, y);
        return s.revealed && !s.mine;
      },
      number: (x, y) => w.countAdjacentMines(x, y),
      isKnownMine: (x, y) => {
        const s = w.getCellState(x, y);
        return (s.revealed && s.exploded) || (!s.revealed && s.claimed);
      }
    };
  }

  // One paced step: open the proven-safe cell nearest to the last one (zeros flood as usual).
  assistStep() {
    const a = this.assist;
    const closed = ([x, y]) => !this.world.getCellState(x, y).revealed;
    a.queue = a.queue.filter(closed);
    if (a.queue.length === 0) a.queue = solveProvince(this.assistView(), a.cx, a.cy, CONFIG.CHUNK_SIZE).safe;
    const name = provinceName(a.cx, a.cy);
    if (a.queue.length === 0) {
      const chunk = this.world.chunks.get(`${a.cx},${a.cy}`);
      if (chunk && chunk.safeLeft === 0) this.stopAssist(`🧭 ${name} swept clean`, "success");
      else this.stopAssist(`🧭 ${name}: no safe move left — your call`);
      return;
    }
    let best = 0;
    let bestD = Infinity;
    a.queue.forEach(([x, y], i) => {
      const d = (x - a.lastX) ** 2 + (y - a.lastY) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const [x, y] = a.queue[best];
    const fee = this.world.mode === "kingdom" ? CONFIG.ASSIST_FEE : 0;
    if (this.world.balance < fee) {
      this.stopAssist(`🧭 ${name}: out of resources (${fee} per click)`);
      return;
    }
    if (fee) this.renderer.addPopup(x, y, `−${fee}`, true);
    a.queue.splice(best, 1);
    a.lastX = x;
    a.lastY = y;
    this.act(["a", x, y, fee]);
    this.syncHUD();
  }

  handleTap(wx, wy) {
    if (this.world.mode !== "kingdom" || this.fallen) return;
    const v = this.settlementNear(wx, wy);
    const r = this.renderer;
    if (!v) {
      r.selected = null;
      return;
    }
    if (v.owner === "neutral") {
      r.selected = null;
      this.flashToast("Clear this chunk first — its settlements are undecided until then", "warn", 2000);
      return;
    }

    if (v.owner === "enemy") {
      r.selected = null;
      const result = this.act(["k", v.id]);
      if (!result) {
        this.flashToast("No garrison of yours is on a road to it (each needs 2+ units; 1 stays home)", "warn", 2200);
        return;
      }
      for (const id of result.from) {
        const h = this.realm.get(id);
        r.addPopup(h.gx, h.gy, "⚔");
      }
      if (result.captured) {
        r.addPopup(v.gx, v.gy, `${result.force}>${result.defenders}`);
        if (result.purified) {
          this.flashToast(`🏰 ${provinceName(v.cx, v.cy)} reconquered — it is clean again`, "success", 2400);
        }
      } else {
        r.addPopup(v.gx, v.gy, `${result.force}≤${result.defenders}`);
        this.flashToast(`Attack repelled: ${result.force} vs ${result.defenders}`, "danger");
      }
      this.syncHUD();
      return;
    }

    // Own settlement: select / deselect / move along a road.
    if (r.selected === null || r.selected === v.id) {
      r.selected = r.selected === v.id ? null : v.id;
      return;
    }
    const moved = this.act(["m", r.selected, v.id]);
    if (moved) {
      r.addPopup(v.gx, v.gy, `+${moved.sent}`);
      r.selected = v.id;
      this.syncHUD();
    } else if (this.realm.neighbors(r.selected).includes(v.id)) {
      this.flashToast("Need at least 2 units to move (1 always stays home)", "warn");
    } else {
      r.selected = v.id; // not on a road: just switch selection
    }
  }

  settlementNear(wx, wy) {
    let best = null;
    let bestD = 0.8; // within ~0.8 tiles of the badge centre
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const id = this.realm.settlementAt(Math.floor(wx) + dx, Math.floor(wy) + dy);
        if (id === undefined) continue;
        const v = this.realm.get(id);
        const d = Math.hypot(v.gx + 0.5 - wx, v.gy + 0.5 - wy);
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
    }
    return best;
  }

  // Newly cleared chunks: decide their settlements (green/amber), toast, check the fall.
  processSolved() {
    const solved = this.world.drainSolved();
    if (solved.length === 0) return;
    const kingdom = this.world.mode === "kingdom";
    let green = 0;
    let amber = 0;
    let enemyBonus = 0;
    const live = kingdom && this.world.rules === "live";
    for (const c of solved) {
      if (!kingdom || live) continue;
      this.realm.settleChunk(c.cx, c.cy);
      for (const { id, units } of this.realm.applyCraters(c.cx, c.cy)) {
        const town = this.realm.get(id);
        this.renderer.addPopup(town.gx, town.gy, `+${units}☠`);
        enemyBonus += units;
      }
      // Count every settlement there (some may have been founded already decided this tick).
      for (const v of this.realm.settlements()) {
        if (v.cx !== c.cx || v.cy !== c.cy) continue;
        if (v.owner === "player") green++;
        else if (v.owner === "enemy") amber++;
      }
    }

    const clean = solved.filter((c) => c.clean);
    const mines = solved.reduce((n, c) => n + c.mines, 0);
    const cleanMines = clean.reduce((n, c) => n + c.mines, 0);
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const names = solved.map((c) => provinceName(c.cx, c.cy));
    const what = solved.length === 1 ? `${names[0]} cleared` : `${names.slice(0, 3).join(", ")}${solved.length > 3 ? "…" : ""} cleared`;
    if (live) {
      const lairs = solved.reduce((n, c) => n + this.world.chunks.get(`${c.cx},${c.cy}`).craters.length, 0);
      const tail = lairs ? ` · ${plural(lairs, "lair")} silenced` : "";
      this.flashToast(`🛡️ ${what} — ${plural(mines, "mine")} disabled${tail}`, "success", 2400);
    } else if (!kingdom) {
      const tail = clean.length === solved.length ? "clean" : clean.length === 0 ? "after a hit" : `${clean.length} clean`;
      this.flashToast(`🛡️ ${what} ${tail} — ${plural(mines, "mine")} disabled`, clean.length ? "success" : "warn", 2400);
    } else if (clean.length === solved.length) {
      const towns = green ? `, ${plural(green, "settlement")} joined you` : "";
      this.flashToast(`🛡️ ${what} clean — ${plural(mines, "mine")} to claim${towns}`, "success", 2600);
    } else {
      const bonus = enemyBonus ? ` (+${enemyBonus} from craters)` : "";
      const towns = amber ? `${plural(amber, "settlement")} to conquer${bonus}` : "no settlement to conquer";
      const extra = cleanMines ? ` · ${plural(cleanMines, "mine")} to claim elsewhere` : "";
      this.flashToast(`⚔️ ${what} after a hit — ${towns}${extra}`, "warn", 2800);
    }

    this.checkFall();
    this.syncHUD();
  }

  fall() {
    this.fallen = true;
    this.renderer.selected = null;
    const w = this.world;
    this.ui.fallenStats.innerHTML =
      `Seed <b>${formatSeed(w.seed)}</b> · cleared ${w.clearedCount} · solved ${w.solvedChunks} · ` +
      `resources ${w.claimedTotal} · enemy harvest ${w.enemyHarvest} · ` +
      `lasted ${this.ui.clockStat.textContent}`;
    this.ui.fallen.classList.add("show");
  }

  // Relics: HUD counter, a toast for each newly opened one, and the victory check.
  syncRelics() {
    const w = this.world;
    this.ui.relicsBox.style.display = w.goal ? "" : "none";
    this.ui.pingBtn.style.display = w.goal ? "" : "none";
    this.layoutDock();
    this.ui.pingBtn.title = `Dowse: point towards the nearest unopened relic${this.pingFee() ? ` (costs ${this.pingFee()})` : ""}`;
    if (!w.goal) return;
    const held = w.relicsHeld();
    // Announce new relics only after the realm has absorbed the reveal (towns/zones up to date).
    if (w.relics.length > this.lastRelics && w.revealedLog.length === 0) {
      const fresh = w.relics.slice(this.lastRelics);
      const pending = fresh.find((r) => !w.relicHeld(r));
      const where = pending ? provinceName(Math.floor(pending.gx / CONFIG.CHUNK_SIZE), Math.floor(pending.gy / CONFIG.CHUNK_SIZE)) : "";
      this.flashToast(
        !pending
          ? `✦ Relic secured — ${held} / ${w.goal}`
          : !w.relicCleared(pending)
            ? `✦ Relic found — clear ${where} to secure it (${held} / ${w.goal})`
            : `✦ Relic found — hold its land with a town (${held} / ${w.goal})`,
        "success",
        2600
      );
      this.lastRelics = w.relics.length;
      this.lastHeld = held;
    } else if (held > this.lastHeld && w.revealedLog.length === 0) {
      // A province with a relic was cleared (or its land taken): the relic now counts.
      this.flashToast(`✦ Relic secured — ${held} / ${w.goal}`, "success", 2400);
      this.lastHeld = held;
    } else if (held < this.lastHeld) {
      this.lastHeld = held;
    }
    this.ui.relicsStat.innerHTML = `${held} / ${w.goal}${this.won ? ' <span class="star">★</span>' : ""}`;
    this.ui.relicsBox.title = `Relics held / needed (${w.relics.length} found). A relic counts once its province is cleared` +
      (w.mode === "kingdom" ? " and it lies inside one of your towns' zones." : ".");
    if (!this.won && held >= w.goal && !this.fallen && w.revealedLog.length === 0) this.victory();
  }

  victory() {
    this.won = true;
    const w = this.world;
    const names = { 6: "6 sixes", 7: "7 sevens", 8: "8 eights" };
    this.ui.victoryTitle.textContent = `Victory — ${names[w.goal]}`;
    this.ui.victoryStats.innerHTML =
      `Seed <b>${formatSeed(w.seed)}</b> · time ${this.ui.clockStat.textContent} · cleared ${w.clearedCount} · ` +
      `hits ${w.hits}` + (w.mode === "kingdom" ? ` · towns ${this.realm.settlements().filter((c) => c.owner === "player").length}` : "");
    this.renderer.selected = null;
    this.openModal(this.ui.victoryModal);
  }

  // Active lairs, the size of the coming wave and how soon it hits.
  syncLairs() {
    const lairs = this.world.activeLairs();
    this.ui.lairsBox.style.display = this.world.mode === "kingdom" && this.world.rules === "live" ? "" : "none";
    if (lairs.length === 0) {
      this.ui.lairsStat.textContent = "0";
      return;
    }
    const next = lairs.reduce((n, l) => n + l.bonus + ((l.waves || 0) + 1) * CONFIG.LAIR_GROWTH, 0);
    const period = CONFIG.LAIR_WAVE_EVERY_SEC;
    const tickSec = CONFIG.TICK_MS / 1000;
    const t = this.tickNo * tickSec + this.tickAccum / 1000;
    const due = (Math.floor((this.tickNo * tickSec) / period) + 1) * period;
    const text = `${lairs.length} · ☠${next} in ${Math.max(0, Math.ceil(due - t))}s`;
    if (this.ui.lairsStat.textContent !== text) this.ui.lairsStat.textContent = text;
  }

  // Address of the cell under the cursor (or last tapped).
  syncCell() {
    const c = this.renderer.hoverCell;
    const text = c ? cellAddress(c.gx, c.gy) : "—";
    if (text !== this.ui.cellStat.textContent) this.ui.cellStat.textContent = text;
  }

  syncClock() {
    const secs = Math.floor(this.elapsedMs / 1000);
    const text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    if (text !== this.ui.clockStat.textContent) this.ui.clockStat.textContent = text;
  }

  // Density under the camera centre; cheap, so refreshed per frame (covers panning).
  syncDensity() {
    const p = this.world.densityAt(Math.floor(this.renderer.camX), Math.floor(this.renderer.camY));
    const text = `${(p * 100).toFixed(1)}%`;
    if (text !== this.lastDensityText) {
      this.lastDensityText = text;
      this.ui.densityStat.textContent = text;
    }
  }
  loop(now) {
    // Kingdom clock: starts at the first click, stops on pause or fall.
    const dt = this.lastFrame ? Math.min(250, now - this.lastFrame) : 0;
    this.lastFrame = now;
    if (this.world.mode === "kingdom" && this.world.firstMoveDone && !this.fallen && !this.paused && !this.modal) {
      this.tickAccum += dt;
      this.elapsedMs += dt;
      this.syncClock();
      this.syncLairs();
      while (this.tickAccum >= CONFIG.TICK_MS) {
        this.tickAccum -= CONFIG.TICK_MS;
        this.runTick();
      }
    }
    // Pocket partitioning is throttled: swipes reveal cells many times per second.
    if (now - this.lastPocketUpdate >= CONFIG.POCKET_UPDATE_MS) {
      this.lastPocketUpdate = now;
      this.processUpdate();
    }
    if (this.assist && !this.paused && !this.modal && !this.fallen) {
      this.assistAccum += dt;
      if (this.assistAccum >= CONFIG.ASSIST_STEP_MS) {
        this.assistAccum = 0;
        this.assistStep();
      }
    }
    this.syncDensity();
    this.syncCell();
    this.renderer.render(now);
    requestAnimationFrame((t) => this.loop(t));
  }
}
const app = new GameApp();
// Dev-only handle for poking at the game from the console (stripped from builds).
window.game = app; // console: game.log, game.exportLog(), game.replay(log)
