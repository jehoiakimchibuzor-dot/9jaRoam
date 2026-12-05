/**
 * Canonical road-network model shared by procedural and imported city data.
 *
 * The generator, surface queries, vehicle traversal and both map renderers all
 * consume the same node/edge/crossing data. This module is deliberately pure:
 * it has no Three.js or game-runtime dependency and no hidden world state.
 */

export type RoadLayer =
  | 'ground'
  | 'causeway'
  | 'high-bridge'
  | 'lake-flyover'
  | 'lake-high-bridge';

export type RoadKind =
  | 'boulevard'
  | 'avenue'
  | 'cross-street'
  | 'causeway'
  | 'bay-bridge'
  | 'river-bridge'
  | 'lake-high-bridge'
  | 'scenic'
  | 'connector';

export interface RoadNode {
  readonly id: string;
  readonly x: number;
  readonly z: number;
}

/** A straight, constant-width centreline segment (ribbons are chains of these). */
export interface RoadEdge {
  readonly id: string;
  readonly kind: RoadKind;
  readonly layer: RoadLayer;
  readonly from: string;
  readonly to: string;
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly halfWidth: number;
  readonly heightAt?: (x: number, z: number) => number;
}

export interface RoadJunction {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly edgeIds: readonly string[];
}

export type CrossingKind = 'river' | 'bay' | 'causeway' | 'lake';

export interface RoadCrossing {
  readonly id: string;
  readonly kind: CrossingKind;
  readonly edgeId: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly layer: RoadLayer;
  readonly heightAt: (x: number, z: number) => number;
  /** Ramp-foot positions from which an elevated layer may be entered. */
  readonly approaches: readonly { readonly x: number; readonly z: number; readonly radius: number }[];
}

export interface RoadNetwork {
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly RoadEdge[];
  readonly junctions: readonly RoadJunction[];
  readonly crossings: readonly RoadCrossing[];
}

export interface RoadNetworkConfig {
  readonly roadHalf: number;
  readonly crossHalf: number;
  readonly sideHalf: number;
  readonly outerHalf: number;
  readonly farHalf: number;
  readonly halfWidthForAvenue: (x: number) => number;
  readonly roadLength: number;
  readonly worldHalfX: number;
  readonly sideRoads: readonly number[];
  readonly crossZs: readonly number[];
  readonly duplicateCenters: readonly number[];
  readonly westDistrictMinX: number;
  readonly westDistrictMaxX: number;
  readonly westShoreX: number;
  readonly causewayX: number;
  readonly causewayHalfW: number;
  readonly riverMinX: number;
  readonly riverMaxX: number;
  readonly crossStreetEndX: (z: number) => number;
  readonly lake: {
    readonly x: number;
    readonly halfWidth: number;
    readonly startZ: number;
    readonly endZ: number;
    readonly deckY: number;
    readonly rampInEndZ: number;
    readonly rampOutStartZ: number;
  };
  readonly scenicRoads: readonly {
    readonly id: string;
    readonly points: readonly (readonly [number, number])[];
    readonly halfWidth: number;
    readonly elevated: boolean;
    readonly heightAt: (x: number, z: number) => number;
  }[];
  readonly desert: {
    readonly highwayZ: number;
    readonly highwayHalf: number;
    readonly highwayStartX: number;
    readonly highwayEndX: number;
    readonly frontageZ: number;
    readonly frontageHalf: number;
    readonly frontageStartX: number;
    readonly frontageEndX: number;
    readonly connectorXs: readonly number[];
    readonly connectorHalf: number;
  };
}

export interface ImportedRoadLine {
  readonly id: string;
  readonly highway: string;
  readonly halfWidth: number;
  readonly points: readonly (readonly [number, number])[];
}

export interface SurfaceSample {
  readonly height: number;
  readonly layer: RoadLayer;
  readonly onDeck: boolean;
}

const TOLERANCE = 1.5;
const SURFACE_LIFT = 0.08;
const APPROACH_TOLERANCE = 12;

const IMPORTED_ROAD_KINDS: Readonly<Record<string, RoadKind>> = Object.freeze({
  primary: 'boulevard',
  secondary: 'avenue',
  secondary_link: 'avenue',
  tertiary: 'cross-street',
  unclassified: 'cross-street',
  residential: 'cross-street',
  living_street: 'cross-street',
  service: 'connector'
});

function distanceToSegment(
  x: number,
  z: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-9) return Math.hypot(x - ax, z - az);
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq));
  return Math.hypot(x - (ax + t * dx), z - (az + t * dz));
}

