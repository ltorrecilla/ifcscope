// ============================================================
// dxf-geometry.js — 2D geometry primitives for the DXF export engine
// ============================================================
// Pure functions, no external dependencies. Inputs and outputs are plain
// arrays of [x, y] points. No THREE.js types.
//
// Functions provided:
//   extractBoundaryEdges  — find boundary edges of a triangulated surface
//   chainEdgesIntoLoops   — walk edges into closed vertex-index loops
//   indicesToXY           — convert vertex-index loop + buffer → [x, y] points
//   signedArea            — positive for CCW polygons, negative for CW
//   polygonArea           — absolute area (always >= 0)
//   ensureCCW / ensureCW  — return a polygon with the requested winding
//   simplifyDP            — Douglas-Peucker reduction
//   closeRing / openRing  — toggle whether last point repeats the first
//   bbox                  — bounding box [minX, minY, maxX, maxY]
//   mergeCollinearSegments — fuse touching collinear segments
//   weldEndpoints         — snap near-coincident segment endpoints
//
// All algorithms are O(n) or O(n log n). No heap allocations in hot loops
// beyond array growth.
// ============================================================

// ─── Boundary edge extraction ────────────────────────────────────────────────
// Given a flat triangle-index array (3 indices per triangle), find every edge
// that appears in exactly one triangle — those are the boundary.
// Returns an array of edges as [vertexIndexA, vertexIndexB].
export function extractBoundaryEdges(triangleIndices) {
  if (!triangleIndices || triangleIndices.length < 3) return [];

  // Counts edges by canonical key (low|high vertex pair).
  // Map gives O(1) lookup and survives any vertex-index magnitude.
  const counts = new Map();
  const dirs = new Map(); // remember original direction for boundary reuse

  for (let i = 0; i + 2 < triangleIndices.length; i += 3) {
    const a = triangleIndices[i];
    const b = triangleIndices[i + 1];
    const c = triangleIndices[i + 2];
    bumpEdge(counts, dirs, a, b);
    bumpEdge(counts, dirs, b, c);
    bumpEdge(counts, dirs, c, a);
  }

  const boundary = [];
  for (const [key, count] of counts) {
    if (count === 1) boundary.push(dirs.get(key));
  }
  return boundary;
}

function bumpEdge(counts, dirs, u, v) {
  const lo = u < v ? u : v;
  const hi = u < v ? v : u;
  const key = lo * 1e9 + hi; // numeric key — faster than string concat
  counts.set(key, (counts.get(key) || 0) + 1);
  if (!dirs.has(key)) dirs.set(key, [u, v]);
}

// ─── Edge chaining ───────────────────────────────────────────────────────────
// Build closed loops by walking the adjacency graph.
// Returns array of loops; each loop is an array of vertex indices.
// Open chains (loops that don't close back to start) are returned too, with
// a property `closed = false`. Caller can decide what to do.
export function chainEdgesIntoLoops(edges) {
  if (!edges || edges.length === 0) return [];

  // adj: vertexId → array of connected vertexIds (with multiplicity).
  // Modified destructively as edges are consumed.
  const adj = new Map();
  for (const [a, b] of edges) {
    pushAdj(adj, a, b);
    pushAdj(adj, b, a);
  }

  const loops = [];

  while (adj.size > 0) {
    // Start vertex: any remaining vertex
    const startV = adj.keys().next().value;
    const loop = [startV];
    let current = startV;
    let closed = false;

    while (true) {
      const neighbors = adj.get(current);
      if (!neighbors || neighbors.length === 0) break;

      // Greedy: take first available neighbor
      const next = neighbors[0];
      consumeAdj(adj, current, next);

      if (next === startV) { closed = true; break; }

      loop.push(next);
      current = next;
    }

    if (loop.length >= 2) {
      loop.closed = closed;
      loops.push(loop);
    }
  }

  return loops;
}

function pushAdj(adj, u, v) {
  let list = adj.get(u);
  if (!list) { list = []; adj.set(u, list); }
  list.push(v);
}

