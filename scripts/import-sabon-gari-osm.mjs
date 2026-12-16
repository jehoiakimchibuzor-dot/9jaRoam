import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SABON_GARI_BOUNDS = Object.freeze({
  minLon: 8.527,
  minLat: 11.958,
  maxLon: 8.548,
  maxLat: 12.036
});

export const SABON_GARI_ORIGIN = Object.freeze({
  lat: 12.0239829,
  lon: 8.5363982
});

const API_URL = 'https://api.openstreetmap.org/api/0.6/map';
const OUTPUT_PATH = resolve('src/game/world/data/sabon-gari.json');
const DRIVABLE_HIGHWAYS = new Set([
  'primary',
  'secondary',
  'secondary_link',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service'
]);

const RENDERED_BUILDINGS = new Set([
  'apartments',
  'bungalow',
  'cabin',
  'detached',
  'farmhouse',
  'house',
  'houseboat',
  'residential',
  'semidetached_house',
  'static_caravan',
  'terrace',
  'yes'
]);

// Road hierarchy measured from Google Maps satellite imagery of Sabon Gari
// (owner-directed 2026-12-14): Airport Road is the one true dual carriageway
// (~24 m with median); Court/Zungeru/Sarkin Yaki/France are ~18 m streets;
// the dense trading grid runs 10–16 m; lanes and service cuts go down to
// ~6.5 m. Houses are fitted clear of these corridors by SabonGariCity.
const ROAD_HALF_WIDTH = Object.freeze({
  primary: 12,
  secondary: 10,
  secondary_link: 8.5,
  tertiary: 7.5,
  unclassified: 7,
  residential: 6.5,
  living_street: 5,
  service: 4.25
});
const NAMED_ARTERIAL_HALF_WIDTH = 11;
// Airport Road is mapped as two one-way carriageways ~8-13 m apart; each
// renders at 7 m half-width so the pair forms one ~27 m dual carriageway
// with the paved gap between them reading as the median.
const AIRPORT_HALF_WIDTH = 7;
const NAMED_ARTERIAL = /france|court|zungeru|sarkin yaki/i;

export function roadHalfWidthFor(highway, name) {
  if (name && /airport/i.test(name)) return AIRPORT_HALF_WIDTH;
  if (name && /balat hughes|ballat hughes/i.test(name)) return 9;
  if (name && NAMED_ARTERIAL.test(name)) return NAMED_ARTERIAL_HALF_WIDTH;
  return ROAD_HALF_WIDTH[highway];
}

/**
 * Canonical road curation, applied ONCE here so the committed dataset is
 * the single source of truth (the runtime must not re-derive these):
 * - drop the phantom duplicate Court Road carriageway OSM carries ~15 m
 *   east of the real street (Google Maps shows one ~14 m street);
 * - rename the x≈-205 north-south corridor from "Murtala Muhammad Way"
 *   (OSM) to "Court Road" (Google/local name) at 14 m width.
 */
const DUPLICATE_COURT_WAYS = new Set(['way/562370254', 'way/562372728', 'way/562372729']);
export function canonicalizeRoads(roads) {
  const out = [];
  for (const road of roads) {
    const baseId = road.id.match(/^way\/\d+/)?.[0] ?? road.id;
    if (DUPLICATE_COURT_WAYS.has(baseId)) continue;
    let name = road.name ?? null;
    let halfWidth = roadHalfWidthFor(road.highway, name);
    // Corridor ways are unnamed or Murtala-tagged in raw OSM; identify the
    // north-south corridor by geometry (inside the box, running north-south,
    // plus its short junction connectors inside the inner box).
    {
      const xs = road.points.map((p) => p[0]);
      const zs = road.points.map((p) => p[1]);
      const xRange = Math.max(...xs) - Math.min(...xs);
      const zRange = Math.max(...zs) - Math.min(...zs);
      const inInnerBox = Math.min(...xs) >= -240 && Math.max(...xs) <= -165
        && Math.min(...zs) >= -600 && Math.max(...zs) <= 1700;
      const inOuterBox = Math.min(...xs) >= -360 && Math.max(...xs) <= -165
        && Math.min(...zs) >= -850 && Math.max(...zs) <= 1700;
      if ((inInnerBox || (inOuterBox && zRange > xRange * 1.5))
        && (!name || /murtala muhammad|court/i.test(name))) {
        name = 'Court Road';
        halfWidth = 9;
      }
    }
    out.push({ ...road, name, halfWidth });
  }
  return out;
}

function decodeXml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, code) => {
    if (code[0] === '#') {
      const radix = code[1].toLowerCase() === 'x' ? 16 : 10;
      const digits = code.slice(radix === 16 ? 2 : 1);
      return String.fromCodePoint(Number.parseInt(digits, radix));
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[code.toLowerCase()];
  });
}

function attributes(source) {
  const result = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) {
    result[match[1]] = decodeXml(match[2]);
  }
  return result;
}