function segmentsIntersect(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const cross = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number): number =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = cross(ax, az, bx, bz, cx, cz);
  const d2 = cross(ax, az, bx, bz, dx, dz);
  const d3 = cross(cx, cz, dx, dz, ax, az);
  const d4 = cross(cx, cz, dx, dz, bx, bz);
  const overlappingBounds =
    Math.max(ax, bx) >= Math.min(cx, dx) && Math.max(cx, dx) >= Math.min(ax, bx) &&
    Math.max(az, bz) >= Math.min(cz, dz) && Math.max(cz, dz) >= Math.min(az, bz);
  // Inclusive signs accept endpoints that land exactly on another edge, which
  // is how the fixed network's connectors join the duplicate city grids.
  return overlappingBounds &&
    Math.sign(d1) * Math.sign(d2) <= 0 &&
    Math.sign(d3) * Math.sign(d4) <= 0;
}

function contains(a: number, b: number, value: number): boolean {
  return value >= Math.min(a, b) - TOLERANCE && value <= Math.max(a, b) + TOLERANCE;
}

function nodeId(x: number, z: number): string {
  return `n:${Math.round(x * 100)}:${Math.round(z * 100)}`;
}

/** Builds an immutable snapshot of a configured fixed-grid road layout. */
export function buildRoadNetwork(config: RoadNetworkConfig): RoadNetwork {
  const nodes: RoadNode[] = [];
  const edges: RoadEdge[] = [];
  const junctions: RoadJunction[] = [];
  const nodeIds = new Map<string, string>();
  const edgeIds = new Set<string>();

  const getNode = (x: number, z: number): string => {
    const id = nodeId(x, z);
    if (!nodeIds.has(id)) {
      nodes.push({ id, x, z });
      nodeIds.set(id, id);
    }
    return id;
  };
  const addEdge = (
    edge: Omit<RoadEdge, 'from' | 'to' | 'ax' | 'az' | 'bx' | 'bz'> & {
      fromX: number; fromZ: number; toX: number; toZ: number;
    }
  ): void => {
    if (edgeIds.has(edge.id)) throw new Error(`Duplicate road edge: ${edge.id}`);
    if (edge.halfWidth <= 0) throw new Error(`Invalid road width: ${edge.id}`);
    edgeIds.add(edge.id);
    edges.push({
      id: edge.id,
      kind: edge.kind,
      layer: edge.layer,
      from: getNode(edge.fromX, edge.fromZ),
      to: getNode(edge.toX, edge.toZ),
      ax: edge.fromX,
      az: edge.fromZ,
      bx: edge.toX,
      bz: edge.toZ,
      halfWidth: edge.halfWidth,
      heightAt: edge.heightAt
    });
  };
  const addJunction = (x: number, z: number, edgeIdsForJunction: string[]): void => {
    const id = `j:${Math.round(x * 100)}:${Math.round(z * 100)}`;
    const existing = junctions.find((junction) => junction.id === id);
    if (existing) return;
    junctions.push({ id, x, z, edgeIds: [...new Set(edgeIdsForJunction)] });
  };

  const half = config.roadLength / 2;
  const centers = [0, ...config.duplicateCenters];

  for (const centre of centers) {
    const minZ = centre - half;
    const maxZ = centre + half;
    const boulevardId = `boulevard:${centre}`;
    addEdge({ id: boulevardId, kind: 'boulevard', layer: 'ground', fromX: 0, fromZ: minZ, toX: 0, toZ: maxZ, halfWidth: config.roadHalf });
    for (const sx of config.sideRoads) {
      // Duplicate-city grids are clipped to +/- WORLD_HALF_X; the two far-west
      // avenues only exist in the main city's west district.
      if (centre !== 0 && Math.abs(sx) > config.worldHalfX) continue;
      const roadHalf = config.halfWidthForAvenue(sx);
      addEdge({ id: `avenue:${centre}:${sx}`, kind: 'avenue', layer: 'ground', fromX: sx, fromZ: minZ, toX: sx, toZ: maxZ, halfWidth: roadHalf });
    }
    const crossZs = centre === 0
      ? config.crossZs
      : config.crossZs.map((z) => z + centre);
    for (const cz of crossZs) {
      const endX = centre === 0 ? config.crossStreetEndX(cz) : config.worldHalfX;
      const startX = centre === 0 ? config.westDistrictMinX : -config.worldHalfX;
      if (endX - startX <= 1) continue;
      const id = `cross:${centre}:${cz}`;
      addEdge({ id, kind: 'cross-street', layer: 'ground', fromX: startX, fromZ: cz, toX: endX, toZ: cz, halfWidth: config.crossHalf });
      addJunction(0, cz, [boulevardId, id]);
      for (const sx of config.sideRoads) {
        if (sx <= startX || sx >= endX) continue;
        addJunction(sx, cz, [`avenue:${centre}:${sx}`, id]);
      }
    }
  }

  // West-bay causeway and its bank approaches.
  const causewayId = 'causeway:main';
  addEdge({ id: causewayId, kind: 'causeway', layer: 'causeway', fromX: config.causewayX, fromZ: -half, toX: config.causewayX, toZ: half, halfWidth: config.causewayHalfW });
  for (const cz of [config.crossZs[0], config.crossZs[config.crossZs.length - 1]]) {
    addEdge({ id: `causeway:approach:${cz}`, kind: 'connector', layer: 'ground', fromX: config.westDistrictMaxX, fromZ: cz, toX: config.westShoreX, toZ: cz, halfWidth: config.crossHalf });
    addJunction(config.causewayX, cz, [causewayId, `causeway:approach:${cz}`]);
  }

  // Kano river bridges are the cross-street edges themselves; record the
  // crossing associations explicitly so maps and traversal share them.
  const riverCrossings: RoadCrossing[] = config.crossZs.map((cz) => ({
    id: `river:${cz}`,
    kind: 'river',
    edgeId: `cross:0:${cz}`,
    minX: config.riverMinX,
    maxX: config.riverMaxX,
    minZ: cz - config.crossHalf,
    maxZ: cz + config.crossHalf,
    layer: 'ground',
    heightAt: () => 0,
    approaches: []
  }));

  // Lake Chad elevated crossing: both ends are first-class approaches.
  const lake = config.lake;
  const lakeHeightAt = (x: number, z: number): number => {
    void x;
    if (z < lake.startZ || z > lake.endZ) return 0;
    if (z <= lake.rampInEndZ) return lake.deckY * (z - lake.startZ) / (lake.rampInEndZ - lake.startZ);
    if (z >= lake.rampOutStartZ) return lake.deckY * (lake.endZ - z) / (lake.endZ - lake.rampOutStartZ);
    return lake.deckY;
  };
  const lakeEdgeId = 'lake:high-bridge';
  addEdge({ id: lakeEdgeId, kind: 'lake-high-bridge', layer: 'lake-high-bridge', fromX: lake.x, fromZ: lake.startZ, toX: lake.x, toZ: lake.endZ, halfWidth: lake.halfWidth, heightAt: lakeHeightAt });
  addJunction(lake.x, lake.startZ, [lakeEdgeId]);
  addJunction(lake.x, lake.endZ, [lakeEdgeId]);
  const lakeCrossing: RoadCrossing = {
    id: 'lake:high-bridge',
    kind: 'lake',
    edgeId: lakeEdgeId,
    minX: lake.x - lake.halfWidth,
    maxX: lake.x + lake.halfWidth,
    minZ: lake.startZ,
    maxZ: lake.endZ,
    layer: 'lake-high-bridge',
    heightAt: lakeHeightAt,
    approaches: [
      { x: lake.x, z: lake.startZ, radius: 24 },
      { x: lake.x, z: lake.endZ, radius: 24 }
    ]
  };

  // Scenic highways and inter-state connectors are chains of ribbon edges.
  for (const road of config.scenicRoads) {
    for (let i = 0; i < road.points.length - 1; i += 1) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      addEdge({
        id: `${road.id}:${i}`,
        kind: road.elevated ? 'lake-high-bridge' : 'scenic',
        layer: road.elevated ? 'lake-high-bridge' : 'ground',
        fromX: ax, fromZ: az, toX: bx, toZ: bz,
        halfWidth: road.halfWidth,
        heightAt: road.heightAt
      });
    }
  }

  const desert = config.desert;
  addEdge({ id: 'desert:highway', kind: 'scenic', layer: 'ground', fromX: desert.highwayStartX, fromZ: desert.highwayZ, toX: desert.highwayEndX, toZ: desert.highwayZ, halfWidth: desert.highwayHalf });
  addEdge({ id: 'desert:frontage', kind: 'scenic', layer: 'ground', fromX: desert.frontageStartX, fromZ: desert.frontageZ, toX: desert.frontageEndX, toZ: desert.frontageZ, halfWidth: desert.frontageHalf });
  for (const x of desert.connectorXs) {
    addEdge({ id: `desert:connector:${x}`, kind: 'connector', layer: 'ground', fromX: x, fromZ: desert.frontageZ, toX: x, toZ: desert.highwayZ, halfWidth: desert.connectorHalf });
  }

  return {
    nodes: Object.freeze([...nodes]),
    edges: Object.freeze([...edges]),
    junctions: Object.freeze([...junctions]),
    crossings: Object.freeze([...riverCrossings, lakeCrossing])
  };
}

