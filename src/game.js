const CONFIG = {
  CHUNK_SIZE: 16,
  BASE_TILE: 34,
  MIN_ZOOM: 0.35,
  MAX_ZOOM: 2.6,
  TRAIL_TTL: 420,
  // Density grows with distance r (in cells) from the origin:
  //   p(r) = start + (DENSITY_MAX - start) * (1 - exp(-r / DENSITY_RAMP))
  // At r = DENSITY_RAMP the world is ~63% of the way from start to max.
  DENSITY_MAX: 0.3,
  DENSITY_RAMP: 128,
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
  constructor(density = 0.15625, seed = randomSeed()) {
    this.density = density; // starting density at the origin
    this.seed = seed;
    this.chunks = new Map();
    this.firstMoveDone = false;
    this.clearedCount = 0;
    this.hits = 0; // mines stepped on; non-fatal, play continues
  }

  reset(density = this.density, seed = randomSeed()) {
    this.density = density;
    this.seed = seed;
    this.chunks.clear();
    this.firstMoveDone = false;
    this.clearedCount = 0;
    this.hits = 0;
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
    return start + (max - start) * (1 - Math.exp(-r / CONFIG.DENSITY_RAMP));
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

    chunk = { cx, cy, mines, revealed, exploded };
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
      return { exists: false, mine: false, revealed: false, exploded: false };
    }
    return {
      exists: true,
      mine: chunk.mines[idx] === 1,
      revealed: chunk.revealed[idx] === 1,
      exploded: chunk.exploded[idx] === 1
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
      startChunk.revealed[start.idx] = 1;
      startChunk.exploded[start.idx] = 1;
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

      if (this.countAdjacentMines(cxCoord, cyCoord) === 0) {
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
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      this.revealCell(x0, y0);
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
}

/**
 * Handles Canvas 2D rendering, camera projection, and swipe trajectory trails.
 */
class BoardRenderer {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;

    this.width = 0;
    this.height = 0;
    this.camX = 0;
    this.camY = 0;
    this.zoom = 1;
    this.showSeams = false;

    this.hoverCell = null;
    this.trail = [];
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

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const sx = (gx - camX) * tilePx + width / 2;
        const sy = (gy - camY) * tilePx + height / 2;
        const pad = Math.max(1, tilePx * 0.045);
        const size = tilePx - pad * 2;

        const state = world.getCellState(gx, gy);
        const isHovered = this.hoverCell && this.hoverCell.gx === gx && this.hoverCell.gy === gy;

        if (state.revealed) {
          ctx.fillStyle = state.exploded ? "#da3633" : "#161b22";
          ctx.beginPath();
          ctx.roundRect(sx + pad, sy + pad, size, size, Math.max(2, tilePx * 0.12));
          ctx.fill();

          if (state.mine) {
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(sx + tilePx / 2, sy + tilePx / 2, tilePx * 0.24, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const adj = world.countAdjacentMines(gx, gy);
            if (adj > 0) {
              ctx.fillStyle = CONFIG.NUMBER_COLORS[adj] || "#e6edf3";
              ctx.fillText(String(adj), sx + tilePx / 2, sy + tilePx / 2 + 1);
            }
          }
        } else {
          ctx.fillStyle = isHovered ? "#2d3540" : "#21262d";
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

    this.renderTrail(now);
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
    if (e.button === 1 || e.button === 2 || this.spacePressed || state.revealed) {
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
      densitySelect: document.getElementById("densitySelect"),
      seamsBtn: document.getElementById("seamsBtn"),
      centerBtn: document.getElementById("centerBtn"),
      resetBtn: document.getElementById("resetBtn"),
      hitToast: document.getElementById("hitToast"),
      hitsStat: document.getElementById("hitsStat"),
      clearedStat: document.getElementById("clearedStat"),
      chunksStat: document.getElementById("chunksStat"),
      zoomStat: document.getElementById("zoomStat"),
      densityStat: document.getElementById("densityStat"),
      seedStat: document.getElementById("seedStat")
    };
    this.lastDensityText = "";
    this.lastHits = 0;
    this.hitToastTimer = null; this.world = new ChunkWorld(parseFloat(this.ui.densitySelect.value));
    this.renderer = new BoardRenderer(this.canvas, this.world);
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
    this.ui.seamsBtn.addEventListener("click", () => {
      this.renderer.showSeams = !this.renderer.showSeams;
      this.ui.seamsBtn.textContent = `Seams: ${this.renderer.showSeams ? "On" : "Off"}`;
      this.ui.seamsBtn.classList.toggle("active", this.renderer.showSeams);
    });
    this.ui.centerBtn.addEventListener("click", () => {
      this.renderer.camX = 0;
      this.renderer.camY = 0;
    });
    this.ui.resetBtn.addEventListener("click", () => this.resetGame());
  }
  resetGame(density = this.world.density) {
    this.world.reset(density);
    this.renderer.trail.length = 0;
    this.lastHits = 0;
    clearTimeout(this.hitToastTimer);
    this.ui.hitToast.classList.remove("show");
    this.syncHUD();
  }
  syncHUD() {
    this.ui.clearedStat.textContent = this.world.clearedCount;
    this.ui.chunksStat.textContent = this.world.chunks.size;
    this.ui.zoomStat.textContent = `${Math.round(this.renderer.zoom * 100)}%`;
    this.ui.seedStat.textContent = formatSeed(this.world.seed);
    this.ui.hitsStat.textContent = this.world.hits;
    this.ui.hitsStat.classList.toggle("danger", this.world.hits > 0);
    if (this.world.hits > this.lastHits) this.flashHitToast();
    this.lastHits = this.world.hits;
  }
  flashHitToast() {
    const toast = this.ui.hitToast;
    toast.classList.remove("show");
    void toast.offsetWidth; // restart the CSS animation on rapid consecutive hits
    toast.classList.add("show");
    clearTimeout(this.hitToastTimer);
    this.hitToastTimer = setTimeout(() => toast.classList.remove("show"), 1400);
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
    this.syncDensity();
    this.renderer.render(now);
    requestAnimationFrame((t) => this.loop(t));
  }
}
new GameApp();