function consumeAdj(adj, u, v) {
  const lu = adj.get(u);
  if (lu) {
    const i = lu.indexOf(v);
    if (i !== -1) lu.splice(i, 1);
    if (lu.length === 0) adj.delete(u);
  }
  const lv = adj.get(v);
  if (lv) {
    const j = lv.indexOf(u);
    if (j !== -1) lv.splice(j, 1);
    if (lv.length === 0) adj.delete(v);
  }
}

// ─── Vertex-index loop → 2D points ───────────────────────────────────────────
// Takes a loop of vertex indices and reads coords from the buffer, dropping
// one axis. Default drops Y (suits y-up Fragments models on a horizontal cut).
//   drop = 0 → keep [y, z]    (drop X — vertical cut, plane normal along X)
//   drop = 1 → keep [x, z]    (drop Y — horizontal cut on y-up model)  [DEFAULT]
//   drop = 2 → keep [x, y]    (drop Z — horizontal cut on z-up model)
export function indicesToXY(loop, buffer, drop = 1) {
  const out = new Array(loop.length);
  for (let i = 0; i < loop.length; i++) {
    const base = loop[i] * 3;
    if (drop === 1) out[i] = [buffer[base], -buffer[base + 2]];
    else if (drop === 2) out[i] = [buffer[base], buffer[base + 1]];
    else out[i] = [buffer[base + 1], buffer[base + 2]];
  }
  return out;
}

// ─── Area + orientation ──────────────────────────────────────────────────────
// Signed area via the shoelace formula. Positive = CCW, negative = CW.
// Closed polygon (last == first) and open are both handled — the loop closes
// implicitly via the modulo.
export function signedArea(points) {
  if (!points || points.length < 3) return 0;
  let s = 0;
  for (let i = 0, n = points.length; i < n; i++) {
    const j = (i + 1) % n;
    s += points[i][0] * points[j][1] - points[j][0] * points[i][1];
  }
  return s / 2;
}

export function polygonArea(points) {
  return Math.abs(signedArea(points));
}

// Returns the polygon in counter-clockwise order. Reverses if needed.
// Non-destructive — returns a new array.
export function ensureCCW(points) {
  return signedArea(points) < 0 ? points.slice().reverse() : points.slice();
}

// Returns the polygon in clockwise order. For holes.
export function ensureCW(points) {
  return signedArea(points) > 0 ? points.slice().reverse() : points.slice();
}

// ─── Douglas-Peucker simplification ──────────────────────────────────────────
// Tolerance is in input units. Preserves the start + end vertices (for a
// closed polygon, that means one vertex is always preserved as the loop
// anchor — that's fine for our use).
export function simplifyDP(points, tolerance) {
  if (!points || points.length <= 2) return points ? points.slice() : [];
  if (tolerance <= 0) return points.slice();

  const tolSq = tolerance * tolerance;
  // Marker array: which points to keep
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  // Iterative DP via a stack of [start, end] ranges
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    if (end - start < 2) continue;

    let maxDistSq = 0;
    let maxIdx = start;
    const a = points[start];
    const b = points[end];

    for (let i = start + 1; i < end; i++) {
      const d = perpDistSq(points[i], a, b);
      if (d > maxDistSq) {
        maxDistSq = d;
        maxIdx = i;
      }
    }

    if (maxDistSq > tolSq) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx]);
      stack.push([maxIdx, end]);
    }
  }

  const result = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) result.push(points[i]);
  return result;
}

// Squared perpendicular distance from point p to the infinite line ab.
function perpDistSq(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = p[0] - a[0];
    const ey = p[1] - a[1];
    return ex * ex + ey * ey;
  }
  const cross = (p[0] - a[0]) * dy - (p[1] - a[1]) * dx;
  return (cross * cross) / lenSq;
}