/** Builds the same canonical graph contract from imported geographic roads. */
export function buildRoadNetworkFromLines(lines: readonly ImportedRoadLine[]): RoadNetwork {
  const nodes = new Map<string, RoadNode>();
  const edges: RoadEdge[] = [];
  const incidentEdges = new Map<string, Set<string>>();

  const addNode = (x: number, z: number): string => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      throw new Error('Imported road coordinates must be finite');
    }
    const id = nodeId(x, z);
    if (!nodes.has(id)) nodes.set(id, { id, x, z });
    return id;
  };

  for (const line of lines) {
    const kind = IMPORTED_ROAD_KINDS[line.highway];
    if (!kind) throw new Error(`Unsupported imported road type: ${line.highway}`);
    if (!(line.halfWidth > 0) || !Number.isFinite(line.halfWidth)) {
      throw new Error(`Invalid road width: ${line.id}`);
    }
    if (line.points.length < 2) throw new Error(`Road has fewer than two points: ${line.id}`);

    for (let index = 0; index < line.points.length - 1; index += 1) {
      const [ax, az] = line.points[index];
      const [bx, bz] = line.points[index + 1];
      const from = addNode(ax, az);
      const to = addNode(bx, bz);
      if (from === to) continue;
      const id = `${line.id}:${index}`;
      edges.push({
        id,
        kind,
        layer: 'ground',
        from,
        to,
        ax,
        az,
        bx,
        bz,
        halfWidth: line.halfWidth
      });
      for (const endpoint of [from, to]) {
        if (!incidentEdges.has(endpoint)) incidentEdges.set(endpoint, new Set());
        incidentEdges.get(endpoint)!.add(id);
      }
    }
  }

  const junctions: RoadJunction[] = [];
  for (const [id, edgeIds] of incidentEdges) {
    if (edgeIds.size < 3) continue;
    const node = nodes.get(id)!;
    junctions.push({ id: `j:${id.slice(2)}`, x: node.x, z: node.z, edgeIds: [...edgeIds] });
  }

  return {
    nodes: Object.freeze([...nodes.values()]),
    edges: Object.freeze(edges),
    junctions: Object.freeze(junctions),
    crossings: Object.freeze([])
  };
}

