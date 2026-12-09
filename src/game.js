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
  // Pockets: connected open areas, split into ~CLUSTER_TARGET-cell clusters.
  CLUSTER_TARGET: 40,
  LLOYD_ITERS: 6,
  POCKET_UPDATE_MS: 80,
  POCKET_COLORS: ["#58a6ff", "#3fb950", "#bc8cff", "#ffa657", "#39c5cf", "#f778ba"],
  POCKET_TINT_ALPHA: 0.2, // pocket colour blended over the open-tile base
  CENTER_MIN_SIZE: 6, // clusters smaller than this get no centre marker
  // Road graph: one vertex per opening (flood from a blank cell) of at least
  // VERTEX_MIN_OPENING cells, placed on the blank cell nearest its centre of mass.
  VERTEX_MIN_OPENING: 5,
  ROAD_COLOR: "#e3b341",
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

function formatSeed(seed) {
  return seed.toString(36).toUpperCase().padStart(7, "0");
}

/**
 * Procedural chunk storage, seam stitching, and BFS flood-fill logic.
 */
class ChunkWorld {
  constructor(density = 0.15625, seed = randomSeed(), ramp = CONFIG.DENSITY_RAMPS.normal, mode = "kingdom") {
    // A world is fully defined by (mode, seed, density, ramp) + the move sequence.
    this.mode = mode; // "classic" = endless minesweeper, "kingdom" = settlements, roads, resources
    this.density = density; // starting density at the origin
    this.seed = seed;
    this.ramp = ramp; // distance scale of the density rise (cells)
    this.chunks = new Map();
    this.firstMoveDone = false;
    this.clearedCount = 0;
    this.hits = 0; // mines stepped on; non-fatal, play continues
    this.solvedChunks = 0; // chunks with every safe cell open; their mines are disabled
    this.disabledMines = 0;
    this.solvedLog = []; // { cx, cy, mines, clean } per newly solved chunk, drained by the app
    this.claimedMines = 0;
    this.claimedTotal = 0; // total resources harvested (sum of harvested numbers)
    this.resources = new Array(9).fill(0); // resources[d] = harvested number cells showing d
    this.revealedLog = []; // newly opened safe cells [x, y, ...], drained each update
    this.openingLog = []; // floods that started from a blank cell: [x, y, adj, ...] per opening
  }