// ─── Ring helpers ────────────────────────────────────────────────────────────
// Ensure last point == first point (DXF-compatible closed polyline).
export function closeRing(points) {
  if (!points || points.length === 0) return [];
  const first = points[0];
  const last = points[points.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return points.slice();
  return [...points, [first[0], first[1]]];
}

// Ensure last point != first point. Strips the closing duplicate if present.
export function openRing(points) {
  if (!points || points.length === 0) return [];
  if (points.length < 2) return points.slice();
  const first = points[0];
  const last = points[points.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return points.slice(0, -1);
  return points.slice();
}

// ─── Bounding box ────────────────────────────────────────────────────────────
// Returns [minX, minY, maxX, maxY] or null for empty input.
export function bbox(points) {
  if (!points || points.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return [minX, minY, maxX, maxY];
}

// ─── Collinear segment merging ───────────────────────────────────────────────
// Fuse segments on the same infinite line that touch/overlap into the longest
// spans. Input/output are [[x,y],[x,y]] segments. A real gap (e.g. a door
// opening) stays split — joinTol is tiny on purpose.
//   angTol  — direction tolerance, radians (default ~0.5°)
//   perpTol — max perpendicular distance to count as the same line (model units)
//   joinTol — max gap along the line to still merge (model units)
//
// Robust to float32 noise on rotated lines far from the origin:
//   - offsets are measured from the input bbox centre, not (0, 0);
//   - grid buckets only index candidates; the 3x3 neighbours are checked and
//     the match is decided geometrically, so a bucket edge never splits a line;
//   - angle buckets wrap at ±90°, so near-vertical lines stay together;
//   - each cluster line is a length-weighted fit of its pieces;
//   - span ends are the original input vertices (no re-projection drift).
export function mergeCollinearSegments(segments, opts = {}) {
  if (!segments || segments.length < 2) return segments ? segments.slice() : [];
  const angTol = Number.isFinite(opts.angTol) ? opts.angTol : 0.0087; // ~0.5°
  const perpTol = Number.isFinite(opts.perpTol) ? opts.perpTol : 1e-3; // 1 mm
  const joinTol = Number.isFinite(opts.joinTol) ? opts.joinTol : 1e-3; // 1 mm
  const cosTol = Math.cos(angTol);
  const nAng = Math.max(1, Math.round(Math.PI / angTol)); // angle buckets over 180°

  // Local reference point: bbox centre of all endpoints.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const seg of segments) {
    if (!seg || seg.length !== 2) continue;
    for (const p of seg) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  const rx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const ry = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;
  // Offset bucket width: two lines that pass the geometric test can differ in
  // offset by up to perpTol + R·angTol (R = max distance from the reference),
  // so ±1 bucket of this width never misses a match.
  const R = Number.isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) / 2 : 0;
  const cW = perpTol + R * angTol;

  // Longest first: clusters are seeded by pieces with reliable directions, so
  // a tiny noisy piece never defines a line that rejects the long ones.
  const items = [];
  for (const seg of segments) {
    if (!seg || seg.length !== 2) continue;
    const len = Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]);
    if (len > 0) items.push({ seg, len });         // zero-length — drop
  }
  items.sort((a, b) => b.len - a.len);

  const grid = new Map();   // "ai:ci" → [cluster]
  const clusters = [];
  for (const { seg, len } of items) {
    const p1 = seg[0], p2 = seg[1];
    let dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    dx /= len; dy /= len;
    if (dx < 0 || (dx === 0 && dy < 0)) { dx = -dx; dy = -dy; } // canonical dir
    const x1 = p1[0] - rx, y1 = p1[1] - ry;
    const x2 = p2[0] - rx, y2 = p2[1] - ry;
    const angle = Math.atan2(dy, dx);              // [-π/2, π/2]
    const c = -dy * x1 + dx * y1;                  // signed perp offset (local)
    // Bucket keys. Angle buckets wrap at ±90°; wrapping flips the canonical
    // direction, which flips the sign of the offset.
    let ai = Math.floor((angle + Math.PI / 2) / angTol);
    let cKey = c;
    if (ai >= nAng) { ai -= nAng; cKey = -c; }
    const ci = Math.floor(cKey / cW);

    // Find a matching cluster among neighbour buckets.
    let match = null;
    for (let da = -1; da <= 1 && !match; da++) {
      let nai = ai + da, ncBase = ci;
      if (nai < 0 || nai >= nAng) {
        nai = ((nai % nAng) + nAng) % nAng;
        ncBase = Math.floor(-cKey / cW);
      }
      for (let dc = -1; dc <= 1 && !match; dc++) {
        const bucket = grid.get(nai + ":" + (ncBase + dc));
        if (!bucket) continue;
        for (const cl of bucket) {
          const ux = cl.sx / cl.w, uy = cl.sy / cl.w;
          const ul = Math.hypot(ux, uy);
          if (Math.abs(dx * ux + dy * uy) / ul < cosTol) continue;
          const cx = cl.mx / cl.w, cy = cl.my / cl.w;
          const nx = -uy / ul, ny = ux / ul;
          if (Math.abs((x1 - cx) * nx + (y1 - cy) * ny) > perpTol) continue;
          if (Math.abs((x2 - cx) * nx + (y2 - cy) * ny) > perpTol) continue;
          match = cl;
          break;
        }
      }
    }

    if (!match) {
      match = { sx: 0, sy: 0, mx: 0, my: 0, w: 0, segs: [] };
      clusters.push(match);
      const key = ai + ":" + ci;
      let bucket = grid.get(key);
      if (!bucket) { bucket = []; grid.set(key, bucket); }
      bucket.push(match);
    }
    // Orient this piece with the cluster before adding its weight.
    const flip = match.w > 0 && dx * match.sx + dy * match.sy < 0;
    match.sx += (flip ? -dx : dx) * len;
    match.sy += (flip ? -dy : dy) * len;
    match.mx += ((x1 + x2) / 2) * len;
    match.my += ((y1 + y2) / 2) * len;
    match.w += len;
    match.segs.push(seg);
  }

  const out = [];
  for (const cl of clusters) {
    let ux = cl.sx, uy = cl.sy;
    const ul = Math.hypot(ux, uy);
    ux /= ul; uy /= ul;
    if (ux < 0 || (ux === 0 && uy < 0)) { ux = -ux; uy = -uy; } // canonical dir
    const proj = (p) => p[0] * ux + p[1] * uy;
    const ivs = cl.segs.map(([a, b]) => {
      const ta = proj(a), tb = proj(b);
      return ta <= tb ? { s: ta, e: tb, ps: a, pe: b } : { s: tb, e: ta, ps: b, pe: a };
    });
    ivs.sort((a, b) => a.s - b.s);
    let cur = { ...ivs[0] };
    for (let i = 1; i < ivs.length; i++) {
      const iv = ivs[i];
      if (iv.s <= cur.e + joinTol) {
        if (iv.e > cur.e) { cur.e = iv.e; cur.pe = iv.pe; }
      } else {
        out.push([[cur.ps[0], cur.ps[1]], [cur.pe[0], cur.pe[1]]]);
        cur = { ...iv };
      }
    }
    out.push([[cur.ps[0], cur.ps[1]], [cur.pe[0], cur.pe[1]]]);
  }
  return out;
}