export function edgeCovers(edge: RoadEdge, x: number, z: number): boolean {
  return distanceToSegment(x, z, edge.ax, edge.az, edge.bx, edge.bz) <= edge.halfWidth;
}

/** True only where the canonical network actually contains tarmac. */
export function isRoadOnNetwork(network: RoadNetwork, x: number, z: number): boolean {
  return network.edges.some((edge) => edgeCovers(edge, x, z));
}

export function crossingAt(network: RoadNetwork, x: number, z: number, kind?: CrossingKind): RoadCrossing | null {
  return network.crossings.find((crossing) =>
    (!kind || crossing.kind === kind) &&
    contains(crossing.minX, crossing.maxX, x) &&
    contains(crossing.minZ, crossing.maxZ, z)
  ) ?? null;
}

function nearApproach(crossing: RoadCrossing, x: number, z: number): boolean {
  return crossing.approaches.some((approach) =>
    Math.abs(x - approach.x) <= approach.radius &&
    Math.abs(z - approach.z) <= approach.radius
  );
}

/**
 * Authoritative elevated-bridge surface lookup. Direction-independent: an
 * approach from either end commits the elevated layer, and the deck remains
 * valid while the reference height tracks the ramp profile.
 */
export function crossingSurfaceAt(
  network: RoadNetwork,
  x: number,
  z: number,
  referenceY?: number
): (SurfaceSample & { readonly crossing: RoadCrossing }) | null {
  const crossing = crossingAt(network, x, z, 'lake');
  if (!crossing) return null;
  const deck = crossing.heightAt(x, z);
  const committed = nearApproach(crossing, x, z)
    || deck <= TOLERANCE
    || (referenceY !== undefined && Math.abs(deck - referenceY) <= APPROACH_TOLERANCE);
  return {
    height: committed ? deck + SURFACE_LIFT : 0,
    layer: committed ? crossing.layer : 'ground',
    onDeck: committed && deck > 0.5,
    crossing
  };
}

