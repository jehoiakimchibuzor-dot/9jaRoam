/**
 * Phase 1 land-use layer: roads, reserved sites (hotels/Coolio), house lots
 * (from the builder's lot polygons), then vacant land parcels.
 *
 * Vacant land is computed on a 10 m grid over the tile: a cell is vacant
 * when its centre is outside every lot polygon (+1 m), at least 2 m clear
 * of every carriageway, and outside every hotel compound bound (+5 m).
 * Connected vacant cells (4-neighbourhood) form parcels. Phase 3 draws
 * vegetation/football fields from these parcels; Phase 2 draws hotel
 * compounds/parking from the reserved sites + lots in the runtime city
 * (group.userData.sabonGariLots / sabonGariHotelLayers / sabonGariNetwork).
 *
 * Deterministic. Run: node scripts/build-landuse.mjs
 * Outputs: reports/phase1/landuse-summary.json, vacant-parcels.csv
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createSabonGariCity } from '../src/game/world/SabonGariCity.ts';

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
    createElement: (tag) => (tag === 'canvas' ? { width: 0, height: 0, getContext: () => context } : {})
  };
}

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'reports', 'phase1');
const city = createSabonGariCity();
const network = city.group.userData.sabonGariNetwork;
const lots = city.group.userData.sabonGariLots ?? [];
const hotelLayers = city.group.userData.sabonGariHotelLayers ?? [];
const bounds = { minX: city.worldMinX, maxX: city.worldMaxX, minZ: city.worldMinZ, maxZ: city.worldMaxZ };

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]; const b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}
function pointSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax; const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}
const ringBbox = (ring) => ({
  minX: Math.min(...ring.map((p) => p.x)), maxX: Math.max(...ring.map((p) => p.x)),
  minZ: Math.min(...ring.map((p) => p.z)), maxZ: Math.max(...ring.map((p) => p.z))
});

// Spatial indexes.
const LOT_CELL = 50;
const lotGrid = new Map();
for (const lot of lots) {
  const b = ringBbox(lot.polygon);
  for (let cx = Math.floor((b.minX - 1) / LOT_CELL); cx <= Math.floor((b.maxX + 1) / LOT_CELL); cx += 1) {
    for (let cz = Math.floor((b.minZ - 1) / LOT_CELL); cz <= Math.floor((b.maxZ + 1) / LOT_CELL); cz += 1) {
      const key = `${cx}:${cz}`;
      const cell = lotGrid.get(key) ?? [];
      cell.push(lot);
      lotGrid.set(key, cell);
    }
  }
}
const ROAD_CELL = 25;
const roadGrid = new Map();
for (const edge of network.edges) {
  const inflate = edge.halfWidth + 3;
  const minX = Math.min(edge.ax, edge.bx) - inflate;
  const maxX = Math.max(edge.ax, edge.bx) + inflate;
  const minZ = Math.min(edge.az, edge.bz) - inflate;
  const maxZ = Math.max(edge.az, edge.bz) + inflate;
  for (let cx = Math.floor(minX / ROAD_CELL); cx <= Math.floor(maxX / ROAD_CELL); cx += 1) {
    for (let cz = Math.floor(minZ / ROAD_CELL); cz <= Math.floor(maxZ / ROAD_CELL); cz += 1) {
      const key = `${cx}:${cz}`;
      const cell = roadGrid.get(key) ?? [];
      cell.push(edge);
      roadGrid.set(key, cell);
    }
  }
}
function inLot(x, z) {
  for (const lot of lotGrid.get(`${Math.floor(x / LOT_CELL)}:${Math.floor(z / LOT_CELL)}`) ?? []) {
    if (pointInRing(x, z, lot.polygon)) return true;
  }
  return false;
}
function nearRoad(x, z) {
  for (const edge of roadGrid.get(`${Math.floor(x / ROAD_CELL)}:${Math.floor(z / ROAD_CELL)}`) ?? []) {
    if (pointSegDist(x, z, edge.ax, edge.az, edge.bx, edge.bz) - edge.halfWidth < 2) return true;
  }
  return false;
}
function inHotelCompound(x, z) {
  for (const layer of hotelLayers) {
    const b = layer.bounds;
    if (x >= b.minX - 5 && x <= b.maxX + 5 && z >= b.minZ - 5 && z <= b.maxZ + 5) return true;
  }
  return false;
}

const CELL_M = 10;
const cols = Math.ceil((bounds.maxX - bounds.minX) / CELL_M);
const rows = Math.ceil((bounds.maxZ - bounds.minZ) / CELL_M);
const vacant = new Uint8Array(cols * rows);
let vacantCells = 0;
for (let r = 0; r < rows; r += 1) {
  const z = bounds.minZ + (r + 0.5) * CELL_M;
  for (let c = 0; c < cols; c += 1) {
    const x = bounds.minX + (c + 0.5) * CELL_M;
    if (inLot(x, z) || nearRoad(x, z) || inHotelCompound(x, z)) continue;
    vacant[r * cols + c] = 1;
    vacantCells += 1;
  }
}
// Connected components (iterative flood fill, deterministic order).
const seen = new Uint8Array(cols * rows);
const parcels = [];
const stack = [];
for (let start = 0; start < vacant.length; start += 1) {
  if (!vacant[start] || seen[start]) continue;
  let cells = 0;
  let sumX = 0; let sumZ = 0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  stack.length = 0;
  stack.push(start);
  seen[start] = 1;
  while (stack.length) {
    const idx = stack.pop();
    const cx = idx % cols;
    const cz = Math.floor(idx / cols);
    const x = bounds.minX + (cx + 0.5) * CELL_M;
    const z = bounds.minZ + (cz + 0.5) * CELL_M;
    cells += 1;
    sumX += x; sumZ += z;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    const neighbours = [idx - 1, idx + 1, idx - cols, idx + cols];
    for (const n of neighbours) {
      if (n < 0 || n >= vacant.length || seen[n] || !vacant[n]) continue;
      const ncx = n % cols;
      if (Math.abs(ncx - cx) > 1) continue;
      seen[n] = 1;
      stack.push(n);
    }
  }
  const areaM2 = cells * CELL_M * CELL_M;
  parcels.push({
    id: `parcel-${parcels.length}`,
    cells,
    areaM2,
    centroidX: Math.round((sumX / cells) * 10) / 10,
    centroidZ: Math.round((sumZ / cells) * 10) / 10,
    bbox: { minX, maxX, minZ, maxZ },
    bboxWidthM: Math.round((maxX - minX + CELL_M) * 10) / 10,
    bboxDepthM: Math.round((maxZ - minZ + CELL_M) * 10) / 10,
    footballCandidate: (maxX - minX + CELL_M >= 40) && (maxZ - minZ + CELL_M >= 40)
  });
}
parcels.sort((a, b) => b.areaM2 - a.areaM2);
parcels.forEach((p, i) => { p.id = `parcel-${i}`; });

const summary = {
  scope: 'Phase 1 land-use layer: roads (network edges), reserved sites (hotels/Coolio compounds), house lots (builder lot polygons), vacant parcels (10m grid). Phase 2 reads reserved sites + lots; Phase 3 reads vacant parcels.',
  cellM: CELL_M,
  tileBounds: bounds,
  roads: { edges: network.edges.length, junctions: network.junctions.length },
  reservedSites: hotelLayers.map((l) => ({ siteId: l.siteId, kind: l.kind, label: l.label, bounds: l.bounds })),
  footballFieldsReserved: [],
  lots: { count: lots.length, totalAreaM2: Math.round(lots.reduce((s, lot) => {
    let sum = 0;
    const p = lot.polygon;
    for (let i = 0; i < p.length; i += 1) {
      const a = p[i]; const b = p[(i + 1) % p.length];
      sum += a.x * b.z - b.x * a.z;
    }
    return s + Math.abs(sum / 2);
  }, 0)) },
  vacant: {
    cells: vacantCells,
    areaM2: vacantCells * CELL_M * CELL_M,
    parcels: parcels.length,
    parcelsOver500m2: parcels.filter((p) => p.areaM2 >= 500).length,
    footballCandidates: parcels.filter((p) => p.footballCandidate).length,
    largest: parcels.slice(0, 25)
  }
};

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'landuse-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
const csv = ['id,cells,areaM2,centroidX,centroidZ,minX,maxX,minZ,maxZ,bboxWidthM,bboxDepthM,footballCandidate'];
for (const p of parcels) {
  if (p.areaM2 < 500) continue;
  csv.push([p.id, p.cells, p.areaM2, p.centroidX, p.centroidZ, p.bbox.minX, p.bbox.maxX, p.bbox.minZ, p.bbox.maxZ, p.bboxWidthM, p.bboxDepthM, p.footballCandidate].join(','));
}
await writeFile(path.join(outDir, 'vacant-parcels.csv'), csv.join('\n') + '\n', 'utf8');
console.log(`lots=${lots.length} vacantCells=${vacantCells} parcels=${parcels.length} footballCandidates=${summary.vacant.footballCandidates}`);
console.log(`wrote ${outDir}`);