// ─── Endpoint welding ────────────────────────────────────────────────────────
// Snap segment endpoints that lie within `tol` of each other to their common
// mean point, closing hairline gaps at corners. Only endpoints are welded
// (no T-junction snapping). Segments that collapse below `tol` are dropped.
// Returns { segments, moved, dropped }.
export function weldEndpoints(segments, tol = 5e-4) {
  const segs = (segments || []).filter((s) => s && s.length === 2);
  const n = segs.length * 2;
  if (n === 0 || !(tol > 0)) return { segments: segs.slice(), moved: 0, dropped: 0 };
  const pt = (i) => segs[i >> 1][i & 1];

  // Union-find over endpoints, candidates via a tol-sized grid.
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i) => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const grid = new Map();
  const tol2 = tol * tol;
  for (let i = 0; i < n; i++) {
    const p = pt(i);
    const gx = Math.floor(p[0] / tol), gy = Math.floor(p[1] / tol);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const cell = grid.get((gx + ox) + ":" + (gy + oy));
        if (!cell) continue;
        for (const j of cell) {
          const q = pt(j);
          const ddx = p[0] - q[0], ddy = p[1] - q[1];
          if (ddx * ddx + ddy * ddy <= tol2) {
            const ri = find(i), rj = find(j);
            if (ri !== rj) parent[ri] = rj;
          }
        }
      }
    }
    const key = gx + ":" + gy;
    const cell = grid.get(key);
    if (cell) cell.push(i); else grid.set(key, [i]);
  }

  // Mean point per group.
  const sum = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i), p = pt(i);
    const s = sum.get(r);
    if (s) { s[0] += p[0]; s[1] += p[1]; s[2]++; }
    else sum.set(r, [p[0], p[1], 1]);
  }

  let moved = 0, dropped = 0;
  const out = [];
  for (let k = 0; k < segs.length; k++) {
    const ends = [0, 1].map((e) => {
      const i = k * 2 + e, p = pt(i);
      const s = sum.get(find(i));
      if (s[2] === 1) return [p[0], p[1]];
      const q = [s[0] / s[2], s[1] / s[2]];
      if (q[0] !== p[0] || q[1] !== p[1]) moved++;
      return q;
    });
    if (Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]) < tol) { dropped++; continue; }
    out.push(ends);
  }
  return { segments: out, moved, dropped };
}