/** Road-surface lookup used by both vehicle physics and foot traversal. */
export function roadSurfaceOnNetwork(
  network: RoadNetwork,
  x: number,
  z: number,
  previousLayer: RoadLayer,
  baseHeight: number,
  referenceY?: number
): SurfaceSample {
  const crossing = crossingSurfaceAt(network, x, z, referenceY);
  if (crossing) {
    // An explicitly requested elevated layer (the persisted RoadLayer contract)
    // and an approach-committed vehicle both resolve to the deck, even when no
    // reference height is available. This preserves older save/diagnostic calls.
    if (previousLayer === crossing.crossing.layer || crossing.layer === crossing.crossing.layer) {
      const deck = crossing.crossing.heightAt(x, z);
      return {
        height: deck + SURFACE_LIFT,
        layer: crossing.crossing.layer,
        onDeck: deck > 0.5
      };
    }
  }
  return { height: baseHeight, layer: 'ground', onDeck: false };
}

export interface NetworkIssue {
  readonly code: string;
  readonly detail: string;
}

/**
 * Explicit topology validation: connectivity, endpoints, widths, crossings and
 * shared-endpoint elevation continuity. Replaces "one blob of tarmac" as the
 * correctness criterion.
 */
export function validateRoadNetwork(network: RoadNetwork): NetworkIssue[] {
  const issues: NetworkIssue[] = [];
  const nodeById = new Map(network.nodes.map((node) => [node.id, node]));
  const edgeById = new Map(network.edges.map((edge) => [edge.id, edge]));

  for (const edge of network.edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) {
      issues.push({ code: 'endpoint-missing', detail: edge.id });
    }
    if (!(edge.halfWidth > 0)) issues.push({ code: 'invalid-width', detail: edge.id });
  }
  for (const crossing of network.crossings) {
    if (!edgeById.has(crossing.edgeId)) {
      issues.push({ code: 'crossing-edge-missing', detail: crossing.id });
    }
    if (!(crossing.maxX > crossing.minX) || !(crossing.maxZ > crossing.minZ)) {
      issues.push({ code: 'invalid-crossing-bounds', detail: crossing.id });
    }
  }

  // Junctions must lie on a real edge, not float in metadata.
  for (const junction of network.junctions) {
    if (!network.edges.some((edge) => edgeCovers(edge, junction.x, junction.z))) {
      issues.push({ code: 'junction-off-network', detail: junction.id });
    }
  }

  // Connectivity is evaluated over road centrelines: two edges are connected
  // when they physically meet, which is the invariant the old overlapping-mesh
  // approach could not validate.
  const adjacency = network.edges.map(() => [] as number[]);
  for (let i = 0; i < network.edges.length; i += 1) {
    const a = network.edges[i];
    for (let j = i + 1; j < network.edges.length; j += 1) {
      const b = network.edges[j];
      const meets = segmentsIntersect(a.ax, a.az, a.bx, a.bz, b.ax, b.az, b.bx, b.bz) ||
        distanceToSegment(a.ax, a.az, b.ax, b.az, b.bx, b.bz) <= a.halfWidth + b.halfWidth ||
        distanceToSegment(b.ax, b.az, a.ax, a.az, a.bx, a.bz) <= a.halfWidth + b.halfWidth;
      if (meets) {
        adjacency[i].push(j);
        adjacency[j].push(i);
      }
    }
  }
  const seen = new Set<number>();
  let components = 0;
  for (let i = 0; i < network.edges.length; i += 1) {
    if (seen.has(i)) continue;
    components += 1;
    const stack = [i];
    seen.add(i);
    while (stack.length) {
      for (const next of adjacency[stack.pop()!]) {
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
  }
  if (components !== 1) issues.push({ code: 'disconnected-network', detail: `components=${components}` });

  // Shared endpoints must agree on surface height within tolerance.
  const endpoints = new Map<string, number[]>();
  for (const edge of network.edges) {
    if (!edge.heightAt) continue;
    for (const [x, z] of [[edge.ax, edge.az], [edge.bx, edge.bz]] as Array<[number, number]>) {
      const key = nodeId(x, z);
      const height = edge.heightAt(x, z);
      if (!endpoints.has(key)) endpoints.set(key, []);
      endpoints.get(key)!.push(height);
    }
  }
  for (const [key, heights] of endpoints) {
    if (Math.max(...heights) - Math.min(...heights) > TOLERANCE) {
      issues.push({ code: 'surface-discontinuity', detail: key });
    }
  }
  return issues;
}

export function junctionAt(network: RoadNetwork, x: number, z: number, radius = 1): RoadJunction | null {
  return network.junctions.find((junction) =>
    Math.abs(junction.x - x) <= radius && Math.abs(junction.z - z) <= radius
  ) ?? null;
}

export function networkEdgeAt(network: RoadNetwork, x: number, z: number): RoadEdge | null {
  return network.edges.find((edge) => edgeCovers(edge, x, z)) ?? null;
}
