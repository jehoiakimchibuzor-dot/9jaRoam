/**
 * Phase 0 senior audit: Sabon Gari houses + compound fences.
 *
 * Deterministic (no Math.random, no timestamps in outputs). Reads the
 * playable world exactly as built: generated houses and the fence segments
 * recorded by buildCompoundWalls (group.userData.sabonGariFenceSegments),
 * then measures the raw OSM footprint data at x1.0 vs x1.4 to test the
 * scale hypothesis. Writes reports/phase0/{audit-summary.json,
 * audit-issues.csv, audit-summary.md}. Changes no game data.
 *
 * Run: node scripts/audit-houses-fences.mjs
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  createSabonGariCity,
  ringDistance
} from '../src/game/world/SabonGariCity.ts';
import { getSabonGariRoadLines } from '../src/game/world/SabonGariMap.ts';

// The building factory paints detail textures on canvases in the browser;
// Node only needs a harmless stub with the 2D calls those painters use.
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
      if (prop === 'measureText') return () => ({ width: 0 });
      return noop;
    },
    set: () => true
  });
  globalThis.document = {
    createElement: (tag) => (tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => context }
      : {})
  };
}

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'reports', 'phase0');
const dataPath = new URL('../src/game/world/data/sabon-gari.json', import.meta.url);

// ---------- small deterministic geometry helpers ----------
const dist2 = (ax, az, bx, bz) => Math.hypot(bx - ax, bz - az);
function cross(ax, az, bx, bz, cx, cz) { return (bx - ax) * (cz - az) - (bz - az) * (cx - ax); }
function properIntersect(ax, az, bx, bz, cx, cz, dx, dz) {
  const d1 = cross(cx, cz, dx, dz, ax, az);
  const d2 = cross(cx, cz, dx, dz, bx, bz);
  const d3 = cross(ax, az, bx, bz, cx, cz);
  const d4 = cross(ax, az, bx, bz, dx, dz);
  return Math.sign(d1) * Math.sign(d2) < 0 && Math.sign(d3) * Math.sign(d4) < 0;
}
function pointSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax; const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return dist2(px, pz, ax + dx * t, az + dz * t);
}
function segSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  if (properIntersect(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  return Math.min(
    pointSegDist(ax, az, cx, cz, dx, dz), pointSegDist(bx, bz, cx, cz, dx, dz),
    pointSegDist(cx, cz, ax, az, bx, bz), pointSegDist(dx, dz, ax, az, bx, bz)
  );
}
function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]; const b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}
function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum / 2);
}
function ringBbox(ring) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  return { minX, maxX, minZ, maxZ };
}
function ringCentroid(ring) {
  let x = 0, z = 0;
  for (const p of ring) { x += p.x; z += p.z; }
  return { x: x / ring.length, z: z / ring.length };
}
function edgesCross(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    const p = a[i]; const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j += 1) {
      const r = b[j]; const s = b[(j + 1) % b.length];
      if (properIntersect(p.x, p.z, q.x, q.z, r.x, r.z, s.x, s.z)) return true;
    }
  }
  return false;
}
function polygonsOverlap(a, b) {
  if (edgesCross(a, b)) return true;
  return pointInRing(a[0].x, a[0].z, b) || pointInRing(b[0].x, b[0].z, a);
}
function ringSelfIntersects(ring) {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const p = ring[i]; const q = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const r = ring[j]; const s = ring[(j + 1) % n];
      if (properIntersect(p.x, p.z, q.x, q.z, r.x, r.z, s.x, s.z)) return true;
    }
  }
  return false;
}
const round2 = (v) => Math.round(v * 100) / 100;
const round4 = (v) => Math.round(v * 10000) / 10000;
function stats(values) {
  if (!values.length) return { count: 0, min: null, max: null, mean: null };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: round4(sorted[0]),
    p50: round4(sorted[Math.floor(sorted.length / 2)]),
    p95: round4(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]),
    max: round4(sorted[sorted.length - 1]),
    mean: round4(sorted.reduce((s, v) => s + v, 0) / sorted.length)
  };
}

// ---------- build the playable world once (single source of truth) ----------
const city = createSabonGariCity();
const houses = city.group.userData.sabonGariHouses;
const allSegments = city.group.userData.sabonGariFenceSegments;
const network = city.group.userData.sabonGariNetwork;
const houseById = new Map(houses.map((h) => [h.id, h]));

const issues = [];
function addIssue(type, severity, fields = {}) {
  issues.push({ type, severity, ...fields });
}

// ---------- road clearance grid (same scheme as the builder) ----------
const CLEAR_CELL = 25;
const roadGrid = new Map();
for (const edge of network.edges) {
  const inflate = edge.halfWidth + 4;
  const minX = Math.min(edge.ax, edge.bx) - inflate;
  const maxX = Math.max(edge.ax, edge.bx) + inflate;
  const minZ = Math.min(edge.az, edge.bz) - inflate;
  const maxZ = Math.max(edge.az, edge.bz) + inflate;
  for (let cx = Math.floor(minX / CLEAR_CELL); cx <= Math.floor(maxX / CLEAR_CELL); cx += 1) {
    for (let cz = Math.floor(minZ / CLEAR_CELL); cz <= Math.floor(maxZ / CLEAR_CELL); cz += 1) {
      const key = `${cx}:${cz}`;
      const cell = roadGrid.get(key) ?? [];
      cell.push(edge);
      roadGrid.set(key, cell);
    }
  }
}
function clearanceAt(x, z) {
  let best = Infinity;
  for (const edge of roadGrid.get(`${Math.floor(x / CLEAR_CELL)}:${Math.floor(z / CLEAR_CELL)}`) ?? []) {
    best = Math.min(best, pointSegDist(x, z, edge.ax, edge.az, edge.bx, edge.bz) - edge.halfWidth);
  }
  return best;
}
function segmentMinClearance(x1, z1, x2, z2) {
  const length = dist2(x1, z1, x2, z2);
  const steps = Math.max(2, Math.ceil(length / 2) + 1);
  let best = Infinity;
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    best = Math.min(best, clearanceAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t));
  }
  return best;
}
function ringRoadClearance(ring) {
  // Exact segment-to-edge clearance against grid candidates near the ring;
  // values above the search band are reported as the band cap.
  const b = ringBbox(ring);
  const seen = new Set();
  let best = Infinity;
  const minCX = Math.floor((b.minX - 30) / CLEAR_CELL), maxCX = Math.floor((b.maxX + 30) / CLEAR_CELL);
  const minCZ = Math.floor((b.minZ - 30) / CLEAR_CELL), maxCZ = Math.floor((b.maxZ + 30) / CLEAR_CELL);
  for (let cx = minCX; cx <= maxCX; cx += 1) {
    for (let cz = minCZ; cz <= maxCZ; cz += 1) {
      for (const edge of roadGrid.get(`${cx}:${cz}`) ?? []) {
        if (seen.has(edge)) continue;
        seen.add(edge);
        for (let i = 0; i < ring.length; i += 1) {
          const p = ring[i]; const q = ring[(i + 1) % ring.length];
          best = Math.min(best, segSegDist(p.x, p.z, q.x, q.z, edge.ax, edge.az, edge.bx, edge.bz) - edge.halfWidth);
        }
      }
    }
  }
  return best === Infinity ? 30 : best;
}

// ---------- house-level checks ----------
const houseBboxes = houses.map((h) => ringBbox(h.ring));
let minHouseRoadClearance = Infinity;
let housesClearanceLt13 = 0;
const houseEdges = [];
for (let hi = 0; hi < houses.length; hi += 1) {
  const house = houses[hi];
  const ring = house.ring;
  const area = ringArea(ring);
  let minEdge = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i]; const q = ring[(i + 1) % ring.length];
    minEdge = Math.min(minEdge, dist2(p.x, p.z, q.x, q.z));
    houseEdges.push(dist2(p.x, p.z, q.x, q.z));
  }
  if (area < 5 || minEdge < 0.5) {
    addIssue('house_degenerate', 'major', { houseId: house.id, x: ringCentroid(ring).x, z: ringCentroid(ring).z, metric: round2(area), detail: `area=${round2(area)} minEdge=${round2(minEdge)}` });
  }
  if (ringSelfIntersects(ring)) {
    const c = ringCentroid(ring);
    addIssue('house_self_intersecting', 'critical', { houseId: house.id, x: c.x, z: c.z, metric: 1, detail: 'bowtie ring' });
  }
  // Corner angle spikes: generated rings are rectangles; anything far from 90deg is a spike.
  for (let i = 0; i < ring.length; i += 1) {
    const prev = ring[(i + ring.length - 1) % ring.length];
    const cur = ring[i];
    const next = ring[(i + 1) % ring.length];
    const v1 = { x: prev.x - cur.x, z: prev.z - cur.z };
    const v2 = { x: next.x - cur.x, z: next.z - cur.z };
    const l1 = Math.hypot(v1.x, v1.z) || 1; const l2 = Math.hypot(v2.x, v2.z) || 1;
    const angleDeg = Math.acos(Math.max(-1, Math.min(1, (v1.x * v2.x + v1.z * v2.z) / (l1 * l2)))) * 180 / Math.PI;
    if (Math.abs(angleDeg - 90) > 30) {
      addIssue('house_corner_spike', 'minor', { houseId: house.id, x: cur.x, z: cur.z, metric: round2(angleDeg), detail: `corner angle ${round2(angleDeg)}deg` });
    }
  }
  const clearance = ringRoadClearance(ring);
  minHouseRoadClearance = Math.min(minHouseRoadClearance, clearance);
  if (clearance < 1.3) {
    housesClearanceLt13 += 1;
    const c = ringCentroid(ring);
    addIssue(clearance < 0 ? 'house_on_carriageway' : 'house_road_clearance_low', clearance < 0 ? 'critical' : 'major',
      { houseId: house.id, x: c.x, z: c.z, metric: round2(clearance), detail: `ring clearance ${round2(clearance)}m` });
  }
}

// Pairwise house overlaps/tight neighbours via a bbox grid.
const HOUSE_CELL = 32;
const houseGrid = new Map();
houses.forEach((house, index) => {
  const b = houseBboxes[index];
  for (let cx = Math.floor((b.minX - 2) / HOUSE_CELL); cx <= Math.floor((b.maxX + 2) / HOUSE_CELL); cx += 1) {
    for (let cz = Math.floor((b.minZ - 2) / HOUSE_CELL); cz <= Math.floor((b.maxZ + 2) / HOUSE_CELL); cz += 1) {
      const key = `${cx}:${cz}`;
      const cell = houseGrid.get(key) ?? [];
      cell.push(index);
      houseGrid.set(key, cell);
    }
  }
});
const overlapCounts = { duplicate: 0, nested: 0, partial: 0, attached_tight: 0 };
const overlapExamples = { duplicate: [], nested: [], partial: [], attached_tight: [] };
let minNeighbourDistance = Infinity;
for (let i = 0; i < houses.length; i += 1) {
  const a = houses[i]; const ab = houseBboxes[i];
  const seen = new Set();
  const neighbours = new Set();
  for (let cx = Math.floor((ab.minX - 2) / HOUSE_CELL); cx <= Math.floor((ab.maxX + 2) / HOUSE_CELL); cx += 1) {
    for (let cz = Math.floor((ab.minZ - 2) / HOUSE_CELL); cz <= Math.floor((ab.maxZ + 2) / HOUSE_CELL); cz += 1) {
      for (const j of houseGrid.get(`${cx}:${cz}`) ?? []) if (j > i) neighbours.add(j);
    }
  }
  for (const j of neighbours) {
    if (seen.has(j)) continue;
    seen.add(j);
    const b = houses[j];
    const crosses = edgesCross(a.ring, b.ring);
    const aInB = pointInRing(a.ring[0].x, a.ring[0].z, b.ring);
    const bInA = pointInRing(b.ring[0].x, b.ring[0].z, a.ring);
    const overlap = crosses || aInB || bInA;
    const d = ringDistance(a.ring, b.ring);
    if (d > 0) minNeighbourDistance = Math.min(minNeighbourDistance, d);
    const ca = ringCentroid(a.ring); const cb = ringCentroid(b.ring);
    const centreDist = dist2(ca.x, ca.z, cb.x, cb.z);
    if (overlap) {
      let cls;
      if (!crosses && centreDist < 0.5 && Math.abs(ringArea(a.ring) - ringArea(b.ring)) < 1) cls = 'duplicate';
      else if (!crosses) cls = 'nested';
      else cls = 'partial';
      overlapCounts[cls] += 1;
      overlapExamples[cls].push(`${a.id} <> ${b.id}`);
      addIssue(`house_overlap_${cls}`, 'critical', {
        houseId: a.id, otherId: b.id, x: ca.x, z: ca.z, metric: round2(centreDist),
        detail: `class=${cls} centreDist=${round2(centreDist)}`
      });
    } else if (d < 0.35) {
      overlapCounts.attached_tight += 1;
      overlapExamples.attached_tight.push(`${a.id} <> ${b.id} d=${round2(d)}`);
      addIssue('house_attached_tight', 'info', { houseId: a.id, otherId: b.id, x: ca.x, z: ca.z, metric: round2(d), detail: `ringDistance=${round2(d)}m (no overlap)` });
    }
  }
}

// ---------- fence-level checks (recorded segments, single source) ----------
// Dedupe spine records per house (a shared spine is recorded for both pair
// members, and again when the counterpart is processed).
function segKey(s) {
  const a = `${Math.round(s.x1 * 100)},${Math.round(s.z1 * 100)}`;
  const b = `${Math.round(s.x2 * 100)},${Math.round(s.z2 * 100)}`;
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}
const segmentsByHouse = new Map();
for (const s of allSegments) {
  const list = segmentsByHouse.get(s.houseId) ?? [];
  list.push(s);
  segmentsByHouse.set(s.houseId, list);
}
for (const [id, list] of segmentsByHouse) {
  const deduped = [];
  const seenKeys = new Set();
  for (const s of list) {
    if (s.kind === 'spine') {
      const k = segKey(s);
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
    }
    deduped.push(s);
  }
  segmentsByHouse.set(id, deduped);
}

const lotsByHouse = new Map(
  (city.group.userData.sabonGariLots ?? []).map((lot) => [lot.houseId, lot.polygon])
);

const fenceKindStats = {};
for (const list of segmentsByHouse.values()) for (const s of list) {
  const k = s.kind;
  fenceKindStats[k] ??= { built: 0, dropped: 0, shrunk: 0 };
  if (s.built) fenceKindStats[k].built += 1; else fenceKindStats[k].dropped += 1;
  if (s.shrunk) fenceKindStats[k].shrunk += 1;
}

const housesWithMissing = { front: new Set(), gate: new Set(), party: new Set(), spine: new Set(), any: new Set() };
const frontGaps = [];
const rearGaps = [];
const sideGaps = [];
const partyAngles = [];
const partyLengths = [];
const spineLenDeviations = [];
let fenceRoadCrossings = 0;
let fenceTightClearance = 0;
let fenceCrossHouse = 0;
let fenceSelfIntersect = 0;

// Junction proximity for corner plots.
const junctions = network.junctions ?? [];
function nearestJunctionDistance(x, z) {
  let best = Infinity;
  for (const j of junctions) best = Math.min(best, dist2(x, z, j.x, j.z));
  return best;
}

// House index for segment-vs-house tests.
const segHouseGrid = new Map();
houses.forEach((house, index) => {
  const b = houseBboxes[index];
  for (let cx = Math.floor((b.minX - 45) / HOUSE_CELL); cx <= Math.floor((b.maxX + 45) / HOUSE_CELL); cx += 1) {
    for (let cz = Math.floor((b.minZ - 45) / HOUSE_CELL); cz <= Math.floor((b.maxZ + 45) / HOUSE_CELL); cz += 1) {
      const key = `${cx}:${cz}`;
      const cell = segHouseGrid.get(key) ?? [];
      cell.push(index);
      segHouseGrid.set(key, cell);
    }
  }
});

function frontEdgeOf(house) {
  const ring = house.ring;
  const centre = ringCentroid(ring);
  let best = null; let bestDot = -Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length];
    const midX = (a.x + b.x) / 2; const midZ = (a.z + b.z) / 2;
    const outX = midX - centre.x; const outZ = midZ - centre.z;
    const ol = Math.hypot(outX, outZ) || 1;
    const dot = (outX / ol) * house.facing.x + (outZ / ol) * house.facing.z;
    if (dot > bestDot) {
      bestDot = dot;
      const el = dist2(a.x, a.z, b.x, b.z) || 1;
      best = { midX, midZ, tx: (b.x - a.x) / el, tz: (b.z - a.z) / el, length: el, ax: a.x, az: a.z, bx: b.x, bz: b.z };
    }
  }
  return best;
}

let cornerPlotsTotal = 0;
const cornerPlotsWithMissing = new Set();

for (const house of houses) {
  const segs = segmentsByHouse.get(house.id) ?? [];
  const front = segs.filter((s) => s.kind === 'front');
  const gate = segs.filter((s) => s.kind === 'gate');
  const party = segs.filter((s) => s.kind === 'party');
  const spine = segs.filter((s) => s.kind === 'spine');
  const centre = ringCentroid(house.ring);
  const edge = frontEdgeOf(house);
  const depth = edge ? Math.max(...house.ring.map((p) => p.x * house.facing.x + p.z * house.facing.z))
    - Math.min(...house.ring.map((p) => p.x * house.facing.x + p.z * house.facing.z)) : 0;

  const missingFront = front.filter((s) => !s.built);
  const missingGate = gate.filter((s) => !s.built);
  const missingParty = party.filter((s) => !s.built);
  const missingSpine = spine.filter((s) => !s.built);
  if (front.length === 0 || missingFront.length) {
    housesWithMissing.front.add(house.id); housesWithMissing.any.add(house.id);
    for (const s of missingFront) addIssue('fence_missing_front_segment', 'major', { houseId: house.id, kind: 'front', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(dist2(s.x1, s.z1, s.x2, s.z2)), detail: 'front wall segment dropped by road guard' });
    if (!front.length) addIssue('fence_missing_front_segment', 'major', { houseId: house.id, kind: 'front', x: centre.x, z: centre.z, metric: 0, detail: 'no front segment recorded' });
  }
  if (gate.length === 0 || missingGate.length) {
    housesWithMissing.gate.add(house.id); housesWithMissing.any.add(house.id);
    for (const s of missingGate) addIssue('fence_missing_gate', 'major', { houseId: house.id, kind: 'gate', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(dist2(s.x1, s.z1, s.x2, s.z2)), detail: 'gate dropped by road guard (no gate record/collider pair)' });
    if (!gate.length) addIssue('fence_missing_gate', 'major', { houseId: house.id, kind: 'gate', x: centre.x, z: centre.z, metric: 0, detail: 'no gate recorded' });
  }
  if (party.length < 2 || missingParty.length) {
    housesWithMissing.party.add(house.id); housesWithMissing.any.add(house.id);
    for (const s of missingParty) addIssue('fence_missing_party_wall', 'major', { houseId: house.id, kind: 'party', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(dist2(s.x1, s.z1, s.x2, s.z2)), detail: 'party wall dropped by road guard' });
    if (party.length < 2) addIssue('fence_missing_party_wall', 'major', { houseId: house.id, kind: 'party', x: centre.x, z: centre.z, metric: party.length, detail: `only ${party.length} party segment(s) recorded (expected 2)` });
  }
  if (spine.length === 0 || missingSpine.length) {
    housesWithMissing.spine.add(house.id); housesWithMissing.any.add(house.id);
    for (const s of missingSpine) addIssue('fence_missing_spine', 'major', { houseId: house.id, kind: 'spine', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(dist2(s.x1, s.z1, s.x2, s.z2)), detail: 'spine shrunk to <=3m and skipped' });
    if (!spine.length) addIssue('fence_missing_spine', 'major', { houseId: house.id, kind: 'spine', x: centre.x, z: centre.z, metric: 0, detail: 'no spine recorded' });
  }
  for (const s of spine.filter((x) => x.shrunk)) {
    addIssue('fence_spine_shrunk', 'minor', { houseId: house.id, kind: 'spine', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(dist2(s.x1, s.z1, s.x2, s.z2)), detail: `intended ${round2(house.plotWidth + 1)}m, built ${round2(dist2(s.x1, s.z1, s.x2, s.z2))}m` });
  }

  // Corner/junction plots: front corner within 30 m of any junction.
  if (edge) {
    const corners = [
      { x: edge.midX - edge.tx * (edge.length / 2), z: edge.midZ - edge.tz * (edge.length / 2) },
      { x: edge.midX + edge.tx * (edge.length / 2), z: edge.midZ + edge.tz * (edge.length / 2) }
    ];
    const isCorner = corners.some((c) => nearestJunctionDistance(c.x, c.z) < 30);
    if (isCorner) {
      cornerPlotsTotal += 1;
      if (missingFront.length || missingGate.length || missingParty.length || missingSpine.length) {
        cornerPlotsWithMissing.add(house.id);
      }
    }

    // Front gap: facade plane to front-wall line along facing (design: 15 m).
    const wallMid = { x: edge.midX + house.facing.x * 15, z: edge.midZ + house.facing.z * 15 };
    const frontBuiltSegs = front.filter((s) => s.built);
    if (frontBuiltSegs.length) {
      const seg = frontBuiltSegs[0];
      const segMid = { x: (seg.x1 + seg.x2) / 2 + (frontBuiltSegs[1] ? (frontBuiltSegs[1].x1 + frontBuiltSegs[1].x2) / 2 : (seg.x1 + seg.x2) / 2) / (frontBuiltSegs[1] ? 2 : 1), z: 0 };
      // Use the gate-adjacent front midpoint instead when available: the whole
      // front line is straight by construction, so any built front segment
      // midpoint projected on the facade normal gives the gap.
      const probe = seg;
      const pmx = (probe.x1 + probe.x2) / 2; const pmz = (probe.z1 + probe.z2) / 2;
      const gap = (pmx - edge.midX) * house.facing.x + (pmz - edge.midZ) * house.facing.z;
      frontGaps.push(gap);
      if (Math.abs(gap - 15) > 0.5) {
        addIssue('fence_front_gap_inconsistent', 'major', { houseId: house.id, kind: 'front', x: pmx, z: pmz, metric: round2(gap), detail: `front gap ${round2(gap)}m (design 15m)` });
      }
      void segMid; void wallMid;
    }

    // Party angles + lengths; spine deviation; side gaps to house ring.
    // Built spans only (dropped gap records have no physical wall to measure).
    for (const s of party.filter((x) => x.built)) {
      const len = dist2(s.x1, s.z1, s.x2, s.z2);
      partyLengths.push(len);
      const dx = (s.x2 - s.x1) / (len || 1); const dz = (s.z2 - s.z1) / (len || 1);
      const dot = Math.abs(dx * house.facing.x + dz * house.facing.z);
      const angleDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
      partyAngles.push(angleDeg);
      if (angleDeg > 25) {
        addIssue('fence_party_wall_skewed', 'major', { houseId: house.id, kind: 'party', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(angleDeg), detail: `party wall ${round2(angleDeg)}deg off house axis` });
      } else if (angleDeg > 10) {
        addIssue('fence_party_wall_skewed', 'minor', { houseId: house.id, kind: 'party', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(angleDeg), detail: `party wall ${round2(angleDeg)}deg off house axis` });
      }
      if (len > 80) {
        addIssue('fence_absurdly_long_edge', 'major', { houseId: house.id, kind: 'party', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(len), detail: `party wall ${round2(len)}m` });
      }
      // Side gap: distance from this party line to the house ring.
      let sideGap = Infinity;
      for (let i = 0; i < house.ring.length; i += 1) {
        const p = house.ring[i]; const q = house.ring[(i + 1) % house.ring.length];
        sideGap = Math.min(sideGap, segSegDist(s.x1, s.z1, s.x2, s.z2, p.x, p.z, q.x, q.z));
      }
      sideGaps.push(sideGap);
      const inBand = (sideGap <= 0.35) || (Math.abs(sideGap - 5) <= 0.35);
      if (!inBand) {
        addIssue('fence_side_gap_unexpected', 'minor', { houseId: house.id, kind: 'party', x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(sideGap), detail: `house-to-party gap ${round2(sideGap)}m (design bands 0 / 5m)` });
      }
    }
    for (const s of spine.filter((x) => x.built)) {
      const len = dist2(s.x1, s.z1, s.x2, s.z2);
      spineLenDeviations.push(len - (house.plotWidth + 1));
      const rearMid = { x: edge.midX - house.facing.x * depth, z: edge.midZ - house.facing.z * depth };
      const spineMid = { x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2 };
      const rearGap = (rearMid.x - spineMid.x) * house.facing.x + (rearMid.z - spineMid.z) * house.facing.z;
      rearGaps.push(rearGap);
      if (rearGap < 2) {
        addIssue('fence_spine_too_close', 'major', { houseId: house.id, kind: 'spine', x: spineMid.x, z: spineMid.z, metric: round2(rearGap), detail: `spine ${round2(rearGap)}m behind rear facade` });
      }
    }
  }

  // Enclosure at lot corners: every lot corner (from the Phase 1 lot layer)
  // should have a built fence endpoint (front/party/spine/gate/chamfer)
  // within 0.35 m. Corners closed by a chamfer are intentional corner cuts,
  // so houses with built chamfers are exempt here; their remaining gaps are
  // still counted in the missing-segment records.
  const hasChamfer = segs.some((s) => s.kind === 'chamfer' && s.built);
  const built = segs.filter((s) => s.built);
  const lotPoly = lotsByHouse.get(house.id);
  if (lotPoly && !hasChamfer) {
    for (const corner of lotPoly) {
      let best = Infinity;
      for (const s of built) {
        best = Math.min(best, dist2(corner.x, corner.z, s.x1, s.z1), dist2(corner.x, corner.z, s.x2, s.z2));
      }
      if (best > 0.35 && best !== Infinity) {
        addIssue('fence_enclosure_gap', 'major', { houseId: house.id, kind: 'lot-corner', x: corner.x, z: corner.z, metric: round2(best), detail: `no built fence endpoint within ${round2(best)}m of lot corner` });
      }
    }
  }

  // Self-intersection within this house's built fence. Endpoint touches
  // (corner joins and T-junctions where a party wall lands on the spine
  // line) are intended joins, not crossings: a crossing only counts when
  // the intersection point is >0.06 m from all four endpoints.
  for (let i = 0; i < built.length; i += 1) {
    for (let j = i + 1; j < built.length; j += 1) {
      const a = built[i]; const b = built[j];
      if (!properIntersect(a.x1, a.z1, a.x2, a.z2, b.x1, b.z1, b.x2, b.z2)) continue;
      const d1x = b.x2 - b.x1; const d1z = b.z2 - b.z1;
      const d2x = a.x2 - a.x1; const d2z = a.z2 - a.z1;
      const denom = d1x * d2z - d1z * d2x;
      if (Math.abs(denom) < 1e-12) continue;
      const t = ((a.x1 - b.x1) * d2z - (a.z1 - b.z1) * d2x) / denom;
      const ix = b.x1 + d1x * t; const iz = b.z1 + d1z * t;
      const endDist = Math.min(
        dist2(ix, iz, a.x1, a.z1), dist2(ix, iz, a.x2, a.z2),
        dist2(ix, iz, b.x1, b.z1), dist2(ix, iz, b.x2, b.z2)
      );
      if (endDist <= 0.06) continue;
      fenceSelfIntersect += 1;
      addIssue('fence_self_intersecting', 'major', { houseId: house.id, kind: `${a.kind}/${b.kind}`, x: ix, z: iz, metric: round2(endDist), detail: `${a.kind} crosses ${b.kind} interior (endpoint clearance ${round2(endDist)}m)` });
    }
  }

  // Road clearance + crossing other houses, per built segment.
  for (const s of built) {
    const minClear = segmentMinClearance(s.x1, s.z1, s.x2, s.z2);
    if (minClear < 0) {
      fenceRoadCrossings += 1;
      addIssue('fence_crosses_carriageway', 'critical', { houseId: house.id, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(minClear), detail: `min clearance ${round2(minClear)}m` });
    } else if (minClear < 0.2) {
      fenceTightClearance += 1;
      addIssue('fence_tight_to_carriageway', 'major', { houseId: house.id, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(minClear), detail: `min clearance ${round2(minClear)}m (< 0.2m guard)` });
    } else if (minClear < 0.8) {
      addIssue('fence_tight_to_carriageway', 'minor', { houseId: house.id, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(minClear), detail: `min clearance ${round2(minClear)}m` });
    }
    // Through another house? Require a proper edge crossing, or a midpoint
    // strictly inside the footprint (>0.1 m from its edges). A party wall
    // running flush along a neighbour's side wall (collinear, midpoint on
    // the boundary) is by design and must not flag.
    const segLenForCross = dist2(s.x1, s.z1, s.x2, s.z2);
    if (segLenForCross < 0.3) {
      addIssue('fence_degenerate_segment', 'minor', { houseId: house.id, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round4(segLenForCross), detail: `built ${s.kind} segment only ${round2(segLenForCross)}m long` });
    }
    const mx = (s.x1 + s.x2) / 2; const mz = (s.z1 + s.z2) / 2;
    const candidates = new Set(segHouseGrid.get(`${Math.floor(mx / HOUSE_CELL)}:${Math.floor(mz / HOUSE_CELL)}`) ?? []);
    for (const otherIndex of candidates) {
      const other = houses[otherIndex];
      if (other.id === house.id) continue;
      const ring = other.ring;
      let properCrossings = 0;
      let midEdgeDist = Infinity;
      for (let i = 0; i < ring.length; i += 1) {
        const p = ring[i]; const q = ring[(i + 1) % ring.length];
        if (properIntersect(s.x1, s.z1, s.x2, s.z2, p.x, p.z, q.x, q.z)) properCrossings += 1;
        midEdgeDist = Math.min(midEdgeDist, pointSegDist(mx, mz, p.x, p.z, q.x, q.z));
      }
      const midStrictlyInside = pointInRing(mx, mz, ring) && midEdgeDist > 0.1;
      if (properCrossings > 0 || midStrictlyInside) {
        // Penetration length: ignore sub-5cm corner grazes from clipping tolerance.
        const segLen = dist2(s.x1, s.z1, s.x2, s.z2);
        const steps = Math.max(1, Math.ceil(segLen / 0.25));
        let insideLen = 0;
        for (let k2 = 0; k2 <= steps; k2 += 1) {
          const t = k2 / steps;
          const px = s.x1 + (s.x2 - s.x1) * t; const pz = s.z1 + (s.z2 - s.z1) * t;
          if (!pointInRing(px, pz, ring)) continue;
          let dEdge = Infinity;
          for (let i2 = 0; i2 < ring.length; i2 += 1) {
            dEdge = Math.min(dEdge, pointSegDist(px, pz, ring[i2].x, ring[i2].z, ring[(i2 + 1) % ring.length].x, ring[(i2 + 1) % ring.length].z));
          }
          if (dEdge > 0.05) insideLen += segLen / steps;
        }
        if (insideLen > 0.05) {
          fenceCrossHouse += 1;
          addIssue('fence_crosses_other_house', 'major', { houseId: house.id, otherId: other.id, kind: s.kind, x: mx, z: mz, metric: round2(insideLen), detail: `${s.kind} wall passes through ${other.id} (penetration ${round2(insideLen)}m, properCrossings=${properCrossings}, midInside=${midStrictlyInside})` });
          break;
        }
      }
    }
  }
}

// ---------- OSM footprint hypothesis: overlaps at x1.0 vs x1.4 ----------
const mapData = JSON.parse(await readFile(dataPath, 'utf8'));
function scaleAboutCentroid(points, scale) {
  let ring = points.map(([x, z]) => ({ x, z }));
  if (ring.length > 3) {
    const first = ring[0]; const last = ring[ring.length - 1];
    if (Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.z - last.z) < 1e-9) ring = ring.slice(0, -1);
  }
  const c = ringCentroid(ring);
  return ring.map((p) => ({ x: c.x + (p.x - c.x) * scale, z: c.z + (p.z - c.z) * scale }));
}
function osmOverlapMeasure(scale) {
  const rings = mapData.buildings.map((b) => scaleAboutCentroid(b.points, scale));
  const boxes = rings.map(ringBbox);
  const CELL = 32;
  const grid = new Map();
  rings.forEach((ring, index) => {
    const b = boxes[index];
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
      for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = grid.get(key) ?? [];
        cell.push(index);
        grid.set(key, cell);
      }
    }
  });
  let candidatePairs = 0;
  let overlappingPairs = 0;
  const involved = new Set();
  const examples = [];
  for (let i = 0; i < rings.length; i += 1) {
    const b = boxes[i];
    const seen = new Set();
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
      for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
        for (const j of grid.get(`${cx}:${cz}`) ?? []) {
          if (j <= i || seen.has(j)) continue;
          seen.add(j);
          const ob = boxes[j];
          if (b.minX > ob.maxX || b.maxX < ob.minX || b.minZ > ob.maxZ || b.maxZ < ob.minZ) continue;
          candidatePairs += 1;
          if (polygonsOverlap(rings[i], rings[j])) {
            overlappingPairs += 1;
            involved.add(i); involved.add(j);
            if (examples.length < 25) {
              examples.push({
                a: mapData.buildings[i].id, b: mapData.buildings[j].id,
                bboxOverlapArea: round2(Math.max(0, Math.min(b.maxX, ob.maxX) - Math.max(b.minX, ob.minX)) * Math.max(0, Math.min(b.maxZ, ob.maxZ) - Math.max(b.minZ, ob.minZ)))
              });
            }
          }
        }
      }
    }
  }
  return {
    scale,
    buildings: rings.length,
    candidatePairs,
    overlappingPairs,
    buildingsInvolved: involved.size,
    examples
  };
}
const osmX1 = osmOverlapMeasure(1.0);
const osmX14 = osmOverlapMeasure(1.4);

// ---------- performance baseline (Node-side geometry accounting) ----------
let meshCount = 0;
let instancedMeshCount = 0;
let instanceCount = 0;
let triangles = 0;
let geometryBytes = 0;
city.group.traverse((obj) => {
  if (obj.isMesh) meshCount += 1;
  if (obj.isInstancedMesh) { instancedMeshCount += 1; instanceCount += obj.count; }
  if (obj.isMesh || obj.isInstancedMesh) {
    const geo = obj.geometry;
    if (!geo) return;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const tris = geo.index ? geo.index.count / 3 : pos.count / 3;
    triangles += tris * (obj.isInstancedMesh ? obj.count : 1);
    let bytes = pos.count * pos.itemSize * 4;
    for (const name of ['normal', 'color', 'uv']) {
      const attr = geo.getAttribute(name);
      if (attr) bytes += attr.count * attr.itemSize * 4;
    }
    if (geo.index) bytes += geo.index.count * 4;
    geometryBytes += bytes;
  }
});
const perfBaseline = {
  drawCallsApprox: meshCount + instancedMeshCount,
  meshes: meshCount,
  instancedMeshes: instancedMeshCount,
  instances: instanceCount,
  triangles: Math.round(triangles),
  colliders: city.colliders.length,
  geometryBytesApprox: Math.round(geometryBytes),
  note: 'Static geometry accounting in Node. Device frame time/memory are Phase 4 measurements.'
};

// ---------- Phase 0b: cross-layer overlaps (every other building-like layer) ----------
function rectPolyFromCollider(c) {
  if (c.obb) {
    const { cx, cz, hx, hz, ux, uz } = c.obb;
    const px = -uz; const pz = ux;
    return [
      { x: cx - ux * hx - px * hz, z: cz - uz * hx - pz * hz },
      { x: cx + ux * hx - px * hz, z: cz + uz * hx - pz * hz },
      { x: cx + ux * hx + px * hz, z: cz + uz * hx + pz * hz },
      { x: cx - ux * hx + px * hz, z: cz - uz * hx + pz * hz }
    ];
  }
  return [
    { x: c.minX, z: c.minZ }, { x: c.maxX, z: c.minZ },
    { x: c.maxX, z: c.maxZ }, { x: c.minX, z: c.maxZ }
  ];
}
const hotelLayers = city.group.userData.sabonGariHotelLayers ?? [];
const allSites = city.group.userData.sabonGariSites ?? [];
const hotelPolys = [];
for (const layer of hotelLayers) {
  for (const c of layer.colliders) {
    if ((c.maxY ?? 0) > 4) hotelPolys.push({ siteId: layer.siteId, poly: rectPolyFromCollider(c) });
  }
}
// Houses vs hotel footprints.
const crossLayer = {
  sitesTotal: allSites.length,
  hotelsRendered: hotelLayers.length,
  landmarks: (city.landmarks ?? []).length,
  properties: (city.properties ?? []).length,
  hotelFootprintPolys: hotelPolys.length,
  housesVsHotels: 0,
  housesVsHotelCompoundBoundsAabb: 0,
  fenceVsOwnHouse: 0,
  fenceVsHotels: 0,
  bySite: {}
};
for (const layer of hotelLayers) crossLayer.bySite[layer.siteId] = { houseOverlaps: 0, fenceCrossings: 0, examples: [] };
{
  const grid = new Map();
  const CELL = 32;
  hotelPolys.forEach((entry, index) => {
    const b = ringBbox(entry.poly);
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
      for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = grid.get(key) ?? [];
        cell.push(index);
        grid.set(key, cell);
      }
    }
  });
  houses.forEach((house) => {
    const b = ringBbox(house.ring);
    const seen = new Set();
    for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
      for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
        for (const index of grid.get(`${cx}:${cz}`) ?? []) {
          if (seen.has(index)) continue;
          seen.add(index);
          const entry = hotelPolys[index];
          if (polygonsOverlap(house.ring, entry.poly)) {
            crossLayer.housesVsHotels += 1;
            crossLayer.bySite[entry.siteId].houseOverlaps += 1;
            if (crossLayer.bySite[entry.siteId].examples.length < 5) crossLayer.bySite[entry.siteId].examples.push(house.id);
            const c = ringCentroid(house.ring);
            addIssue('house_overlaps_hotel', 'critical', { houseId: house.id, otherId: entry.siteId, x: c.x, z: c.z, metric: 1, detail: `generated house overlaps rendered footprint of ${entry.siteId}` });
          }
        }
      }
    }
  });
}
// Conservative upper bound: houses vs hotel COMPOUND bounds (AABB incl.
// forecourt/fence extent). AABB corners of rotated compounds overstate the
// true footprint, so hits here need the exact polygon check above to confirm.
for (const house of houses) {
  const b = ringBbox(house.ring);
  for (const layer of hotelLayers) {
    const hb = layer.bounds;
    if (b.minX <= hb.maxX && b.maxX >= hb.minX && b.minZ <= hb.maxZ && b.maxZ >= hb.minZ) {
      crossLayer.housesVsHotelCompoundBoundsAabb += 1;
      const c = ringCentroid(house.ring);
      addIssue('house_inside_hotel_compound_bounds', 'info', { houseId: house.id, otherId: layer.siteId, x: c.x, z: c.z, metric: 1, detail: `house bbox intersects ${layer.siteId} compound AABB (conservative; exact footprint overlap checked separately)` });
    }
  }
}
// Fence segments vs own house and vs hotel footprints (strict interior samples).
function strictInsideLength(x1, z1, x2, z2, ring) {
  const len = dist2(x1, z1, x2, z2);
  const steps = Math.max(1, Math.ceil(len / 0.5));
  let inside = 0;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t; const z = z1 + (z2 - z1) * t;
    if (!pointInRing(x, z, ring)) continue;
    let edgeDist = Infinity;
    for (let k = 0; k < ring.length; k += 1) {
      edgeDist = Math.min(edgeDist, pointSegDist(x, z, ring[k].x, ring[k].z, ring[(k + 1) % ring.length].x, ring[(k + 1) % ring.length].z));
    }
    if (edgeDist > 0.05) inside += len / steps;
  }
  return inside;
}
for (const house of houses) {
  const own = house.ring;
  for (const s of segmentsByHouse.get(house.id) ?? []) {
    if (!s.built) continue;
    const ownInside = strictInsideLength(s.x1, s.z1, s.x2, s.z2, own);
    if (ownInside > 0.5) {
      crossLayer.fenceVsOwnHouse += 1;
      addIssue('fence_crosses_own_house', 'major', { houseId: house.id, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(ownInside), detail: `${s.kind} wall runs ${round2(ownInside)}m through its own house` });
    }
    const sb = { minX: Math.min(s.x1, s.x2), maxX: Math.max(s.x1, s.x2), minZ: Math.min(s.z1, s.z2), maxZ: Math.max(s.z1, s.z2) };
    for (const entry of hotelPolys) {
      const hb = ringBbox(entry.poly);
      if (sb.maxX < hb.minX || sb.minX > hb.maxX || sb.maxZ < hb.minZ || sb.minZ > hb.maxZ) continue;
      const inside = strictInsideLength(s.x1, s.z1, s.x2, s.z2, entry.poly);
      if (inside > 0.5) {
        crossLayer.fenceVsHotels += 1;
        crossLayer.bySite[entry.siteId].fenceCrossings += 1;
        addIssue('fence_crosses_hotel', 'critical', { houseId: house.id, otherId: entry.siteId, kind: s.kind, x: (s.x1 + s.x2) / 2, z: (s.z1 + s.z2) / 2, metric: round2(inside), detail: `${s.kind} wall runs ${round2(inside)}m through ${entry.siteId}` });
      }
    }
  }
}
const roadLinesAfterRepair = getSabonGariRoadLines().length;
const roadsVerdict = {
  osmRoadWays: mapData.roads.length,
  roadLinesAfterCanonicalRepair: roadLinesAfterRepair,
  networkEdges: network.edges.length,
  verdict: 'Road centrelines are real OpenStreetMap ways (way/ ids preserved in sabon-gari.json, imported from the OSM API for the Sabon Gari bbox). Widths are game-assigned (Google-measured hierarchy in the importer, not OSM width tags), names are OSM names with canonical overrides (e.g. Court Road corridor renamed by geometry), and SabonGariMap adds junction-repair snaps/connectors so the graph is fully driveable. Accurate public wording: "road layout follows real OpenStreetMap centrelines with game-tuned widths and connection repairs"; houses themselves are procedural, not real footprints.'
};

// ---------- assemble summary ----------
const byType = new Map();
for (const issue of issues) {
  const entry = byType.get(issue.type) ?? { type: issue.type, severity: issue.severity, count: 0, examples: [] };
  entry.count += 1;
  if (entry.examples.length < 8) {
    entry.examples.push(issue.houseId ? `${issue.houseId}${issue.otherId ? ` <> ${issue.otherId}` : ''}` : '(none)');
  }
  byType.set(issue.type, entry);
}
const severityWeight = { critical: 100, major: 50, minor: 10, info: 1 };
const worst50 = [...issues]
  .sort((a, b) => (severityWeight[b.severity] - severityWeight[a.severity])
    || (Math.abs(b.metric ?? 0) - Math.abs(a.metric ?? 0))
    || String(a.type).localeCompare(String(b.type))
    || String(a.houseId ?? '').localeCompare(String(b.houseId ?? '')))
  .slice(0, 50)
  .map((i) => ({
    type: i.type, severity: i.severity, houseId: i.houseId ?? null, otherId: i.otherId ?? null,
    kind: i.kind ?? null, x: i.x !== undefined ? round2(i.x) : null, z: i.z !== undefined ? round2(i.z) : null,
    metric: i.metric ?? null, detail: i.detail
  }));

const droppedLengthByKind = {};
for (const i of issues) {
  const mm = i.type.match(/^fence_missing_(.+)$/);
  if (mm) droppedLengthByKind[mm[1]] = round2((droppedLengthByKind[mm[1]] ?? 0) + (i.metric ?? 0));
}
const chamferHouses = new Set();
for (const [id, list] of segmentsByHouse) {
  if (list.some((s) => s.kind === 'chamfer' && s.built)) chamferHouses.add(id);
}

const summary = {
  scope: 'Phase 0 audit of playable Sabon Gari houses/fences + raw OSM footprint scale hypothesis. No data changed.',
  assumptions: [
    'Playable houses are the procedural rectangles from generateSabonGariHouses (18k scale), NOT the raw OSM footprints in sabon-gari.json, which are validated but never rendered in SabonGariCity. The x1.4 hypothesis is therefore measured on the raw OSM data set.',
    'Fence truth = segments recorded by buildCompoundWalls during createSabonGariCity (front/gate/party/spine with built/dropped/shrunk state), not a re-derivation.',
    'Design bands: front gap 15m (FRONT_YARD_METRES), house-to-party gaps 0m (flush side) or 5m (parking strip side) by construction; party walls parallel to house facing; spine at backyard depth >=7m behind rear facade (paired midline may increase it).',
    'Corner plot = any front-facade corner within 30m of a road-network junction.',
    'OSM overlap = proper edge crossing or one ring vertex inside the other (closed-ring duplicate last point removed before centroid).',
    'Severity: critical = geometry in a carriageway/another building; major = missing enclosure or >0.35m enclosure gap / >25deg skew / tight <0.2m; minor = shrunk spine, 10-25deg skew, unexpected side gap, <0.8m clearance; info = documented by-design conditions.',
    'Spine segments are attributed to both pair members and deduped per house by endpoints before counting; raw recorded segment total includes the shared-spine double attribution.',
  ],
  totals: {
    houses: houses.length,
    fenceSegmentsRecorded: allSegments.length,
    roads: network.edges.length,
    junctions: junctions.length,
    osmBuildings: mapData.buildings.length,
    osmRoads: mapData.roads.length
  },
  houses: {
    overlapCounts,
    overlapExamples,
    minNeighbourRingDistance: minNeighbourDistance === Infinity ? null : round4(minNeighbourDistance),
    minRoadClearance: round4(minHouseRoadClearance),
    housesWithRoadClearanceBelow1_3m: housesClearanceLt13,
    edgeLengthStats: stats(houseEdges)
  },
  fences: {
    byKind: fenceKindStats,
    housesWithMissing: {
      front: housesWithMissing.front.size,
      gate: housesWithMissing.gate.size,
      party: housesWithMissing.party.size,
      spine: housesWithMissing.spine.size,
      any: housesWithMissing.any.size
    },
    frontGapStats: stats(frontGaps),
    rearGapStats: stats(rearGaps),
    sideGapStats: stats(sideGaps),
    partyAngleDegStats: stats(partyAngles),
    partyLengthStats: stats(partyLengths),
    spineLengthDeviationStats: stats(spineLenDeviations),
    roadCrossings: fenceRoadCrossings,
    tightToCarriagewayGuard: fenceTightClearance,
    crossesOtherHouse: fenceCrossHouse,
    selfIntersectingPairs: fenceSelfIntersect,
    cornerPlots: { total: cornerPlotsTotal, withAnyMissingSegment: cornerPlotsWithMissing.size },
    droppedLengthByKind,
    housesWithBuiltChamfer: chamferHouses.size
  },
  osmHypothesis: {
    x1_0: osmX1,
    x1_4: osmX14,
    verdict: osmX14.overlappingPairs > osmX1.overlappingPairs
      ? `CONFIRMED on raw OSM data: scaling x1.4 about each centroid creates ${osmX14.overlappingPairs - osmX1.overlappingPairs} additional overlapping pairs vs x1.0 (${osmX14.overlappingPairs} vs ${osmX1.overlappingPairs}).`
      : `NOT confirmed on raw OSM data: x1.4 overlapping pairs (${osmX14.overlappingPairs}) do not exceed x1.0 (${osmX1.overlappingPairs}).`,
    caveat: 'These OSM footprints are not the playable houses (unused by SabonGariCity today); the x1.4 effect on the live world is legacy history in comments, not current geometry.'
  },
  perfBaseline,
  crossLayer,
  roadsVerdict,
  issuesByType: [...byType.values()].sort((a, b) => b.count - a.count),
  worst50,
  proposedPhase1Fixes: [
    'Missing segments are dropped whole by segmentClearOfRoad; Phase 1 should clip/shorten segments at the clearance boundary (corner cuts) instead of dropping, so enclosures stay closed near junctions.',
    'Spine shrink ladder: keep minimum spine length by shifting the spine toward the houses before shortening; only drop as a last resort and log it.',
    'Party-wall skew: snap spine segment endpoints to the plot centreline grid of BOTH pair members (canonical pair centre already exists for the segment; extend it to party endpoints).',
    'Any house removed/merged in Phase 1 must be listed by id with reason; counts before/after in the Phase 1 report.',
    'If OSM footprints are ever reintroduced, use x1.0 (or per-parcel fit with overlap rejection) — x1.4 measurably creates overlaps in the raw data.'
  ],
  overlays: 'In-game: load with ?audit-fences (green built/clear, amber <0.8m, red crossing, orange dropped, yellow shrunk spine, magenta bbox-overlapping houses).'
};

// ---------- write outputs ----------
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'audit-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

const csvEscape = (v) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvLines = ['type,severity,houseId,otherId,kind,x,z,metric,detail'];
for (const i of issues) {
  csvLines.push([i.type, i.severity, i.houseId, i.otherId, i.kind, i.x !== undefined ? round2(i.x) : '', i.z !== undefined ? round2(i.z) : '', i.metric ?? '', i.detail].map(csvEscape).join(','));
}
await writeFile(path.join(outDir, 'audit-issues.csv'), csvLines.join('\n') + '\n', 'utf8');

const md = [];
md.push('# Phase 0 — Sabon Gari Houses + Fences Audit');
md.push('');
md.push('Deterministic audit of the playable world as built (`createSabonGariCity`) plus the raw OSM footprint scale hypothesis. No game data was changed. Regenerate: `node scripts/audit-houses-fences.mjs`. In-game overlay: load with `?audit-fences`.');
md.push('');
md.push('## Scope and core finding on premises');
md.push('');
md.push(`- Playable houses: **${summary.totals.houses}** procedural rectangles from \`generateSabonGariHouses\` along road centrelines.`);
md.push(`- Fence segments recorded by the builder: **${summary.totals.fenceSegmentsRecorded}**.`);
md.push(`- Raw OSM footprints in \`sabon-gari.json\`: **${summary.totals.osmBuildings}** buildings, **${summary.totals.osmRoads}** roads. These footprints are validated in \`SabonGariMap.ts\` but **never rendered** by \`SabonGariCity\` today; the "scaled x1.4" note in \`NigerianBuildingFactory\` is legacy. The scale hypothesis is therefore tested on the raw OSM set below.`);
md.push('');
md.push('## Houses');
md.push('');
md.push(`- Overlaps: duplicate **${overlapCounts.duplicate}**, nested **${overlapCounts.nested}**, partial **${overlapCounts.partial}**, attached-tight (no overlap, <0.35m) **${overlapCounts.attached_tight}**.`);
md.push(`- Minimum neighbour ring distance: **${summary.houses.minNeighbourRingDistance} m** (generator enforces 1.2 m).`);
md.push(`- Minimum ring road clearance: **${summary.houses.minRoadClearance} m**; houses below the 1.3 m design clearance: **${housesClearanceLt13}**.`);
md.push('');
md.push('## Fences / compounds');
md.push('');
for (const [kind, st] of Object.entries(fenceKindStats)) {
  md.push(`- ${kind}: built **${st.built}**, dropped by road guard **${st.dropped}**, shrunk **${st.shrunk}**.`);
}
md.push(`- Houses with any missing segment: **${housesWithMissing.any.size}** (front ${housesWithMissing.front.size}, gate ${housesWithMissing.gate.size}, party ${housesWithMissing.party.size}, spine ${housesWithMissing.spine.size}).`);
md.push(`- Dropped (clipped-away) length by kind (m): ${JSON.stringify(summary.fences.droppedLengthByKind)}. Houses with a built chamfer corner cut: **${summary.fences.housesWithBuiltChamfer}**.`);
md.push(`- Front gap (design 15 m): ${JSON.stringify(summary.fences.frontGapStats)}`);
md.push(`- Rear gap to spine: ${JSON.stringify(summary.fences.rearGapStats)}`);
md.push(`- House-to-party side gap: ${JSON.stringify(summary.fences.sideGapStats)} (design bands 0 m / 5 m)`);
md.push(`- Party-wall angle off house axis (deg): ${JSON.stringify(summary.fences.partyAngleDegStats)}`);
md.push(`- Party-wall length (m): ${JSON.stringify(summary.fences.partyLengthStats)}`);
md.push(`- Spine length minus (plot+1) (m): ${JSON.stringify(summary.fences.spineLengthDeviationStats)}`);
md.push(`- Built fence entering a carriageway: **${fenceRoadCrossings}**; below the 0.2 m guard: **${fenceTightClearance}**; through another house: **${fenceCrossHouse}**; self-intersecting pairs: **${fenceSelfIntersect}**.`);
md.push(`- Corner plots (front corner <30 m from a junction): **${cornerPlotsTotal}**, of which with any missing segment: **${cornerPlotsWithMissing.size}**. The builder drops whole segments that fail clearance instead of cutting corners — that is the expected mechanism behind corner-plot holes.`);
md.push('');
md.push('## Phase 0b — cross-layer overlaps (all building-like layers)');
md.push('');
md.push(`- Named sites: **${crossLayer.sitesTotal}** (${hotelLayers.map((l) => l.siteId).join(', ')}); rendered hotel/Coolio footprints: **${crossLayer.hotelFootprintPolys}** polys from ${crossLayer.hotelsRendered} layers. Landmarks: **${crossLayer.landmarks}**, buyable properties: **${crossLayer.properties}** (none exist in the Sabon tile today — shops/schools/gatehouses are not separate rendered layers; the only named-site buildings are the hotels + Coolio).`);
md.push(`- Generated houses overlapping a rendered hotel footprint: **${crossLayer.housesVsHotels}**. Houses whose bbox touches a hotel compound AABB (conservative upper bound incl. forecourt): **${crossLayer.housesVsHotelCompoundBoundsAabb}** — see issues of type house_inside_hotel_compound_bounds; exact footprint overlaps are the critical count above.`);
md.push(`- Fence segments running through their **own** house (>0.5 m strict interior): **${crossLayer.fenceVsOwnHouse}**. Through a hotel footprint: **${crossLayer.fenceVsHotels}**.`);
for (const [siteId, st] of Object.entries(crossLayer.bySite)) {
  if (st.houseOverlaps || st.fenceCrossings) md.push(`  - ${siteId}: houseOverlaps=${st.houseOverlaps} fenceCrossings=${st.fenceCrossings} examples=${st.examples.join(', ')}`);
}
md.push(`- Fixture layers (compound tree trunks, street-light poles, house-number plates) are colliders/fixtures, not buildings; plates sit on facades by design. Tree/light placement is road-clearance-checked in the builder but not attributed per house in the record; no building-scale overlap is possible from them.`);
md.push('');
md.push('## Are the roads real OSM?');
md.push('');
md.push(`- ${roadsVerdict.verdict} (OSM ways ${roadsVerdict.osmRoadWays}, lines after canonical repair ${roadsVerdict.roadLinesAfterCanonicalRepair}, network edges ${roadsVerdict.networkEdges}.)`);
md.push('');
md.push('## OSM scale hypothesis (x1.0 vs x1.4 about each centroid)');
md.push('');
md.push(`- x1.0: ${osmX1.overlappingPairs} overlapping pairs (${osmX1.buildingsInvolved} buildings involved) of ${osmX1.candidatePairs} bbox-candidate pairs.`);
md.push(`- x1.4: ${osmX14.overlappingPairs} overlapping pairs (${osmX14.buildingsInvolved} buildings involved) of ${osmX14.candidatePairs} bbox-candidate pairs.`);
md.push(`- **Verdict: ${summary.osmHypothesis.verdict}**`);
md.push('');
md.push('## Performance baseline (Phase 4 before-numbers, Node accounting)');
md.push('');
md.push(`- Draw calls approx **${perfBaseline.drawCallsApprox}** (meshes ${perfBaseline.meshes} + instanced ${perfBaseline.instancedMeshes}), instances **${perfBaseline.instances}**, triangles **${perfBaseline.triangles}**, colliders **${perfBaseline.colliders}**, geometry bytes approx **${perfBaseline.geometryBytesApprox}**. Device frame time/memory to be measured in Phase 4.`);
md.push('');
md.push('## Issues by type');
md.push('');
md.push('| type | severity | count | examples |');
md.push('|---|---|---|---|');
for (const e of summary.issuesByType) {
  md.push(`| ${e.type} | ${e.severity} | ${e.count} | ${e.examples.join('; ')} |`);
}
md.push('');
md.push('## 50 worst cases');
md.push('');
md.push('| # | type | severity | house | other | kind | metric | detail |');
md.push('|---|---|---|---|---|---|---|---|');
worst50.forEach((w, i) => {
  md.push(`| ${i + 1} | ${w.type} | ${w.severity} | ${w.houseId ?? ''} | ${w.otherId ?? ''} | ${w.kind ?? ''} | ${w.metric ?? ''} | ${w.detail} |`);
});
md.push('');
md.push('## Proposed Phase 1 fixes (not yet applied)');
md.push('');
for (const fix of summary.proposedPhase1Fixes) md.push(`- ${fix}`);
md.push('');
md.push('## Assumptions');
md.push('');
for (const a of summary.assumptions) md.push(`- ${a}`);
md.push('');
await writeFile(path.join(outDir, 'audit-summary.md'), md.join('\n') + '\n', 'utf8');

console.log(`houses=${houses.length} segments=${allSegments.length} issues=${issues.length}`);
console.log(`osm x1.0 overlaps=${osmX1.overlappingPairs} x1.4 overlaps=${osmX14.overlappingPairs}`);
console.log(`wrote ${outDir}`);