// ─── Polyline chaining ───────────────────────────────────────────────────────
// Joins segments that share an endpoint into polylines (DXF S5, 2026-11-26).
// Endpoints must match exactly: run after weldEndpoints(), which snaps
// near-coincident ends to one shared point.
// A chain continues only through points where exactly two segments meet;
// T-junctions and crossings end chains, so no polyline ever branches.
// A chain that returns to its start is closed. Single segments, and two
// segments joining the same two points, stay plain segments.
// Returns { polylines: [{ points, closed }], segments: [[a, b]] }.
// Input is not mutated; point arrays are reused, not copied.
export function chainSegments(segments) {
  const segs = (segments || []).filter((s) => s && s.length === 2);
  const key = (p) => p[0] + "," + p[1];
  const ends = segs.map((s) => [key(s[0]), key(s[1])]);

  // point key → indices of the segments touching it
  const incident = new Map();
  segs.forEach((s, i) => {
    if (ends[i][0] === ends[i][1]) return; // zero length: never chained
    for (const k of ends[i]) {
      const list = incident.get(k);
      if (list) list.push(i); else incident.set(k, [i]);
    }
  });
  const degree = (k) => incident.get(k)?.length || 0;
  const used = new Uint8Array(segs.length);

  // Walks from point key `fromKey` along segment `first` while the next
  // point has degree 2. Returns the point list and the end key.
  const walk = (first, fromKey) => {
    const startIdx = ends[first][0] === fromKey ? 0 : 1;
    const points = [segs[first][startIdx], segs[first][1 - startIdx]];
    let atKey = ends[first][1 - startIdx];
    used[first] = 1;
    while (degree(atKey) === 2) {
      const next = incident.get(atKey).find((j) => !used[j]);
      if (next === undefined) break; // back at the start of a loop
      used[next] = 1;
      const idx = ends[next][0] === atKey ? 0 : 1;
      points.push(segs[next][1 - idx]);
      atKey = ends[next][1 - idx];
    }
    return { points, endKey: atKey };
  };

  const polylines = [];
  const single = [];
  const emit = (points, closed) => {
    const count = points.length - 1; // segments walked
    if (count === 1 || (closed && count === 2)) {
      for (let i = 0; i < count; i++) single.push([points[i], points[i + 1]]);
      return;
    }
    polylines.push({ points: closed ? points.slice(0, -1) : points, closed });
  };

  // 1. Open chains start at chain ends and junctions (degree ≠ 2).
  for (const [k, list] of incident) {
    if (list.length === 2) continue;
    for (const i of list) {
      if (used[i]) continue;
      const { points } = walk(i, k);
      emit(points, false);
    }
  }
  // 2. What is left forms closed loops (every point has degree 2).
  for (let i = 0; i < segs.length; i++) {
    if (used[i] || ends[i][0] === ends[i][1]) continue;
    const { points, endKey } = walk(i, ends[i][0]);
    emit(points, endKey === ends[i][0]);
  }
  // Zero-length input segments pass through untouched.
  segs.forEach((s, i) => { if (ends[i][0] === ends[i][1]) single.push(s); });

  return { polylines, segments: single };
}

// ============================================================
// Self-test
// ============================================================
// Call _testGeometry() from console to verify.
// ============================================================

