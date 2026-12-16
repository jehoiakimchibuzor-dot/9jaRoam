import rawData from './data/sabon-gari.json' with { type: 'json' };
import { buildRoadNetworkFromLines, type RoadNetwork } from './RoadNetwork.ts';

export interface SabonGariRoad {
  readonly id: string;
  readonly name: string | null;
  readonly highway: string;
  readonly halfWidth: number;
  readonly oneway: string | null;
  readonly points: readonly (readonly [number, number])[];
}

export interface SabonGariBuilding {
  readonly id: string;
  readonly kind: string;
  readonly points: readonly (readonly [number, number])[];
}

export interface SabonGariMapData {
  readonly source: 'OpenStreetMap';
  readonly license: 'ODbL-1.0';
  readonly attribution: string;
  readonly sourceUrl: string;
  readonly bounds: {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
  };
  readonly origin: { readonly lat: number; readonly lon: number };
  readonly roads: readonly SabonGariRoad[];
  readonly buildings: readonly SabonGariBuilding[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPoint(value: unknown): value is readonly [number, number] {
  return Array.isArray(value) &&
    value.length === 2 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]);
}

function isSabonGariMapData(value: unknown): value is SabonGariMapData {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.source !== 'OpenStreetMap' ||
    candidate.license !== 'ODbL-1.0' ||
    candidate.attribution !== '© OpenStreetMap contributors' ||
    typeof candidate.sourceUrl !== 'string' ||
    typeof candidate.bounds !== 'object' ||
    candidate.bounds === null ||
    typeof candidate.origin !== 'object' ||
    candidate.origin === null ||
    !Array.isArray(candidate.roads) ||
    !Array.isArray(candidate.buildings)
  ) return false;

  const bounds = candidate.bounds as Record<string, unknown>;
  const origin = candidate.origin as Record<string, unknown>;
  return ['minX', 'maxX', 'minZ', 'maxZ'].every((key) => isFiniteNumber(bounds[key])) &&
    isFiniteNumber(origin.lat) &&
    isFiniteNumber(origin.lon) &&
    candidate.roads.every((road) => {
      if (typeof road !== 'object' || road === null) return false;
      const item = road as Record<string, unknown>;
      return typeof item.id === 'string' &&
        (typeof item.name === 'string' || item.name === null) &&
        typeof item.highway === 'string' &&
        isFiniteNumber(item.halfWidth) &&
        (typeof item.oneway === 'string' || item.oneway === null) &&
        Array.isArray(item.points) &&
        item.points.length >= 2 &&
        item.points.every(isPoint);
    }) &&
    candidate.buildings.every((building) => {
      if (typeof building !== 'object' || building === null) return false;
      const item = building as Record<string, unknown>;
      return typeof item.id === 'string' &&
        typeof item.kind === 'string' &&
        Array.isArray(item.points) &&
        item.points.length >= 3 &&
        item.points.every(isPoint);
    });
}

const mapData: unknown = rawData;

if (!isSabonGariMapData(mapData)) {
  throw new Error('Invalid Sabon Gari OpenStreetMap dataset');
}

export const SABON_GARI_MAP: SabonGariMapData = mapData;

export function projectSabonGariCoordinate(lat: number, lon: number): readonly [number, number] {
  const x = (lon - SABON_GARI_MAP.origin.lon) *
    111320 * Math.cos(SABON_GARI_MAP.origin.lat * Math.PI / 180);
  const z = (SABON_GARI_MAP.origin.lat - lat) * 110574;
  return [x, z];
}

let cachedLines: ReturnType<typeof repairRoadConnections> | null = null;
let cachedNetwork: RoadNetwork | null = null;

export function createSabonGariRoadNetwork(): RoadNetwork {
  cachedNetwork ??= buildRoadNetworkFromLines(getSabonGariRoadLines());
  return cachedNetwork;
}

/** Road centrelines after junction repair — the same lines the network is built from. */
export function getSabonGariRoadLines() {
  if (!cachedLines) {
    cachedLines = repairRoadConnections(SABON_GARI_MAP.roads);
    assignStreetNames(cachedLines);
    // Road names/widths are canonical in the dataset (see canonicalizeRoads
    // in the importer): the Court Road corridor rename, Balat Hughes width
    // and duplicate-carriageway drop all live there, not at runtime.
  }
  return cachedLines;
}

type NamedLine = {
  id: string;
  highway: string;
  halfWidth: number;
  name: string | null;
  oneway: string | null;
  points: RoadPoint[];
};