function parseOsm(xml) {
  const nodes = new Map();
  for (const match of xml.matchAll(/<node\b([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g)) {
    const node = attributes(match[1]);
    if (node.id && node.lat && node.lon) {
      nodes.set(node.id, { lat: Number(node.lat), lon: Number(node.lon) });
    }
  }

  const ways = [];
  for (const match of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const way = attributes(match[1]);
    if (!way.id) continue;
    const refs = [...match[2].matchAll(/<nd\b([^>]*)\/>/g)]
      .map((nd) => attributes(nd[1]).ref)
      .filter(Boolean);
    const tags = {};
    for (const tag of match[2].matchAll(/<tag\b([^>]*)\/>/g)) {
      const values = attributes(tag[1]);
      if (values.k && values.v !== undefined) tags[values.k] = values.v;
    }
    ways.push({ id: way.id, refs, tags });
  }
  return { nodes, ways };
}

function project({ lat, lon }) {
  const metresPerDegree = 111320;
  const x = (lon - SABON_GARI_ORIGIN.lon) *
    metresPerDegree * Math.cos(SABON_GARI_ORIGIN.lat * Math.PI / 180);
  const z = (SABON_GARI_ORIGIN.lat - lat) * 110574;
  return [x, z];
}

function projectBounds() {
  const points = [
    project({ lat: SABON_GARI_BOUNDS.minLat, lon: SABON_GARI_BOUNDS.minLon }),
    project({ lat: SABON_GARI_BOUNDS.maxLat, lon: SABON_GARI_BOUNDS.maxLon })
  ];
  return {
    minX: points[0][0],
    maxX: points[1][0],
    minZ: points[1][1],
    maxZ: points[0][1]
  };
}

function clipSegment(a, b, bounds) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  let start = 0;
  let end = 1;
  const tests = [
    [-dx, a[0] - bounds.minX],
    [dx, bounds.maxX - a[0]],
    [-dz, a[1] - bounds.minZ],
    [dz, bounds.maxZ - a[1]]
  ];
  for (const [p, q] of tests) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const ratio = q / p;
    if (p < 0) start = Math.max(start, ratio);
    else end = Math.min(end, ratio);
    if (start > end) return null;
  }
  return [
    [a[0] + start * dx, a[1] + start * dz],
    [a[0] + end * dx, a[1] + end * dz]
  ];
}

function clipPolyline(points, bounds) {
  const fragments = [];
  let current = [];
  const finish = () => {
    if (current.length >= 2) fragments.push(current);
    current = [];
  };
  for (let index = 0; index < points.length - 1; index += 1) {
    const clipped = clipSegment(points[index], points[index + 1], bounds);
    if (!clipped) {
      finish();
      continue;
    }
    const [start, end] = clipped;
    const previous = current[current.length - 1];
    if (previous && Math.hypot(previous[0] - start[0], previous[1] - start[1]) > 0.01) {
      finish();
    }
    if (!current.length) current.push(start);
    if (Math.hypot(current[current.length - 1][0] - end[0], current[current.length - 1][1] - end[1]) > 0.01) {
      current.push(end);
    }
    if (Math.hypot(end[0] - points[index + 1][0], end[1] - points[index + 1][1]) > 0.01) {
      finish();
    }
  }
  finish();
  return fragments;
}

function clipPolygon(points, bounds) {
  let output = points;
  const boundaries = [
    { inside: ([x]) => x >= bounds.minX, intersect: (a, b) => atX(a, b, bounds.minX) },
    { inside: ([x]) => x <= bounds.maxX, intersect: (a, b) => atX(a, b, bounds.maxX) },
    { inside: ([, z]) => z >= bounds.minZ, intersect: (a, b) => atZ(a, b, bounds.minZ) },
    { inside: ([, z]) => z <= bounds.maxZ, intersect: (a, b) => atZ(a, b, bounds.maxZ) }
  ];
  for (const boundary of boundaries) {
    const input = output;
    output = [];
    if (input.length === 0) break;
    let previous = input[input.length - 1];
    for (const point of input) {
      const currentInside = boundary.inside(point);
      const previousInside = boundary.inside(previous);
      if (currentInside) {
        if (!previousInside) output.push(boundary.intersect(previous, point));
        output.push(point);
      } else if (previousInside) {
        output.push(boundary.intersect(previous, point));
      }
      previous = point;
    }
  }
  return output;
}

function atX(a, b, x) {
  const t = (x - a[0]) / (b[0] - a[0]);
  return [x, a[1] + (b[1] - a[1]) * t];
}

function atZ(a, b, z) {
  const t = (z - a[1]) / (b[1] - a[1]);
  return [a[0] + (b[0] - a[0]) * t, z];
}

function simplify(points, tolerance) {
  if (points.length <= 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  const dx = last[0] - first[0];
  const dz = last[1] - first[1];
  let maxDistance = 0;
  let farthest = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const point = points[index];
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1,
      ((point[0] - first[0]) * dx + (point[1] - first[1]) * dz) / lengthSq));
    const distance = Math.hypot(point[0] - (first[0] + t * dx), point[1] - (first[1] + t * dz));
    if (distance > maxDistance) {
      maxDistance = distance;
      farthest = index;
    }
  }
  if (maxDistance <= tolerance) return [first, last];
  return [
    ...simplify(points.slice(0, farthest + 1), tolerance).slice(0, -1),
    ...simplify(points.slice(farthest), tolerance)
  ];
}

