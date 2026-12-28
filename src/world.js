// ChunkWorld: the infinite minefield in 16x16 chunks (reveals, hits, claims, relics, logs).
import { CONFIG, cellRandom, randomSeed } from "./config.js";
import { walkLine } from "./grid.js";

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
    this.calm = 0;
    this.charges = new Map();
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
    this.calm = 0; // hits the sand has let go of (charges spent): see wrath()
    this.charges = new Map(); // packed cell -> calm it holds: the 6s, 7s, 8s of restored provinces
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
      for (const c of chunk.craters) if (!c.pacified) out.push(c);
    }
    return out;
  }

  isActiveLair(gx, gy) {
    if (this.rules !== "live" || this.mode !== "kingdom") return false;
    const { cx, cy } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    return !!chunk && !chunk.disabled && chunk.craters.some((c) => c.gx === gx && c.gy === gy && !c.pacified);
  }

  /** Pays off the active lair at (gx, gy): it raids no more. Returns the crater or null. */
  /**
   * What an offering costs, anywhere in the kingdom: as much as a wave strikes with, n memories
   * after the kingdom's n-th hit (× LAIR_BRIBE). Every hit raises it, paid for or not: early
   * blunders are cheap, a careless late game is not. (gx, gy) is kept for the callers.
   */
  // eslint-disable-next-line no-unused-vars
  offeringCost(gx, gy) {
    return CONFIG.LAIR_BRIBE * Math.max(1, this.wrath());
  }

  pacifyLair(gx, gy) {
    if (!this.isActiveLair(gx, gy)) return null;
    const { cx, cy } = this.toChunkCoords(gx, gy);
    const crater = this.chunks.get(this.chunkKey(cx, cy)).craters.find((c) => c.gx === gx && c.gy === gy);
    crater.pacified = true;
    return crater;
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
    // A relic walled into a pocket too small for a town (always an 8, often a 7) belongs to no
    // zone: it counts while no enemy town stands in its province. Dense provinces can have no
    // town site at all, so requiring your own towns there could make such a relic unwinnable.
    const size = CONFIG.CHUNK_SIZE;
    return (
      this.landOwner !== null &&
      this.landOwner(r.gx, r.gy) === null &&
      this.provinceHolder !== null &&
      this.provinceHolder(Math.floor(r.gx / size), Math.floor(r.gy / size)) !== "enemy"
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
    // A restored province charges its high numbers with calm: 8 for every 7, 64 for every 8
    // (8^(n-6), about as much as each is rarer). Tapped, a charge calms the sand's wrath once
    // (spendCharge): the player picks the moment. Its 6s (1 each) calm it at once instead, too
    // small to be worth a tap, unless 6s are this world's relics (goal 6): then they charge too.
    const size = CONFIG.CHUNK_SIZE;
    let charges = 0;
    let total = 0;
    let sixes = 0;
    for (let i = 0; i < chunk.mines.length; i++) {
      if (chunk.mines[i]) continue;
      const gx = chunk.cx * size + (i % size);
      const gy = chunk.cy * size + Math.floor(i / size);
      const n = this.countAdjacentMines(gx, gy);
      if (n < 6) continue;
      if (n === 6 && this.goal !== 6) {
        sixes++;
        continue;
      }
      this.charges.set(gx * 1048576 + gy, 8 ** (n - 6));
      charges++;
      total += 8 ** (n - 6);
    }
    const calm = Math.min(sixes, this.wrath());
    this.calm += calm;
    this.solvedLog.push({ cx: chunk.cx, cy: chunk.cy, mines: live, clean: !chunk.tainted, charges, total, calm });
  }

  /** Spend the calm a charged cell holds (all of it: what the wrath does not need is lost). */
  spendCharge(gx, gy) {
    const k = gx * 1048576 + gy;
    const value = this.charges.get(k);
    if (!value || this.wrath() === 0) return null;
    const calmed = Math.min(value, this.wrath());
    this.charges.delete(k);
    this.calm += calmed;
    return { value, calmed };
  }

  /** The sand's wrath: hits not yet calmed. Every breach strikes with it; an offering costs it. */
  wrath() {
    return Math.max(0, this.hits - this.calm);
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
      this.hits++;
      // Live rules: the n-th hit of the kingdom strikes with n (and so does every wave after it,
      // see Realm.tick, and an offering costs n: offeringCost). Chunk rules: 1 enemy unit per
      // surrounding number >= REINFORCE_MIN_DIGIT, paid out when the chunk is cleared.
      let bonus = 0;
      if (this.rules === "live") bonus = this.wrath();
      else {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if ((dx || dy) && !this.getCellState(gx + dx, gy + dy).mine &&
                this.countAdjacentMines(gx + dx, gy + dy) >= CONFIG.REINFORCE_MIN_DIGIT) bonus++;
          }
        }
      }
      // bonus: size of the first raid; waves: lair waves sent so far (live rules).
      startChunk.craters.push({ gx, gy, bonus, waves: 0, applied: this.rules === "live" });
      this.hitLog.push({ gx, gy, bonus });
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

export { ChunkWorld };