/**
 * Give every street a usable name for signage/navigation. OSM leaves many
 * inner streets unnamed; fragments of a named street inherit its name along
 * collinear continuations, and genuinely unnamed streets receive sequential
 * numbered names (Street 1, 2, …) ordered north→south so players can orient.
 */
function assignStreetNames(lines: NamedLine[]): void {
  interface EndInfo { lineIndex: number; end: 0 | 1; x: number; z: number; tx: number; tz: number }
  const endsOf = (line: NamedLine): EndInfo[] => {
    const pts = line.points;
    const first = pts[0];
    const last = pts[pts.length - 1];
    const dirAt = (ax: number, az: number, bx: number, bz: number) => {
      const len = Math.hypot(bx - ax, bz - az) || 1;
      return { tx: (bx - ax) / len, tz: (bz - az) / len };
    };
    const startDir = dirAt(first[0], first[1], pts[1][0], pts[1][1]);
    const endDir = dirAt(pts[pts.length - 2][0], pts[pts.length - 2][1], last[0], last[1]);
    return [
      { lineIndex: -1, end: 0, x: first[0], z: first[1], tx: startDir.tx, tz: startDir.tz },
      { lineIndex: 1, end: 1, x: last[0], z: last[1], tx: endDir.tx, tz: endDir.tz }
    ] as EndInfo[];
  };
  const allEnds: EndInfo[] = [];
  lines.forEach((line, lineIndex) => {
    for (const end of endsOf(line)) {
      end.lineIndex = lineIndex;
      allEnds.push(end);
    }
  });
  const collinear = (a: EndInfo, b: EndInfo): boolean =>
    Math.abs(a.tx * b.tx + a.tz * b.tz) > 0.8;

  // 1) Propagate real names along collinear continuations through junctions.
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const end of allEnds) {
      const line = lines[end.lineIndex];
      if (line.name) continue;
      for (const other of allEnds) {
        if (other.lineIndex === end.lineIndex) continue;
        const otherName = lines[other.lineIndex].name;
        if (!otherName) continue;
        if (Math.hypot(end.x - other.x, end.z - other.z) <= 25 && collinear(end, other)) {
          line.name = otherName;
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }

  // 2) Cluster the still-unnamed lines into physical streets (collinear
  //    endpoint joins), then number the clusters north→south.
  const unnamed = new Set(lines.map((_, index) => index).filter((index) => !lines[index].name));
  const clusters: number[][] = [];
  const seen = new Set<number>();
  const unnamedEnds = allEnds.filter((end) => unnamed.has(end.lineIndex));
  for (const start of unnamed) {
    if (seen.has(start)) continue;
    const cluster: number[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const current = queue.pop()!;
      cluster.push(current);
      for (const end of unnamedEnds.filter((candidate) => candidate.lineIndex === current)) {
        for (const other of unnamedEnds) {
          if (seen.has(other.lineIndex)) continue;
          if (Math.hypot(end.x - other.x, end.z - other.z) <= 25 && collinear(end, other)) {
            seen.add(other.lineIndex);
            queue.push(other.lineIndex);
          }
        }
      }
    }
    clusters.push(cluster);
  }
  const centroidOf = (cluster: number[]): { x: number; z: number } => {
    let x = 0;
    let z = 0;
    let count = 0;
    for (const index of cluster) {
      for (const point of lines[index].points) {
        x += point[0];
        z += point[1];
        count += 1;
      }
    }
    return { x: x / count, z: z / count };
  };
  clusters.sort((a, b) => {
    const ca = centroidOf(a);
    const cb = centroidOf(b);
    // z increases southward in world space, so ascending z = north → south.
    return ca.z - cb.z || ca.x - cb.x;
  });
  clusters.forEach((cluster, index) => {
    for (const lineIndex of cluster) lines[lineIndex].name = `Street ${index + 1}`;
  });
}

type RoadPoint = readonly [number, number];

/**
 * OSM ways that meet at a T-junction often end *on* a through road without
 * sharing one of its nodes, so the canonical graph built from raw points
 * fragments into islands even though the tarmac touches. Snap each line
 * endpoint that lands within a few metres of another road onto that segment
 * (splitting it there), and merge endpoints that nearly coincide. Geometry
 * moves by at most the snap distance; the map structure is unchanged.
 */
function repairRoadConnections(
  roads: readonly { id: string; name: string | null; highway: string; halfWidth: number; oneway: string | null; points: readonly RoadPoint[] }[]
): NamedLine[] {
  const lines: NamedLine[] = roads.map((road) => ({
    id: road.id,
    name: road.name ?? null,
    highway: road.highway,
    halfWidth: road.halfWidth,
    oneway: road.oneway ?? null,
    points: road.points.map((point): RoadPoint => [point[0], point[1]])
  }));

  const pointToSegmentDistanceLocal = (
    px: number, pz: number, ax: number, az: number, bx: number, bz: number
  ): number => {
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  };

  // Collapse near-duplicate consecutive points (micro-segments from the
  // importer simplifier) only where removing the point moves the polyline
  // by less than 0.3 m — geometry-preserving cleanup of 1 m stub edges.
  // Points shared with another line (junction nodes) are never removed.
  const sharedPointKeys = new Set<string>();
  {
    const counts = new Map<string, number>();
    for (const line of lines) {
      for (const p of line.points) {
        const key = `${Math.round(p[0] * 2)}:${Math.round(p[1] * 2)}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const [key, n] of counts) if (n > 1) sharedPointKeys.add(key);
  }
  for (const line of lines) {
    if (line.points.length < 3) continue;
    const kept: RoadPoint[] = [line.points[0]];
    for (let i = 1; i < line.points.length - 1; i += 1) {
      const prev = kept[kept.length - 1];
      const cur = line.points[i];
      const next = line.points[i + 1];
      const distPrev = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      if (distPrev >= 1.5) {
        kept.push(cur);
        continue;
      }
      const deviation = pointToSegmentDistanceLocal(cur[0], cur[1], prev[0], prev[1], next[0], next[1]);
      const shared = sharedPointKeys.has(`${Math.round(cur[0] * 2)}:${Math.round(cur[1] * 2)}`);
      if (deviation >= 0.3 || shared) kept.push(cur);
    }
    kept.push(line.points[line.points.length - 1]);
    line.points = kept;
  }

  const projectOnSegment = (
    px: number, pz: number, ax: number, az: number, bx: number, bz: number
  ): { x: number; z: number; t: number; distance: number } => {
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
    const x = ax + dx * t;
    const z = az + dz * t;
    return { x, z, t, distance: Math.hypot(px - x, pz - z) };
  };

  // Endpoint → segment snaps (T-junctions) in distance tiers with
  // orientation and crossing guards, so genuine missing junctions are
  // repaired without ever bridging across another carriageway (e.g. to the
  // far side of Airport Road's dual carriageway) or merging parallel roads.
  const CELL = 25;
  const MAX_SNAP = 15;
  const cellsFor = (minX: number, maxX: number, minZ: number, maxZ: number): string[] => {
    const keys: string[] = [];
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz += 1) {
        keys.push(`${cx}:${cz}`);
      }
    }
    return keys;
  };
  const lineGrid = new Map<string, Set<number>>();
  const indexLine = (lineIndex: number): void => {
    const line = lines[lineIndex];
    for (let s = 0; s < line.points.length - 1; s += 1) {
      const [ax, az] = line.points[s];
      const [bx, bz] = line.points[s + 1];
      for (const key of cellsFor(
        Math.min(ax, bx) - MAX_SNAP, Math.max(ax, bx) + MAX_SNAP,
        Math.min(az, bz) - MAX_SNAP, Math.max(az, bz) + MAX_SNAP
      )) {
        const cell = lineGrid.get(key) ?? new Set<number>();
        cell.add(lineIndex);
        lineGrid.set(key, cell);
      }
    }
  };
  lines.forEach((_, index) => indexLine(index));

  // Segment grid (rebuilt each tier) for crossing guards: a snap whose path
  // crosses any other carriageway is rejected, so a spur can never be joined
  // to the far carriageway of a divided road across the near one.
  interface SegRef { li: number; s: number }
  let segGrid = new Map<string, SegRef[]>();
  const rebuildSegGrid = (): void => {
    segGrid = new Map();
    lines.forEach((line, li) => {
      const inflate = line.halfWidth + 2;
      for (let s = 0; s < line.points.length - 1; s += 1) {
        const [ax, az] = line.points[s];
        const [bx, bz] = line.points[s + 1];
        for (const key of cellsFor(
          Math.min(ax, bx) - inflate, Math.max(ax, bx) + inflate,
          Math.min(az, bz) - inflate, Math.max(az, bz) + inflate
        )) {
          const cell = segGrid.get(key) ?? [];
          cell.push({ li, s });
          segGrid.set(key, cell);
        }
      }
    });
  };
  const clearanceToOtherLinesAt = (x: number, z: number, excludeA: number, excludeB: number): number => {
    let best = Infinity;
    for (const ref of segGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      if (ref.li === excludeA || ref.li === excludeB) continue;
      const line = lines[ref.li];
      const a = line.points[ref.s];
      const b = line.points[ref.s + 1];
      if (!a || !b) continue;
      best = Math.min(best, pointToSegmentDistanceLocal(x, z, a[0], a[1], b[0], b[1]) - line.halfWidth);
    }
    return best;
  };
  // True when the point lies inside a carriageway running parallel to the
  // target segment (the near carriageway of a divided road) — bridging
  // across it to the far carriageway is the one crossing that must be
  // refused. Perpendicular crossings at junctions are legitimate arrivals.
  const crossesParallelCarriagewayAt = (
    x: number, z: number, excludeA: number, excludeB: number, targetDirX: number, targetDirZ: number
  ): boolean => {
    for (const ref of segGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      if (ref.li === excludeA || ref.li === excludeB) continue;
      const line = lines[ref.li];
      const a = line.points[ref.s];
      const b = line.points[ref.s + 1];
      if (!a || !b) continue;
      const clearance = pointToSegmentDistanceLocal(x, z, a[0], a[1], b[0], b[1]) - line.halfWidth;
      if (clearance >= 0.5) continue;
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const align = Math.abs(((b[0] - a[0]) / segLen) * targetDirX + ((b[1] - a[1]) / segLen) * targetDirZ);
      if (align > 0.9) return true;
    }
    return false;
  };
  const terminalDir = (line: NamedLine, endIndex: number): { x: number; z: number } => {
    const p = line.points[endIndex];
    const q = line.points[endIndex === 0 ? 1 : line.points.length - 2];
    const dx = p[0] - q[0];
    const dz = p[1] - q[1];
    const len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len };
  };
  const endpointShared = (selfIndex: number, ex: number, ez: number): boolean => {
    const candidates = new Set<number>();
    for (const key of cellsFor(ex - 1, ex + 1, ez - 1, ez + 1)) {
      for (const li of lineGrid.get(key) ?? []) candidates.add(li);
    }
    for (const j of candidates) {
      if (j === selfIndex) continue;
      for (const p of lines[j].points) {
        if (Math.hypot(p[0] - ex, p[1] - ez) < 0.05) return true;
      }
    }
    return false;
  };

  // Mid-segment crossings: two roads crossing in the interiors of both
  // segments have no endpoint near the crossing, so endpoint snapping can
  // never join them. Insert the crossing point into both lines (guarded
  // against parallel/overlapping duplicates such as dual carriageways).
  for (let pass = 0; pass < 2; pass += 1) {
    const segCells = new Map<string, { li: number; s: number }[]>();
    lines.forEach((line, li) => {
      for (let s = 0; s < line.points.length - 1; s += 1) {
        const [ax, az] = line.points[s];
        const [bx, bz] = line.points[s + 1];
        for (const key of cellsFor(Math.min(ax, bx), Math.max(ax, bx), Math.min(az, bz), Math.max(az, bz))) {
          const cell = segCells.get(key) ?? [];
          cell.push({ li, s });
          segCells.set(key, cell);
        }
      }
    });
    interface Insertion { li: number; s: number; t: number; x: number; z: number }
    const insertions: Insertion[] = [];
    const seenPairs = new Set<string>();
    for (const cell of segCells.values()) {
      for (let a = 0; a < cell.length; a += 1) {
        for (let b = a + 1; b < cell.length; b += 1) {
          const ra = cell[a];
          const rb = cell[b];
          if (ra.li === rb.li) continue;
          const pairKey = ra.li < rb.li || (ra.li === rb.li && ra.s < rb.s)
            ? `${ra.li}:${ra.s}|${rb.li}:${rb.s}`
            : `${rb.li}:${rb.s}|${ra.li}:${ra.s}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const la = lines[ra.li];
          const lb = lines[rb.li];
          const pa = la.points[ra.s];
          const pa2 = la.points[ra.s + 1];
          const pb = lb.points[rb.s];
          const pb2 = lb.points[rb.s + 1];
          if (!pa || !pa2 || !pb || !pb2) continue;
          const rX = pa2[0] - pa[0];
          const rZ = pa2[1] - pa[1];
          const sX = pb2[0] - pb[0];
          const sZ = pb2[1] - pb[1];
          const denom = rX * sZ - rZ * sX;
          const lenR = Math.hypot(rX, rZ);
          const lenS = Math.hypot(sX, sZ);
          if (lenR < 0.01 || lenS < 0.01) continue;
          if (Math.abs(denom) < 0.12 * lenR * lenS) continue; // near-parallel: not a crossing
          const qpX = pb[0] - pa[0];
          const qpZ = pb[1] - pa[1];
          const t = (qpX * sZ - qpZ * sX) / denom;
          const u = (qpX * rZ - qpZ * rX) / denom;
          if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) continue;
          const ix = pa[0] + rX * t;
          const iz = pa[1] + rZ * t;
          insertions.push({ li: ra.li, s: ra.s, t, x: ix, z: iz });
          insertions.push({ li: rb.li, s: rb.s, t: u, x: ix, z: iz });
        }
      }
    }
    if (!insertions.length) break;
    insertions.sort((p, q) => (q.li - p.li) || (q.s - p.s) || (q.t - p.t));
    for (const ins of insertions) {
      lines[ins.li].points.splice(ins.s + 1, 0, [ins.x, ins.z]);
    }
  }

  for (const tier of [6, 10, MAX_SNAP]) {
    rebuildSegGrid();
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const endIndex of [0, line.points.length - 1]) {
        const [ex, ez] = line.points[endIndex];
        if (endpointShared(i, ex, ez)) continue;
        const dirOut = terminalDir(line, endIndex);
        const candidateLines = new Set<number>();
        for (const key of cellsFor(ex - tier, ex + tier, ez - tier, ez + tier)) {
          for (const lineIndex of lineGrid.get(key) ?? []) candidateLines.add(lineIndex);
        }
        let best: { lineIndex: number; segmentIndex: number; x: number; z: number; distance: number } | null = null;
        for (const j of candidateLines) {
          if (j === i) continue;
          const other = lines[j];
          for (let s = 0; s < other.points.length - 1; s += 1) {
            const [ax, az] = other.points[s];
            const [bx, bz] = other.points[s + 1];
            const hit = projectOnSegment(ex, ez, ax, az, bx, bz);
            if (hit.distance > tier) continue;
            if (best && hit.distance >= best.distance) continue;
            const toHitX = (hit.x - ex) / hit.distance;
            const toHitZ = (hit.z - ez) / hit.distance;
            if (tier > 6 && hit.distance >= 0.05) {
              // Spur must actually head toward the target segment (extended
              // tiers only; the <=6 m tier keeps the original proven snap).
              if (dirOut.x * toHitX + dirOut.z * toHitZ < 0.55) continue;
              // Mid-segment landings must be junction-like (not near-parallel
              // duplicates); near segment ends, collinear continuation is fine.
              const segLen = Math.hypot(bx - ax, bz - az) || 1;
              const segAlign = Math.abs(dirOut.x * ((bx - ax) / segLen) + dirOut.z * ((bz - az) / segLen));
              if (hit.t > 0.05 && hit.t < 0.95 && segAlign >= 0.97) continue;
              // The joining path must not cross a parallel carriageway.
              // Samples stop 4 m short of the projection: inside that radius
              // corridors legitimately overlap in the junction square.
              let crosses = false;
              const targetSegLen = Math.hypot(bx - ax, bz - az) || 1;
              for (let d = 3; d < hit.distance - 4; d += 2) {
                const sx = ex + toHitX * d;
                const sz = ez + toHitZ * d;
                if (crossesParallelCarriagewayAt(sx, sz, i, j, (bx - ax) / targetSegLen, (bz - az) / targetSegLen)) {
                  crosses = true;
                  break;
                }
              }
              if (crosses) continue;
            }
            best = { lineIndex: j, segmentIndex: s, x: hit.x, z: hit.z, distance: hit.distance };
          }
        }
        if (!best) continue;
        const target = lines[best.lineIndex];
        const [tx, tz] = target.points[best.segmentIndex];
        if (Math.hypot(tx - best.x, tz - best.z) > 0.01
          && Math.hypot(target.points[best.segmentIndex + 1][0] - best.x, target.points[best.segmentIndex + 1][1] - best.z) > 0.01) {
          target.points.splice(best.segmentIndex + 1, 0, [best.x, best.z]);
          indexLine(best.lineIndex);
        }
        line.points[endIndex] = [best.x, best.z];
      }
    }
  }

  // Endpoint → endpoint merges for corners that stop short, in distance
  // tiers with mutual-facing orientation guards (never merges parallel
  // carriageway ends, whose outward directions point the same way).
  interface EndpointRef { lineIndex: number; endIndex: number; x: number; z: number; dx: number; dz: number }
  const collectEndpoints = (): EndpointRef[] => {
    const out: EndpointRef[] = [];
    lines.forEach((line, lineIndex) => {
      const first = line.points[0];
      const lastIdx = line.points.length - 1;
      const last = line.points[lastIdx];
      const d0 = terminalDir(line, 0);
      const d1 = terminalDir(line, lastIdx);
      out.push({ lineIndex, endIndex: 0, x: first[0], z: first[1], dx: d0.x, dz: d0.z });
      out.push({ lineIndex, endIndex: lastIdx, x: last[0], z: last[1], dx: d1.x, dz: d1.z });
    });
    return out;
  };
  for (const tier of [6, 10, 15, 25]) {
    const endpoints = collectEndpoints();
    const buckets = new Map<string, EndpointRef[]>();
    for (const ep of endpoints) {
      const key = `${Math.floor(ep.x / tier)}:${Math.floor(ep.z / tier)}`;
      const cell = buckets.get(key) ?? [];
      cell.push(ep);
      buckets.set(key, cell);
    }
    const pairs: { a: EndpointRef; b: EndpointRef; distance: number }[] = [];
    for (const ep of endpoints) {
      const cx = Math.floor(ep.x / tier);
      const cz = Math.floor(ep.z / tier);
      for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
        for (let gz = cz - 1; gz <= cz + 1; gz += 1) {
          for (const other of buckets.get(`${gx}:${gz}`) ?? []) {
            if (other.lineIndex === ep.lineIndex) continue;
            const distance = Math.hypot(other.x - ep.x, other.z - ep.z);
            if (distance > tier || distance <= 0.01) continue;
            const ux = (other.x - ep.x) / distance;
            const uz = (other.z - ep.z) / distance;
            if (tier > 6 && ep.dx * ux + ep.dz * uz < 0.6) continue;
            if (tier > 6 && other.dx * -ux + other.dz * -uz < 0.6) continue;
            pairs.push({ a: ep, b: other, distance });
          }
        }
      }
    }
    pairs.sort((p, q) => p.distance - q.distance);
    const merged = new Set<string>();
    for (const pair of pairs) {
      const ka = `${pair.a.lineIndex}:${pair.a.endIndex}`;
      const kb = `${pair.b.lineIndex}:${pair.b.endIndex}`;
      if (merged.has(ka) || merged.has(kb)) continue;
      merged.add(ka);
      merged.add(kb);
      const mx = (pair.a.x + pair.b.x) / 2;
      const mz = (pair.a.z + pair.b.z) / 2;
      lines[pair.a.lineIndex].points[pair.a.endIndex] = [mx, mz];
      lines[pair.b.lineIndex].points[pair.b.endIndex] = [mx, mz];
    }
  }

  // Line-component union-find over shared point coordinates: used to ensure
  // long connectors/bridges only join DIFFERENT components (never create
  // duplicate geometry inside an already-connected component).
  const lineParent: number[] = lines.map((_, idx) => idx);
  const findLine = (x: number): number => {
    let root = x;
    while (lineParent[root] !== root) root = lineParent[root];
    while (lineParent[x] !== root) {
      const next = lineParent[x];
      lineParent[x] = root;
      x = next;
    }
    return root;
  };
  {
    const pointOwner = new Map<string, number>();
    lines.forEach((line, li) => {
      for (const p of line.points) {
        const key = `${Math.round(p[0] * 2)}:${Math.round(p[1] * 2)}`;
        const existing = pointOwner.get(key);
        if (existing === undefined) pointOwner.set(key, li);
        else {
          const ra = findLine(li);
          const rb = findLine(existing);
          if (ra !== rb) lineParent[rb] = ra;
        }
      }
    });
  }

  // Long missing-link connectors (up to 150 m): repeatedly join the nearest
  // valid (free endpoint -> other-line segment) pair. Guards: spur must head
  // at the target, the straight joining path must not cross any other
  // carriageway, and near-parallel mid-segment landings are rejected (the
  // dual-carriageway skirt). Each join merges components or closes a dead
  // end; geometry is only the straight spur extension to the projection.
  for (let pass = 0; pass < 6; pass += 1) {
    rebuildSegGrid();
    interface LongCandidate {
      distance: number; li: number; endIndex: number; lineIndex: number; x: number; z: number;
    }
    const candidates: LongCandidate[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const endIndex of [0, line.points.length - 1]) {
        const [ex, ez] = line.points[endIndex];
        if (endpointShared(i, ex, ez)) continue;
        const dirOut = terminalDir(line, endIndex);
        const candidateLines = new Set<number>();
        for (const key of cellsFor(ex - 150, ex + 150, ez - 150, ez + 150)) {
          for (const lineIndex of lineGrid.get(key) ?? []) candidateLines.add(lineIndex);
        }
        let bestForEndpoint: LongCandidate | null = null;
        for (const j of candidateLines) {
          if (j === i || findLine(j) === findLine(i)) continue;
          const other = lines[j];
          for (let s = 0; s < other.points.length - 1; s += 1) {
            const [ax, az] = other.points[s];
            const [bx, bz] = other.points[s + 1];
            const hit = projectOnSegment(ex, ez, ax, az, bx, bz);
            if (hit.distance > 150 || hit.distance <= 0.05) continue;
            if (bestForEndpoint && hit.distance >= bestForEndpoint.distance) continue;
            const toHitX = (hit.x - ex) / hit.distance;
            const toHitZ = (hit.z - ez) / hit.distance;
            if (dirOut.x * toHitX + dirOut.z * toHitZ < 0.7) continue;
            const segLen = Math.hypot(bx - ax, bz - az) || 1;
            const segAlign = Math.abs(dirOut.x * ((bx - ax) / segLen) + dirOut.z * ((bz - az) / segLen));
            if (hit.t > 0.05 && hit.t < 0.95 && segAlign >= 0.95) continue;
            let crosses = false;
            const longTargetSegLen = segLen;
            for (let d = 3; d < hit.distance - 4; d += 2) {
              if (hit.distance - d > 20) continue;
              if (crossesParallelCarriagewayAt(
                ex + toHitX * d, ez + toHitZ * d, i, j,
                (bx - ax) / longTargetSegLen, (bz - az) / longTargetSegLen
              )) {
                crosses = true;
                break;
              }
            }
            if (crosses) continue;
            bestForEndpoint = {
              distance: hit.distance, li: i, endIndex, lineIndex: j, x: hit.x, z: hit.z
            };
          }
        }
        if (bestForEndpoint) candidates.push(bestForEndpoint);
      }
    }
    if (!candidates.length) break;
    candidates.sort((a, b) => a.distance - b.distance);
    const usedEndpoints = new Set<string>();
    let applied = 0;
    for (const cand of candidates) {
      const key = `${cand.li}:${cand.endIndex}`;
      if (usedEndpoints.has(key)) continue;
      usedEndpoints.add(key);
      const target = lines[cand.lineIndex];
      let segIdx = -1;
      let segDist = Infinity;
      for (let s = 0; s < target.points.length - 1; s += 1) {
        const a = target.points[s];
        const b = target.points[s + 1];
        const d = pointToSegmentDistanceLocal(cand.x, cand.z, a[0], a[1], b[0], b[1]);
        if (d < segDist) {
          segDist = d;
          segIdx = s;
        }
      }
      if (segIdx < 0) continue;
      const [tx, tz] = target.points[segIdx];
      if (Math.hypot(tx - cand.x, tz - cand.z) > 0.01
        && Math.hypot(target.points[segIdx + 1][0] - cand.x, target.points[segIdx + 1][1] - cand.z) > 0.01) {
        target.points.splice(segIdx + 1, 0, [cand.x, cand.z]);
        indexLine(cand.lineIndex);
      }
      lines[cand.li].points[cand.endIndex] = [cand.x, cand.z];
      applied += 1;
    }
    if (!applied) break;
  }

  // Component bridges: for gaps with no road geometry at all (missing links
  // in the source data, e.g. the NW district), join the nearest free
  // endpoint to another component's segment when the straight joining path
  // crosses no carriageway parallel to the target outside the endpoint's own
  // component. No alignment requirement at this range — proximity +
  // crossing-freedom + nearest-first iteration are the guards.
  const crossesBlockedAt = (
    x: number, z: number, selfLi: number, targetLi: number, targetDirX: number, targetDirZ: number
  ): boolean => {
    const selfRoot = findLine(selfLi);
    for (const ref of segGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      if (ref.li === selfLi || ref.li === targetLi) continue;
      if (findLine(ref.li) === selfRoot) continue;
      const line = lines[ref.li];
      const a = line.points[ref.s];
      const b = line.points[ref.s + 1];
      if (!a || !b) continue;
      const clearance = pointToSegmentDistanceLocal(x, z, a[0], a[1], b[0], b[1]) - line.halfWidth;
      if (clearance >= 0.5) continue;
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const align = Math.abs(((b[0] - a[0]) / segLen) * targetDirX + ((b[1] - a[1]) / segLen) * targetDirZ);
      if (align > 0.9) return true;
    }
    return false;
  };
  for (let pass = 0; pass < 8; pass += 1) {
    rebuildSegGrid();
    interface BridgeCandidate {
      distance: number; li: number; endIndex: number; lineIndex: number; x: number; z: number;
    }
    const candidates: BridgeCandidate[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const endIndex of [0, line.points.length - 1]) {
        const [ex, ez] = line.points[endIndex];
        if (endpointShared(i, ex, ez)) continue;
        const candidateLines = new Set<number>();
        for (const key of cellsFor(ex - 160, ex + 160, ez - 160, ez + 160)) {
          for (const lineIndex of lineGrid.get(key) ?? []) candidateLines.add(lineIndex);
        }
        let bestForEndpoint: BridgeCandidate | null = null;
        for (const j of candidateLines) {
          if (j === i || findLine(j) === findLine(i)) continue;
          const other = lines[j];
          for (let s = 0; s < other.points.length - 1; s += 1) {
            const [ax, az] = other.points[s];
            const [bx, bz] = other.points[s + 1];
            const hit = projectOnSegment(ex, ez, ax, az, bx, bz);
            if (hit.distance > 160 || hit.distance <= 0.05) continue;
            if (bestForEndpoint && hit.distance >= bestForEndpoint.distance) continue;
            const toHitX = (hit.x - ex) / hit.distance;
            const toHitZ = (hit.z - ez) / hit.distance;
            const dirOut = terminalDir(line, endIndex);
            const segLen = Math.hypot(bx - ax, bz - az) || 1;
            const segAlign = Math.abs(dirOut.x * ((bx - ax) / segLen) + dirOut.z * ((bz - az) / segLen));
            if (hit.t > 0.05 && hit.t < 0.95 && segAlign >= 0.95) continue;
            let crosses = false;
            const bridgeTargetSegLen = Math.hypot(bx - ax, bz - az) || 1;
            for (let d = 3; d < hit.distance - 4; d += 2) {
              if (hit.distance - d > 20) continue;
              if (crossesBlockedAt(
                ex + toHitX * d, ez + toHitZ * d, i, j,
                (bx - ax) / bridgeTargetSegLen, (bz - az) / bridgeTargetSegLen
              )) {
                crosses = true;
                break;
              }
            }
            if (crosses) continue;
            bestForEndpoint = {
              distance: hit.distance, li: i, endIndex, lineIndex: j, x: hit.x, z: hit.z
            };
          }
        }
        if (bestForEndpoint) candidates.push(bestForEndpoint);
      }
    }
    if (!candidates.length) break;
    candidates.sort((a, b) => a.distance - b.distance);
    const usedEndpoints = new Set<string>();
    let applied = 0;
    for (const cand of candidates) {
      const key = `${cand.li}:${cand.endIndex}`;
      if (usedEndpoints.has(key)) continue;
      usedEndpoints.add(key);
      const target = lines[cand.lineIndex];
      // Re-find the containing segment now (earlier splices may have shifted indices).
      let segIdx = -1;
      let segDist = Infinity;
      for (let s = 0; s < target.points.length - 1; s += 1) {
        const a = target.points[s];
        const b = target.points[s + 1];
        const d = pointToSegmentDistanceLocal(cand.x, cand.z, a[0], a[1], b[0], b[1]);
        if (d < segDist) {
          segDist = d;
          segIdx = s;
        }
      }
      if (segIdx < 0) continue;
      const [tx, tz] = target.points[segIdx];
      if (Math.hypot(tx - cand.x, tz - cand.z) > 0.01
        && Math.hypot(target.points[segIdx + 1][0] - cand.x, target.points[segIdx + 1][1] - cand.z) > 0.01) {
        target.points.splice(segIdx + 1, 0, [cand.x, cand.z]);
        indexLine(cand.lineIndex);
      }
      lines[cand.li].points[cand.endIndex] = [cand.x, cand.z];
      applied += 1;
    }
    if (!applied) break;
  }

  // Drop isolated degenerate slivers: total length < 6 m with both
  // endpoints free (not touching any other line). Connected fragments of
  // any size are always kept.
  rebuildSegGrid();
  const keptLines = lines.filter((line, li) => {
    let total = 0;
    for (let s = 0; s < line.points.length - 1; s += 1) {
      total += Math.hypot(line.points[s + 1][0] - line.points[s][0], line.points[s + 1][1] - line.points[s][1]);
    }
    if (total >= 6) return true;
    const ends = [line.points[0], line.points[line.points.length - 1]];
    const isolated = ends.every(([x, z]) => clearanceToOtherLinesAt(x, z, li, -1) >= 1);
    return !isolated;
  });

  return keptLines;
}