function roundPoint([x, z]) {
  return [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
}

function polygonArea(points) {
  return Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0)) / 2;
}

export function createSabonGariDataset(xml) {
  const bounds = projectBounds();
  const { nodes, ways } = parseOsm(xml);
  const roads = [];
  const buildings = [];

  for (const way of ways) {
    const geographicPoints = way.refs.map((ref) => nodes.get(ref)).filter(Boolean);
    if (geographicPoints.length < 2) continue;
    const points = geographicPoints.map(project);
    const highway = way.tags.highway;
    if (DRIVABLE_HIGHWAYS.has(highway)) {
      const fragments = clipPolyline(points, bounds);
      fragments.forEach((fragment, index) => {
        const simplified = simplify(fragment, 0.6).map(roundPoint);
        if (simplified.length < 2) return;
        roads.push({
          id: `way/${way.id}${fragments.length > 1 ? `:${index}` : ''}`,
          name: way.tags.name ?? null,
          highway,
          halfWidth: roadHalfWidthFor(highway, way.tags.name ?? null),
          oneway: way.tags.oneway ?? null,
          points: simplified
        });
      });
    }

    if (RENDERED_BUILDINGS.has(way.tags.building) && way.refs.length >= 4 &&
      way.refs[0] === way.refs[way.refs.length - 1]) {
      const polygon = clipPolygon(points.slice(0, -1), bounds);
      if (polygon.length < 3) continue;
      const simplified = simplify([...polygon, polygon[0]], 0.35)
        .slice(0, -1)
        .map(roundPoint);
      if (simplified.length >= 3 && polygonArea(simplified) >= 4) {
        buildings.push({
          id: `way/${way.id}`,
          kind: way.tags.building,
          points: simplified
        });
      }
    }
  }

  return {
    source: 'OpenStreetMap',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    sourceUrl: `${API_URL}?bbox=${SABON_GARI_BOUNDS.minLon},${SABON_GARI_BOUNDS.minLat},${SABON_GARI_BOUNDS.maxLon},${SABON_GARI_BOUNDS.maxLat}`,
    bounds,
    origin: SABON_GARI_ORIGIN,
    roads: canonicalizeRoads(roads),
    buildings
  };
}

/**
 * Fetch the full bounds in sub-bboxes (the OSM API rejects large requests)
 * and merge nodes/ways by id into one document for the parser.
 */
async function fetchMergedXml(bounds) {
  const nodeElements = new Map();
  const wayElements = new Map();
  const lonSteps = 2;
  const latSteps = 6;
  for (let ix = 0; ix < lonSteps; ix += 1) {
    for (let iy = 0; iy < latSteps; iy += 1) {
      const minLon = bounds.minLon + ((bounds.maxLon - bounds.minLon) * ix) / lonSteps;
      const maxLon = bounds.minLon + ((bounds.maxLon - bounds.minLon) * (ix + 1)) / lonSteps;
      const minLat = bounds.minLat + ((bounds.maxLat - bounds.minLat) * iy) / latSteps;
      const maxLat = bounds.minLat + ((bounds.maxLat - bounds.minLat) * (iy + 1)) / latSteps;
      const xml = await fetch(
        `${API_URL}?bbox=${minLon},${minLat},${maxLon},${maxLat}`,
        { headers: { 'User-Agent': '9jaRoam/0.1 (Sabon Gari map data import)' } }
      ).then(async (response) => {
        if (!response.ok) throw new Error(`OpenStreetMap request failed: ${response.status}`);
        return response.text();
      });
      for (const match of xml.matchAll(/<node\b[^>]*(?:\/>|>[\s\S]*?<\/node>)/g)) {
        const id = / id="([^"]+)"/.exec(match[0])?.[1];
        if (id) nodeElements.set(id, match[0]);
      }
      for (const match of xml.matchAll(/<way\b[^>]*>[\s\S]*?<\/way>/g)) {
        const id = / id="([^"]+)"/.exec(match[0])?.[1];
        if (id) wayElements.set(id, match[0]);
      }
    }
  }
  return `<osm>${[...nodeElements.values()].join('')}${[...wayElements.values()].join('')}</osm>`;
}

async function main() {
  const inputIndex = process.argv.indexOf('--input');
  const outputIndex = process.argv.indexOf('--output');
  const xml = inputIndex >= 0
    ? await readFile(resolve(process.argv[inputIndex + 1]), 'utf8')
    : await fetchMergedXml(SABON_GARI_BOUNDS);
  const outputPath = resolve(outputIndex >= 0 ? process.argv[outputIndex + 1] : OUTPUT_PATH);
  const dataset = createSabonGariDataset(xml);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(dataset)}\n`, 'utf8');
  console.log(`Wrote ${dataset.roads.length} road segments and ${dataset.buildings.length} buildings to ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
