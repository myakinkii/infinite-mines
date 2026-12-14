// Deduction-only minesweeper solver for one province (chunk).
//
// It only uses what the player can see: open numbers, exploded hits and claimed
// mines. It never peeks at hidden mines. It may READ numbers across the province
// border, but it only returns cells INSIDE the province. It never guesses: a cell
// is returned only if it is safe in every mine layout consistent with the numbers.

const NB = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1]
];
const key = (x, y) => x * 1048576 + y;
const unkey = (k) => {
  const x = Math.round(k / 1048576);
  return [x, k - x * 1048576];
};

const MARGIN = 6; // how far across the border numbers are read
const NODE_BUDGET = 250000; // per frontier group; past it the group falls back to simple rules

/**
 * view: {
 *   isOpen(x, y)       -> true for an opened safe cell (shows a number)
 *   number(x, y)       -> its number (only called for open cells)
 *   isKnownMine(x, y)  -> exploded hit or claimed mine (visible to the player)
 * }
 * Returns { safe, mines }: proven-safe closed cells and proven mines inside province (cx, cy),
 * as [[x, y], ...].
 */
export function solveProvince(view, cx, cy, size = 16) {
  const x0 = cx * size, y0 = cy * size;
  const x1 = x0 + size - 1, y1 = y0 + size - 1;
  const inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const mine = new Set(); // proven or visible mines
  const safe = new Set(); // proven safe but closed

  const closed = (x, y) => !view.isOpen(x, y) && !view.isKnownMine(x, y);
  const unknown = (x, y) => {
    const k = key(x, y);
    return closed(x, y) && !mine.has(k) && !safe.has(k);
  };

  // Every open number in the window that still touches an unknown cell.
  const constraints = () => {
    const out = [];
    for (let y = y0 - MARGIN; y <= y1 + MARGIN; y++) {
      for (let x = x0 - MARGIN; x <= x1 + MARGIN; x++) {
        if (!view.isOpen(x, y)) continue;
        let need = view.number(x, y);
        if (need === 0) continue;
        const cells = [];
        for (const [dx, dy] of NB) {
          const nx = x + dx, ny = y + dy;
          if (view.isKnownMine(nx, ny) || mine.has(key(nx, ny))) need--;
          else if (unknown(nx, ny)) cells.push(key(nx, ny));
        }
        if (cells.length) out.push({ need, cells });
      }
    }
    return out;
  };

  // Zeros: their closed neighbours are safe (normally already flooded open).
  for (let y = y0 - 1; y <= y1 + 1; y++) {
    for (let x = x0 - 1; x <= x1 + 1; x++) {
      if (!view.isOpen(x, y) || view.number(x, y) !== 0) continue;
      for (const [dx, dy] of NB) if (closed(x + dx, y + dy)) safe.add(key(x + dx, y + dy));
    }
  }

  // Phase 1: single-number and subset rules to a fixed point (cheap, unbounded size).
  for (let changed = true; changed; ) {
    changed = false;
    const cs = constraints();
    for (const c of cs) {
      if (c.need === 0) for (const k of c.cells) { if (!safe.has(k)) { safe.add(k); changed = true; } }
      else if (c.need === c.cells.length) for (const k of c.cells) { if (!mine.has(k)) { mine.add(k); changed = true; } }
    }
    if (changed) continue;
    const sets = cs.map((c) => new Set(c.cells));
    outer: for (let i = 0; i < cs.length; i++) {
      for (let j = 0; j < cs.length; j++) {
        const a = cs[i], b = cs[j];
        if (i === j || a.cells.length >= b.cells.length) continue;
        if (!a.cells.every((k) => sets[j].has(k))) continue;
        const rest = b.cells.filter((k) => !sets[i].has(k));
        const d = b.need - a.need;
        if (d === 0) rest.forEach((k) => safe.add(k));
        else if (d === rest.length) rest.forEach((k) => mine.add(k));
        else continue;
        changed = true;
        break outer;
      }
    }
  }

  // Phase 2: exact search over each frontier group (cells linked by shared numbers).
  const cs = constraints();
  const parent = new Map();
  const find = (k) => {
    while (parent.get(k) !== k) k = parent.get(k);
    return k;
  };
  for (const c of cs) for (const k of c.cells) if (!parent.has(k)) parent.set(k, k);
  for (const c of cs) {
    for (let i = 1; i < c.cells.length; i++) {
      const a = find(c.cells[0]), b = find(c.cells[i]);
      if (a !== b) parent.set(a, b);
    }
  }
  const groups = new Map();
  for (const k of parent.keys()) {
    const r = find(k);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(k);
  }
  const byCell = new Map();
  for (const c of cs) for (const k of c.cells) {
    if (!byCell.has(k)) byCell.set(k, []);
    byCell.get(k).push(c);
  }

  for (const members of groups.values()) {
    // Only groups touching the province can yield cells we may open.
    if (!members.some((k) => inside(...unkey(k)))) continue;
    // Order cells along the frontier so numbers are decided early (better pruning).
    const order = [];
    const seen = new Set([members[0]]);
    for (let q = [members[0]]; q.length; ) {
      const k = q.shift();
      order.push(k);
      for (const c of byCell.get(k)) for (const k2 of c.cells) if (!seen.has(k2)) { seen.add(k2); q.push(k2); }
    }
    const idx = new Map(order.map((k, i) => [k, i]));
    const gcs = [...new Set(order.flatMap((k) => byCell.get(k)))].map((c) => ({
      need: c.need,
      vars: c.cells.map((k) => idx.get(k))
    }));
    const touch = order.map(() => []);
    gcs.forEach((c) => c.vars.forEach((v) => touch[v].push(c)));
    const n = order.length;
    const assign = new Int8Array(n).fill(-1);
    const canMine = new Uint8Array(n), canSafe = new Uint8Array(n);
    let open = n * 2; // (var, value) pairs not yet seen in any solution
    let nodes = 0;
    const ok = (v) => {
      for (const c of touch[v]) {
        let m = 0, free = 0;
        for (const u of c.vars) {
          if (assign[u] === 1) m++;
          else if (assign[u] === -1) free++;
        }
        if (m > c.need || m + free < c.need) return false;
      }
      return true;
    };
    const rec = (i) => {
      if (++nodes > NODE_BUDGET || open === 0) return;
      if (i === n) {
        for (let v = 0; v < n; v++) {
          if (assign[v] === 1 && !canMine[v]) { canMine[v] = 1; open--; }
          if (assign[v] === 0 && !canSafe[v]) { canSafe[v] = 1; open--; }
        }
        return;
      }
      for (const val of [0, 1]) {
        assign[i] = val;
        if (ok(i)) rec(i + 1);
        if (nodes > NODE_BUDGET || open === 0) break;
      }
      assign[i] = -1;
    };
    rec(0);
    if (nodes > NODE_BUDGET) continue; // too tangled: keep the phase-1 results only
    order.forEach((k, v) => {
      if (canMine[v] && !canSafe[v]) mine.add(k);
      if (canSafe[v] && !canMine[v]) safe.add(k);
    });
  }

  const out = [];
  for (const k of safe) {
    const [x, y] = unkey(k);
    if (inside(x, y) && closed(x, y)) out.push([x, y]);
  }
  const mines = [];
  for (const k of mine) {
    const [x, y] = unkey(k);
    if (inside(x, y)) mines.push([x, y]);
  }
  return { safe: out, mines };
}

/**
 * How a player's click on closed cell (x, y) looked from what was visible:
 * "d" deducible (provably safe) · "m" a provable mine · "g" a guess next to open numbers ·
 * "b" blind (no open number touches it: nothing to go on).
 */
export function classifyCell(view, x, y, size = 16) {
  let touches = false;
  for (const [dx, dy] of NB) if (view.isOpen(x + dx, y + dy)) touches = true;
  const { safe, mines } = solveProvince(view, Math.floor(x / size), Math.floor(y / size), size);
  if (safe.some(([a, b]) => a === x && b === y)) return "d";
  if (mines.some(([a, b]) => a === x && b === y)) return "m";
  return touches ? "g" : "b";
}
