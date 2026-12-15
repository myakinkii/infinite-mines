// Grid helpers: line walking, packed cells, 8-neighbourhood, a min-heap, open components, geodesic fields.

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
 * the pocket) around its towns. Towns come from blank regions (see
 * Realm.regionSeats): fixed by the seed, whatever order the land is opened in. Garrisons grow with the blank cells of the zone.
 * Zones whose regions touch are joined by roads along the shortest open path
 * through their contact (geodesic Delaunay).
 *
 * Updates are incremental: only pockets touched by new reveals are
 * re-partitioned. Towns are permanent from the moment they are founded: they
 * never move or disappear, wherever the fog reveals more land. A pocket that
 * outgrows its towns founds new ones (seated with Lloyd among the fixed ones);
 * merging pockets keep all their towns.
 */

export { walkLine, packCell, NEIGHBORS_8, MinHeap, collectComponent, geodesic, relaxFrom };