  reset(density = this.density, seed = randomSeed(), ramp = this.ramp, mode = this.mode) {
    this.mode = mode;
    this.density = density;
    this.seed = seed;
    this.ramp = ramp;
    this.chunks.clear();
    this.firstMoveDone = false;
    this.clearedCount = 0;
    this.hits = 0;
    this.solvedChunks = 0;
    this.disabledMines = 0;
    this.solvedLog = [];
    this.claimedMines = 0;
    this.claimedTotal = 0;
    this.resources = new Array(9).fill(0);
    this.revealedLog = [];
    this.openingLog = [];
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

  drainOpenings() {
    const log = this.openingLog;
    this.openingLog = [];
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
      mineCount,
      safeLeft: total - mineCount,
      hits: 0,
      disabled: false,
      clean: false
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

  getCellState(gx, gy) {
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk) {
      return { exists: false, mine: false, revealed: false, exploded: false, disabled: false, clean: false, claimed: false };
    }
    const mine = chunk.mines[idx] === 1;
    const exploded = chunk.exploded[idx] === 1;
    const disabled = chunk.disabled && mine && !exploded; // defused: can no longer be hit
    return {
      exists: true,
      mine,
      revealed: chunk.revealed[idx] === 1,
      exploded,
      disabled,
      clean: disabled && chunk.clean, // green; otherwise amber (tainted)
      claimed: chunk.claimed[idx] === 1,
      claimable: disabled && chunk.clean && this.mode === "kingdom" && chunk.claimed[idx] === 0
    };
  }

  countAdjacentMines(gx, gy) {
    this.ensureNeighborhood(gx, gy);
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        if (this.getCellState(gx + dx, gy + dy).mine) count++;
      }
    }
    return count;
  }

  solveChunk(chunk) {
    chunk.disabled = true;
    chunk.clean = chunk.hits === 0;
    let live = 0;
    for (let i = 0; i < chunk.mines.length; i++) if (chunk.mines[i] && !chunk.exploded[i]) live++;
    this.solvedChunks++;
    this.disabledMines += live;
    this.solvedLog.push({ cx: chunk.cx, cy: chunk.cy, mines: live, clean: chunk.clean });
  }

  /**
   * Claim a defused mine in a clean chunk (kingdom mode). Greedy harvest: the
   * mine takes every not-yet-harvested number cell around it, as long as that
   * cell lies in a clean cleared chunk. Each number cell is harvested once, so
   * neighbouring mines claimed later get only what is left.
   * Returns { value, harvested: [x, y, ...] }, or null if not claimable.
   */
  claimMine(gx, gy) {
    if (this.mode !== "kingdom") return null;
    const { cx, cy, idx } = this.toChunkCoords(gx, gy);
    const chunk = this.chunks.get(this.chunkKey(cx, cy));
    if (!chunk || !chunk.clean || !chunk.mines[idx] || chunk.claimed[idx]) return null;
    chunk.claimed[idx] = 1;
    this.claimedMines++;

    let value = 0;
    const harvested = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = gx + dx;
        const ny = gy + dy;
        const loc = this.toChunkCoords(nx, ny);
        const nc = this.chunks.get(this.chunkKey(loc.cx, loc.cy));
        if (!nc || !nc.clean || nc.mines[loc.idx] || nc.claimed[loc.idx]) continue;
        const n = this.countAdjacentMines(nx, ny);
        if (n === 0) continue;
        nc.claimed[loc.idx] = 1;
        this.resources[n]++;
        value += n;
        harvested.push(nx, ny);
      }
    }
    this.claimedTotal += value;
    return { value, harvested };
  }

  revealCell(gx, gy) {
    if (!this.firstMoveDone) {
      this.firstMoveDone = true;
      this.ensureNeighborhood(gx, gy, { gx, gy });
    } else {
      this.ensureNeighborhood(gx, gy);
    }

    const start = this.toChunkCoords(gx, gy);
    const startChunk = this.ensureChunk(start.cx, start.cy);
    if (startChunk.revealed[start.idx]) return;

    if (startChunk.mines[start.idx]) {
      if (startChunk.disabled) return; // defused mine: harmless
      startChunk.revealed[start.idx] = 1;
      startChunk.exploded[start.idx] = 1;
      startChunk.hits++;
      this.hits++;
      return;
    }

    const queue = [[gx, gy]];
    let head = 0;
    const batch = []; // [x, y, adj, ...] of every cell this reveal opens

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
      batch.push(cxCoord, cyCoord, adj);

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

    if (batch.length > 0 && batch[2] === 0) this.openingLog.push(batch);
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
 * Pockets = 8-connected components of open cells. Each component is split into
 * compact clusters by a geodesic centroidal Voronoi partition (Lloyd iterations
 * where distance is the octile walking distance *inside* the pocket), then
 * clusters are graph-coloured so that nearby clusters never share a colour.
 *
 * Updates are incremental: only components touched by new reveals are
 * re-partitioned, warm-started from their previous cluster centres, so the
 * layout and colours stay stable while the player keeps opening cells.
 */
class PocketMap {
  constructor(world) {
    this.world = world;
    this.reset();
  }

  reset() {
    this.cellIds = new Map(); // chunkKey -> Int32Array of cluster ids (0 = none)
    this.clusters = new Map(); // id -> { id, size, cx, cy, ax, ay, color, xs, ys }
    this.nextId = 1;
  }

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

  /** Process newly revealed cells ([x, y, ...]). Returns true if anything changed. */
  update(log) {
    if (log.length === 0) return false;

    const seen = new Set();
    const touched = [];
    for (let i = 0; i < log.length; i += 2) {
      const gx = log[i];
      const gy = log[i + 1];
      if (seen.has(packCell(gx, gy))) continue;
      const comp = collectComponent(this.world, gx, gy, seen);
      for (const id of this.partition(comp)) touched.push(id);
    }
    this.recolor(touched);
    return true;
  }

  partition(comp) {
    const n = comp.xs.length;
    const T = CONFIG.CLUSTER_TARGET;

    // Warm start: previous clusters living in this component keep their id,
    // colour and centre cell.
    const seeds = [];
    const oldIds = new Set();
    for (let i = 0; i < n; i++) {
      const id = this.idAt(comp.xs[i], comp.ys[i]);
      if (id) oldIds.add(id);
    }
    for (const id of oldIds) {
      const c = this.clusters.get(id);
      this.clusters.delete(id);
      if (!c) continue;
      const li = comp.index.get(packCell(c.ax, c.ay));
      if (li !== undefined) seeds.push({ id, li, color: c.color, prevSize: c.size });
    }

    // Hysteresis on cluster count keeps the layout from flickering.
    const kMin = Math.max(1, Math.ceil(n / (T * 1.5)));
    const kMax = Math.max(1, Math.floor(n / (T * 0.6)));
    if (seeds.length > kMax) {
      seeds.sort((a, b) => b.prevSize - a.prevSize || a.id - b.id);
      seeds.length = kMax;
    }
    if (seeds.length === 0) {
      seeds.push({ id: 0, li: this.nearestToCentroid(comp, null, -1), color: -1, prevSize: 0 });
    }
    // Too few clusters: fill up to the target count by farthest-point insertion.
    if (seeds.length < kMin) {
      const kTarget = Math.max(kMin, Math.round(n / T));
      const field = geodesic(comp, seeds.map((s) => s.li));
      const { dist } = field;
      while (seeds.length < kTarget) {
        let best = 0;
        for (let i = 1; i < n; i++) if (dist[i] > dist[best]) best = i;
        if (dist[best] === 0) break;
        seeds.push({ id: 0, li: best, color: -1, prevSize: 0 });
        relaxFrom(comp, field, best, seeds.length - 1);
      }
    }

    // Geodesic Lloyd: assign -> move each seed to its region cell nearest the centroid.
    let owner = null;
    for (let iter = 0; iter <= CONFIG.LLOYD_ITERS; iter++) {
      owner = geodesic(comp, seeds.map((s) => s.li)).owner;
      if (iter === CONFIG.LLOYD_ITERS) break;
      let moved = false;
      seeds.forEach((s, slot) => {
        const li = this.nearestToCentroid(comp, owner, slot);
        if (li !== s.li) {
          s.li = li;
          moved = true;
        }
      });
      if (!moved) break;
    }

    // Commit clusters.
    const touched = [];
    const groups = seeds.map(() => ({ xs: [], ys: [], sx: 0, sy: 0 }));
    for (let i = 0; i < n; i++) {
      const g = groups[owner[i]];
      g.xs.push(comp.xs[i]);
      g.ys.push(comp.ys[i]);
      g.sx += comp.xs[i] + 0.5;
      g.sy += comp.ys[i] + 0.5;
    }
    seeds.forEach((s, slot) => {
      const g = groups[slot];
      if (g.xs.length === 0) return;
      const id = s.id || this.nextId++;
      for (let i = 0; i < g.xs.length; i++) this.setId(g.xs[i], g.ys[i], id);
      this.clusters.set(id, {
        id,
        size: g.xs.length,
        cx: g.sx / g.xs.length, // centre of mass (world units)
        cy: g.sy / g.xs.length,
        ax: comp.xs[s.li], // anchor: member cell nearest the centre of mass
        ay: comp.ys[s.li],
        color: s.color,
        xs: g.xs,
        ys: g.ys
      });
      touched.push(id);
    });
    return touched;
  }

  // Cell (of the given owner slot, or of the whole component) nearest its centre of mass.
  nearestToCentroid(comp, owner, slot) {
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
    for (let i = 0; i < n; i++) {
      if (owner && owner[i] !== slot) continue;
      const d = (comp.xs[i] - sx) ** 2 + (comp.ys[i] - sy) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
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

/**
 * Handles Canvas 2D rendering, camera projection, and swipe trajectory trails.
 */
/**
 * Road graph over openings.
 *
 * Vertices: each opening (a flood started from a blank cell, >= VERTEX_MIN_OPENING
 * cells) gets one permanent vertex on its blank cell nearest the opening's
 * centre of mass.
 *
 * Edges: within each open component, every vertex claims the cells it is
 * geodesically closest to (walking distance through open cells). Two vertices
 * whose territories touch are joined by a road along the shortest open path
 * through that contact - a geodesic Delaunay graph. Roads are rebuilt for
 * components touched by new reveals, so they extend and shortcut as the
 * player opens more of the board.
 */
class RoadGraph {
  constructor(world) {
    this.world = world;
    this.reset();
  }

  reset() {
    this.vertices = []; // { id, gx, gy, size }
    this.vertexAt = new Map(); // packCell -> vertex id
    this.edges = new Map(); // "a:b" (a < b) -> { a, b, xs, ys, length, minX, maxX, minY, maxY }
    this.incident = new Map(); // vertex id -> Set of edge keys
  }

  /** Returns true if anything changed. */
  update(log, openings) {
    for (const op of openings) this.addVertex(op);
    if (log.length === 0) return openings.length > 0;
    const seen = new Set();
    for (let i = 0; i < log.length; i += 2) {
      if (seen.has(packCell(log[i], log[i + 1]))) continue;
      this.connect(collectComponent(this.world, log[i], log[i + 1], seen));
    }
    return true;
  }

  addVertex(cells) {
    const n = cells.length / 3;
    if (n < CONFIG.VERTEX_MIN_OPENING) return;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < cells.length; i += 3) {
      sx += cells[i];
      sy += cells[i + 1];
    }
    sx /= n;
    sy /= n;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < cells.length; i += 3) {
      if (cells[i + 2] !== 0) continue; // vertices live on blank cells
      const d = (cells[i] - sx) ** 2 + (cells[i + 1] - sy) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return;
    const id = this.vertices.length;
    const v = { id, gx: cells[best], gy: cells[best + 1], size: n };
    this.vertices.push(v);
    this.vertexAt.set(packCell(v.gx, v.gy), id);
    this.incident.set(id, new Set());
  }

  removeEdge(key) {
    const e = this.edges.get(key);
    if (!e) return;
    this.edges.delete(key);
    this.incident.get(e.a).delete(key);
    this.incident.get(e.b).delete(key);
  }

  connect(comp) {
    const n = comp.xs.length;
    const seeds = []; // { id, li }
    for (let i = 0; i < n; i++) {
      const id = this.vertexAt.get(packCell(comp.xs[i], comp.ys[i]));
      if (id !== undefined) seeds.push({ id, li: i });
    }
    // Components only grow and merge, so every edge of these vertices lives here.
    for (const s of seeds) for (const key of [...this.incident.get(s.id)]) this.removeEdge(key);
    if (seeds.length < 2) return;

    const field = geodesic(comp, seeds.map((s) => s.li));
    const { owner, dist, parent } = field;

    // Cheapest contact between each pair of touching territories.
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
      // Path: seed a -> ... -> i | j -> ... -> seed b
      const left = [];
      for (let c = i; c >= 0; c = parent[c]) left.push(c);
      left.reverse();
      const right = [];
      for (let c = j; c >= 0; c = parent[c]) right.push(c);
      const path = left.concat(right);
      const xs = path.map((c) => comp.xs[c]);
      const ys = path.map((c) => comp.ys[c]);
      const va = seeds[a].id;
      const vb = seeds[b].id;
      const key = va < vb ? `${va}:${vb}` : `${vb}:${va}`;
      this.edges.set(key, {
        a: Math.min(va, vb),
        b: Math.max(va, vb),
        xs,
        ys,
        length: cost,
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys)
      });
      this.incident.get(va).add(key);
      this.incident.get(vb).add(key);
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
  clean: { fill: "#13261c", hover: "#1b3a27", border: "rgba(63, 185, 80, 0.35)", ink: "#3fb950", core: "rgba(63, 185, 80, 0.6)" },
  tainted: { fill: "#2a2110", border: "rgba(210, 153, 34, 0.35)", ink: "#d29922", core: "rgba(210, 153, 34, 0.6)" }
};
const POCKET_FILLS = CONFIG.POCKET_COLORS.map((c) => mixHex(OPEN_BASE, c, CONFIG.POCKET_TINT_ALPHA));

class BoardRenderer {
  constructor(canvas, world, pockets, roads) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.pockets = pockets;
    this.roads = roads;
    this.showClusters = false;
    this.showRoads = true;

    this.width = 0;
    this.height = 0;
    this.camX = 0;
    this.camY = 0;
    this.zoom = 1;
    this.showSeams = false;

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

  addPopup(gx, gy, text) {
    this.popups.push({ gx, gy, text, t: performance.now() });
  }

  renderPopups(now, tilePx) {
    const { ctx, popups, camX, camY, width, height } = this;
    while (popups.length > 0 && now - popups[0].t > CONFIG.POPUP_TTL) popups.shift();
    if (popups.length === 0) return;
    ctx.save();
    ctx.font = `800 ${Math.max(12, Math.floor(tilePx * 0.5))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of popups) {
      const life = (now - p.t) / CONFIG.POPUP_TTL;
      const x = (p.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (p.gy + 0.5 - camY) * tilePx + height / 2 - life * tilePx * 1.2;
      ctx.globalAlpha = 1 - life * life;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(13, 17, 23, 0.9)";
      ctx.strokeText(p.text, x, y);
      ctx.fillStyle = p.text === "+0" ? "#8b949e" : "#7ee787";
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
            const cluster = this.pockets.clusters.get(this.pockets.idAt(gx, gy));
            if (cluster && cluster.color >= 0) fill = POCKET_FILLS[cluster.color];
          }
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();

          if (state.mine) {
            glyphs.push(0, sx + tilePx / 2, sy + tilePx / 2);
          } else if (!state.claimed) {
            // Harvested numbers are gone: the cell reads as plain ground.
            const adj = world.countAdjacentMines(gx, gy);
            if (adj > 0) glyphs.push(adj, sx + tilePx / 2, sy + tilePx / 2);
          }
        } else if (state.disabled && state.claimed) {
          // Claimed mine: plain ground, no mark.
          ctx.fillStyle = OPEN_BASE;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();
        } else if (state.disabled) {
          // Green = clean, amber = tainted.
          const look = state.clean ? DEFUSED.clean : DEFUSED.tainted;
          ctx.fillStyle = isHovered && state.claimable ? look.hover : look.fill;
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();
          ctx.strokeStyle = look.border;
          ctx.lineWidth = 1;
          ctx.stroke();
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
    if (kingdom && this.showRoads) this.renderRoads(minGx, maxGx, minGy, maxGy, tilePx);

    for (let i = 0; i < glyphs.length; i += 3) {
      const kind = glyphs[i];
      if (kind === -1 || kind === -2) {
        // Defused mine: hollow ring with a small core (green clean, amber tainted).
        const look = kind === -1 ? DEFUSED.clean : DEFUSED.tainted;
        ctx.strokeStyle = look.ink;
        ctx.lineWidth = Math.max(1, tilePx * 0.07);
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = look.core;
        ctx.beginPath();
        ctx.arc(glyphs[i + 1], glyphs[i + 2], tilePx * 0.07, 0, Math.PI * 2);
        ctx.fill();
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

    if (kingdom && this.showClusters) this.renderCenters(minGx, maxGx, minGy, maxGy, tilePx);
    if (kingdom && this.showRoads) this.renderVertices(minGx, maxGx, minGy, maxGy, tilePx);
    this.renderPopups(now, tilePx);
    this.renderTrail(now);
  }

  // Roads as smoothed polylines through cell centres (quadratic curves via midpoints).
  renderRoads(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    const toX = (gx) => (gx + 0.5 - camX) * tilePx + width / 2;
    const toY = (gy) => (gy + 0.5 - camY) * tilePx + height / 2;
    ctx.save();
    ctx.beginPath();
    for (const e of this.roads.edges.values()) {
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

  renderVertices(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    ctx.save();
    ctx.fillStyle = CONFIG.ROAD_COLOR;
    ctx.strokeStyle = "#0d1117";
    ctx.lineWidth = Math.max(1, tilePx * 0.07);
    for (const v of this.roads.vertices) {
      if (v.gx < minGx || v.gx > maxGx || v.gy < minGy || v.gy > maxGy) continue;
      const x = (v.gx + 0.5 - camX) * tilePx + width / 2;
      const y = (v.gy + 0.5 - camY) * tilePx + height / 2;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, tilePx * 0.24), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Centre-of-mass markers for each pocket cluster in view.
  renderCenters(minGx, maxGx, minGy, maxGy, tilePx) {
    const { ctx, camX, camY, width, height } = this;
    ctx.save();
    ctx.lineWidth = Math.max(1, tilePx * 0.05);
    for (const c of this.pockets.clusters.values()) {
      if (c.size < CONFIG.CENTER_MIN_SIZE || c.color < 0) continue;
      if (c.cx < minGx || c.cx > maxGx + 1 || c.cy < minGy || c.cy > maxGy + 1) continue;
      const x = (c.cx - camX) * tilePx + width / 2;
      const y = (c.cy - camY) * tilePx + height / 2;
      const color = CONFIG.POCKET_COLORS[c.color];
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.arc(x, y, tilePx * 0.38, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.5, tilePx * 0.07), 0, Math.PI * 2);
      ctx.fill();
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
  constructor(canvas, world, renderer, onStateChange) {
    this.canvas = canvas;
    this.world = world;
    this.renderer = renderer;
    this.onStateChange = onStateChange;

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
    canvas.addEventListener("pointerleave", () => {
      if (this.activePointerId === null) this.renderer.hoverCell = null;
    });
    canvas.addEventListener("wheel", (e) => this.handleWheel(e), { passive: false });
  }
  handlePointerDown(e) {
    if (this.activePointerId !== null) return;
    this.activePointerId = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    const state = this.world.getCellState(cell.gx, cell.gy);
    const panButton = e.button === 1 || e.button === 2 || this.spacePressed;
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
      this.world.revealCell(cell.gx, cell.gy);
      this.onStateChange();
    }
  }
  handlePointerMove(e) {
    const cell = this.renderer.screenToWorld(e.clientX, e.clientY);
    this.renderer.hoverCell = cell;
    if (e.pointerId !== this.activePointerId) return;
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
        this.world.revealLine(this.lastSwipeCell.gx, this.lastSwipeCell.gy, cell.gx, cell.gy);
        this.lastSwipeCell = cell;
        this.onStateChange();
      }
    }
    this.lastScreenX = e.clientX;
    this.lastScreenY = e.clientY;
  }
  claim(gx, gy) {
    const result = this.world.claimMine(gx, gy);
    if (result) this.renderer.addPopup(gx, gy, `+${result.value}`);
  }
  endGesture(e) {
    if (e.pointerId !== this.activePointerId) return;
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
      densitySelect: document.getElementById("densitySelect"),
      rampSelect: document.getElementById("rampSelect"),
      solvedStat: document.getElementById("solvedStat"),
      resourcesStat: document.getElementById("resourcesStat"),
      resourcesBox: document.getElementById("resourcesBox"),
      toastText: document.getElementById("toastText"),
      seamsBtn: document.getElementById("seamsBtn"),
      centerBtn: document.getElementById("centerBtn"),
      resetBtn: document.getElementById("resetBtn"),
      toast: document.getElementById("toast"),
      hitsStat: document.getElementById("hitsStat"),
      clearedStat: document.getElementById("clearedStat"),
      chunksStat: document.getElementById("chunksStat"),
      zoomStat: document.getElementById("zoomStat"),
      densityStat: document.getElementById("densityStat"),
      seedStat: document.getElementById("seedStat"),
      clustersStat: document.getElementById("clustersStat"),
      graphStat: document.getElementById("graphStat"),
      clustersBtn: document.getElementById("clustersBtn"),
      roadsBtn: document.getElementById("roadsBtn")
    };
    this.lastDensityText = "";
    this.lastHits = 0;
    this.toastTimer = null;
    this.world = new ChunkWorld(
      parseFloat(this.ui.densitySelect.value),
      randomSeed(),
      this.selectedRamp(),
      this.ui.modeSelect.value
    );
    document.body.dataset.mode = this.world.mode;
    this.pockets = new PocketMap(this.world);
    this.roads = new RoadGraph(this.world);
    this.lastPocketUpdate = 0;
    this.renderer = new BoardRenderer(this.canvas, this.world, this.pockets, this.roads);
    this.input = new InputController(this.canvas, this.world, this.renderer, () => this.syncHUD()); this.bindUI();
    window.addEventListener("resize", () => this.renderer.resize());
    this.renderer.resize();
    this.syncHUD();
    requestAnimationFrame((now) => this.loop(now));
  }
  bindUI() {
    this.ui.densitySelect.addEventListener("change", () => {
      this.resetGame(parseFloat(this.ui.densitySelect.value));
    });
    this.ui.rampSelect.addEventListener("change", () => this.resetGame());
    this.ui.modeSelect.addEventListener("change", () => this.resetGame());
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
    this.ui.resetBtn.addEventListener("click", () => this.resetGame());
  }
  selectedRamp() {
    return CONFIG.DENSITY_RAMPS[this.ui.rampSelect.value] ?? CONFIG.DENSITY_RAMPS.normal;
  }
  resetGame(density = this.world.density) {
    this.world.reset(density, randomSeed(), this.selectedRamp(), this.ui.modeSelect.value);
    document.body.dataset.mode = this.world.mode;
    this.pockets.reset();
    this.roads.reset();
    this.renderer.trail.length = 0;
    this.renderer.popups.length = 0;
    this.lastHits = 0;
    clearTimeout(this.toastTimer);
    this.ui.toast.classList.remove("show");
    this.syncHUD();
  }
  syncHUD() {
    this.ui.clearedStat.textContent = this.world.clearedCount;
    this.ui.chunksStat.textContent = this.world.chunks.size;
    this.ui.zoomStat.textContent = `${Math.round(this.renderer.zoom * 100)}%`;
    this.ui.seedStat.textContent = formatSeed(this.world.seed);
    this.ui.clustersStat.textContent = this.pockets.clusters.size;
    this.ui.graphStat.textContent = `${this.roads.vertices.length}·${this.roads.edges.size}`;
    this.ui.hitsStat.textContent = this.world.hits;
    this.ui.hitsStat.classList.toggle("danger", this.world.hits > 0);
    this.ui.solvedStat.textContent = this.world.solvedChunks;
    this.ui.resourcesStat.textContent = this.world.claimedTotal;
    const parts = [];
    for (let d = 1; d <= 8; d++) if (this.world.resources[d]) parts.push(`${d}s ×${this.world.resources[d]}`);
    this.ui.resourcesBox.title = `Resources harvested from numbers${parts.length ? ": " + parts.join(", ") : ""}`;
    if (this.world.hits > this.lastHits) this.flashToast("💥 Mine hit — keep going!", "danger");
    this.lastHits = this.world.hits;
    const solved = this.world.drainSolved();
    if (solved.length > 0) {
      const clean = solved.filter((c) => c.clean);
      const mines = solved.reduce((n, c) => n + c.mines, 0);
      const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
      const cleanMines = clean.reduce((n, c) => n + c.mines, 0);
      const kingdom = this.world.mode === "kingdom";
      if (clean.length === solved.length) {
        const what = solved.length === 1 ? "Chunk cleared clean" : `${solved.length} chunks cleared clean`;
        const tail = kingdom ? `${plural(mines, "mine")} ready to claim` : `${plural(mines, "mine")} disabled`;
        this.flashToast(`🛡️ ${what} — ${tail}`, "success", 2400);
      } else if (clean.length === 0) {
        const what = solved.length === 1 ? "Chunk cleared" : `${solved.length} chunks cleared`;
        const tail = kingdom ? "disabled, not claimable" : "disabled";
        this.flashToast(`⚠️ ${what} after a hit — ${plural(mines, "mine")} ${tail}`, "warn", 2400);
      } else {
        this.flashToast(
          kingdom
            ? `🛡️ ${solved.length} chunks cleared — ${plural(cleanMines, "mine")} to claim, ${mines - cleanMines} tainted`
            : `🛡️ ${solved.length} chunks cleared — ${clean.length} clean, ${solved.length - clean.length} after a hit`,
          "success",
          2400
        );
      }
    }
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
    // Pocket partitioning is throttled: swipes reveal cells many times per second.
    if (now - this.lastPocketUpdate >= CONFIG.POCKET_UPDATE_MS) {
      this.lastPocketUpdate = now;
      const log = this.world.drainRevealed();
      const openings = this.world.drainOpenings();
      // Classic mode has no settlements/roads/clusters; the logs are just discarded.
      if (this.world.mode === "kingdom") {
        const changedPockets = this.pockets.update(log);
        const changedRoads = this.roads.update(log, openings);
        if (changedPockets || changedRoads) this.syncHUD();
      }
    }
    this.syncDensity();
    this.renderer.render(now);
    requestAnimationFrame((t) => this.loop(t));
  }
}
const app = new GameApp();
// Dev-only handle for poking at the game from the console (stripped from builds).
if (import.meta.env.DEV) window.game = app;