export function _testGeometry() {
  const tol = 1e-6;
  let pass = 0, fail = 0;
  const ok = (cond, label) => {
    if (cond) { pass++; console.log(`[geometry] ${label}: PASS`); }
    else { fail++; console.log(`[geometry] ${label}: FAIL`); }
  };
  const approxEq = (a, b) => Math.abs(a - b) < tol;

  // 1. Boundary extraction on a quad split into 2 triangles
  //    Vertices: 0=(0,0) 1=(1,0) 2=(1,1) 3=(0,1)
  //    Triangles: (0,1,2) and (0,2,3)
  //    Boundary should be 4 edges: 0-1, 1-2, 2-3, 3-0
  //    Shared edge 0-2 is interior (count == 2), not boundary
  {
    const tris = [0, 1, 2, 0, 2, 3];
    const edges = extractBoundaryEdges(tris);
    ok(edges.length === 4, `boundary on a 2-tri quad has 4 edges (got ${edges.length})`);
  }

  // 2. Chain edges into a closed loop
  {
    const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
    const loops = chainEdgesIntoLoops(edges);
    ok(loops.length === 1, `chain → 1 loop (got ${loops.length})`);
    ok(loops[0].length === 4, `loop has 4 vertices (got ${loops[0]?.length})`);
    ok(loops[0].closed === true, `loop is closed`);
  }

  // 3. Chain TWO disjoint loops (donut)
  {
    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],     // outer square
      [4, 5], [5, 6], [6, 7], [7, 4],     // inner square
    ];
    const loops = chainEdgesIntoLoops(edges);
    ok(loops.length === 2, `donut → 2 loops (got ${loops.length})`);
  }

  // 4. Signed area sign
  {
    const ccw = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const cw = [[0, 0], [0, 1], [1, 1], [1, 0]];
    ok(signedArea(ccw) > 0, "CCW square has positive area");
    ok(signedArea(cw) < 0, "CW  square has negative area");
    ok(approxEq(Math.abs(signedArea(ccw)), 1), "unit square area is 1");
  }

  // 5. ensureCCW reverses CW
  {
    const cw = [[0, 0], [0, 1], [1, 1], [1, 0]];
    const fixed = ensureCCW(cw);
    ok(signedArea(fixed) > 0, "ensureCCW flipped CW input");
  }

  // 6. DP simplification — straight line of 5 collinear points → 2 points
  {
    const line = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];
    const simp = simplifyDP(line, 0.001);
    ok(simp.length === 2, `5 collinear points reduce to 2 (got ${simp.length})`);
  }

  // 7. DP simplification — sharp turn preserved
  {
    const sharp = [[0, 0], [1, 0], [1.01, 0.0], [2, 0], [2, 2]];
    const simp = simplifyDP(sharp, 0.05);
    ok(simp.length === 3, `sharp turn preserves 3 points (got ${simp.length})`);
  }

  // 8. indicesToXY drops the Y axis by default (y-up)
  {
    const buf = new Float32Array([
      1, 99, 2,   // vertex 0 → (1, 2) after dropping y=99
      3, 99, 4,   // vertex 1 → (3, 4)
      5, 99, 6,   // vertex 2 → (5, 6)
    ]);
    const pts = indicesToXY([0, 1, 2], buf, 1);
    ok(approxEq(pts[0][0], 1) && approxEq(pts[0][1], 2), "indicesToXY drop=1 vertex 0");
    ok(approxEq(pts[2][0], 5) && approxEq(pts[2][1], 6), "indicesToXY drop=1 vertex 2");
  }

  // 9. closeRing / openRing round-trip
  {
    const open = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const closed = closeRing(open);
    ok(closed.length === 5 && closed[4][0] === 0 && closed[4][1] === 0, "closeRing appends start");
    const re_open = openRing(closed);
    ok(re_open.length === 4, "openRing strips closing duplicate");
  }

  // 10. bbox
  {
    const b = bbox([[-1, -2], [3, 5], [0, 0]]);
    ok(b[0] === -1 && b[1] === -2 && b[2] === 3 && b[3] === 5, "bbox correct");
  }

  // 11. End-to-end: 2-triangle quad → boundary → chained loop → 4-point ring
  {
    const tris = [0, 1, 2, 0, 2, 3];
    const edges = extractBoundaryEdges(tris);
    const loops = chainEdgesIntoLoops(edges);
    const buf = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 0, 1,
      0, 0, 1,
    ]);
    const ring = indicesToXY(loops[0], buf, 1);
    const ringCCW = ensureCCW(ring);
    ok(ringCCW.length === 4 && approxEq(polygonArea(ringCCW), 1),
      `end-to-end: quad → CCW ring of area 1 (got area ${polygonArea(ringCCW).toFixed(3)})`);
  }

  // 12. merge: chain of 3 collinear → 1 span
  {
    const m = mergeCollinearSegments([[[0, 0], [1, 0]], [[1, 0], [2, 0]], [[2, 0], [3, 0]]]);
    ok(m.length === 1, `merge: chain → 1 (got ${m.length})`);
    ok(approxEq(m[0][0][0], 0) && approxEq(m[0][1][0], 3), "merge: span 0→3");
  }
  // 13. merge: real gap stays split
  {
    const m = mergeCollinearSegments([[[0, 0], [1, 0]], [[2, 0], [3, 0]]]);
    ok(m.length === 2, `merge: door gap preserved (got ${m.length})`);
  }
  // 14. merge: overlap → 1
  {
    const m = mergeCollinearSegments([[[0, 0], [2, 0]], [[1, 0], [3, 0]]]);
    ok(m.length === 1 && approxEq(m[0][1][0], 3), "merge: overlap 0→3");
  }
  // 15. merge: parallel offset NOT merged
  {
    const m = mergeCollinearSegments([[[0, 0], [1, 0]], [[0, 1], [1, 1]]]);
    ok(m.length === 2, "merge: parallel offset separate");
  }
  // 16. merge: opposite-direction collinear touching → 1
  {
    const m = mergeCollinearSegments([[[0, 0], [1, 0]], [[2, 0], [1, 0]]]);
    ok(m.length === 1 && approxEq(m[0][0][0], 0) && approxEq(m[0][1][0], 2),
      "merge: opposite-dir 0→2");
  }
  // 17. merge: L-corner stays 2
  {
    const m = mergeCollinearSegments([[[0, 0], [1, 0]], [[1, 0], [1, 1]]]);
    ok(m.length === 2, "merge: perpendicular not merged");
  }
  // Rotated edge split into float32 pieces, far from the origin.
  const f32 = Math.fround;
  const rotatedPieces = (ox, oy, deg, cuts) => {
    const a = (deg * Math.PI) / 180;
    const P = (t) => [f32(ox + Math.cos(a) * t), f32(oy + Math.sin(a) * t)];
    const segs = [];
    for (let i = 0; i < cuts.length - 1; i++) segs.push([P(cuts[i]), P(cuts[i + 1])]);
    return { segs, start: P(cuts[0]), end: P(cuts[cuts.length - 1]) };
  };
  // 18. merge: rotated 62°, 300 m from origin → 1 line
  {
    let bad = 0;
    for (let k = 0; k < 50; k++) {
      const cuts = [0, 0.004, 0.41, 0.9, 1.37, 1.6, 2.2, 2.5].map((c) => c + k * 1e-3);
      const { segs } = rotatedPieces(250 + k * 0.37, 180 - k * 0.21, 62 + k * 0.5, cuts);
      if (mergeCollinearSegments(segs).length !== 1) bad++;
    }
    ok(bad === 0, `merge: rotated far edges → 1 line (failed ${bad}/50)`);
  }
  // 19. merge: offsets straddling a 1 mm bucket edge → 1 line
  {
    const m = mergeCollinearSegments([[[0, 0.00049], [1, 0.00049]], [[1, 0.00051], [2, 0.00051]]]);
    ok(m.length === 1, `merge: bucket edge straddle → 1 (got ${m.length})`);
  }
  // 20. merge: near-vertical noise on both sides of 90° → 1 line
  {
    const m = mergeCollinearSegments([[[0, 0], [1e-9, 1]], [[1e-9, 1], [0, 2]]]);
    ok(m.length === 1, `merge: vertical wrap → 1 (got ${m.length})`);
  }
  // 21. merge: span ends are the original extreme vertices
  {
    const { segs, start, end } = rotatedPieces(120, -75, 33, [0, 0.3, 1.1, 1.9, 3]);
    const m = mergeCollinearSegments(segs.slice().reverse());
    const pts = m[0] || [];
    const has = (p) => pts.some((q) => q[0] === p[0] && q[1] === p[1]);
    ok(m.length === 1 && has(start) && has(end), "merge: span ends are original vertices");
  }
  // 22. weld: corner gap of 0.2 mm closed
  {
    const r = weldEndpoints([[[0, 0], [1, 0]], [[1.0002, 0.0001], [1, 1]]], 5e-4);
    const a = r.segments[0][1], b = r.segments[1][0];
    ok(a[0] === b[0] && a[1] === b[1] && r.moved === 2, "weld: corner gap closed");
  }
  // 23. weld: door gap (> tol) stays open
  {
    const r = weldEndpoints([[[0, 0], [1, 0]], [[1.9, 0], [3, 0]]], 5e-4);
    ok(r.moved === 0 && r.segments.length === 2, "weld: door gap kept");
  }
  // 24. weld: segment shorter than tol collapses and is dropped
  {
    const r = weldEndpoints([[[0, 0], [1, 0]], [[1, 0], [1.0003, 0]], [[1.0003, 0], [1.0003, 1]]], 5e-4);
    ok(r.dropped === 1 && r.segments.length === 2, `weld: sliver dropped (got ${r.segments.length})`);
  }

  // 25. chain: an L of two segments → one open polyline, 3 points
  {
    const r = chainSegments([[[0, 0], [1, 0]], [[1, 0], [1, 1]]]);
    ok(r.polylines.length === 1 && r.segments.length === 0 && r.polylines[0].points.length === 3 && !r.polylines[0].closed,
      "chain: L → 1 open polyline");
  }
  // 26. chain: a square drawn in mixed directions → one closed polyline, 4 points
  {
    const r = chainSegments([[[0, 0], [1, 0]], [[1, 1], [1, 0]], [[1, 1], [0, 1]], [[0, 0], [0, 1]]]);
    const pl = r.polylines[0];
    ok(r.polylines.length === 1 && pl.closed && pl.points.length === 4 && r.segments.length === 0,
      "chain: square → 1 closed polyline, 4 points");
  }
  // 27. chain: T-junction breaks chains, nothing branches
  {
    const r = chainSegments([[[0, 0], [1, 0]], [[1, 0], [2, 0]], [[1, 0], [1, 1]]]);
    ok(r.polylines.length === 0 && r.segments.length === 3, `chain: T keeps 3 lines (got ${r.polylines.length} pl, ${r.segments.length} lines)`);
  }
  // 28. chain: single segment and disjoint segments stay lines
  {
    const r = chainSegments([[[0, 0], [1, 0]], [[5, 5], [6, 5]]]);
    ok(r.polylines.length === 0 && r.segments.length === 2, "chain: lone segments stay lines");
  }
  // 29. chain: two segments between the same two points stay lines
  {
    const r = chainSegments([[[0, 0], [1, 0]], [[1, 0], [0, 0]]]);
    ok(r.polylines.length === 0 && r.segments.length === 2, "chain: 2-segment loop stays lines");
  }
  // 30. chain: every input segment is used exactly once
  {
    const segs = [];
    for (let i = 0; i < 20; i++) segs.push([[i, 0], [i + 1, 0]]);            // open run of 20
    segs.push([[5, 0], [5, 3]], [[5, 3], [6, 3]]);                             // branch at x=5
    segs.push([[10, 10], [11, 10]], [[11, 10], [11, 11]], [[11, 11], [10, 10]]); // triangle
    const r = chainSegments(segs);
    const used = r.segments.length + r.polylines.reduce((n, p) => n + p.points.length - (p.closed ? 0 : 1), 0);
    ok(used === segs.length, `chain: all ${segs.length} segments accounted for (got ${used})`);
  }
  console.log(`[geometry] ${pass}/${pass + fail} tests passed`);
  return { pass, fail };
}
