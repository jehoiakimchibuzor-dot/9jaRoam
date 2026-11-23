export interface LoftStation {
  /** Distance along the car, front positive. Stations run front → rear. */
  z: number;
  /** Half width at this station. */
  hw: number;
  /** Underside height. */
  bottom: number;
  /** Crease where the side panel meets the shoulder. */
  shoulder: number;
  /** Top of the body / deck. */
  deck: number;
  /** Slight crown on the top surface. */
  crown?: number;
}

/** 10-point cross-section: underside, rocker, side, shoulder, deck crown. */
export function loftRing(s: LoftStation): Array<[number, number]> {
  const rocker = s.bottom + Math.min(0.12, (s.shoulder - s.bottom) * 0.28);
  const crown = s.crown ?? 0.035;
  return [
    [0, s.bottom],
    [s.hw * 0.7, s.bottom],
    [s.hw, rocker],
    [s.hw, s.shoulder],
    [s.hw * 0.93, s.deck],
    [0, s.deck + crown],
    [-s.hw * 0.93, s.deck],
    [-s.hw, s.shoulder],
    [-s.hw, rocker],
    [-s.hw * 0.7, s.bottom]
  ];
}

/**
 * Build the raw position/index data for a lofted car shell.
 *
 * The station list is written front → rear, so consecutive stations have
 * decreasing z. With this ring order that makes the natural triangle winding
 * point inward. Swapping the last two indices of every triangle restores
 * outward normals, which matters because the paint materials are FrontSide.
 */
export function buildLoftGeometryData(stations: LoftStation[]): {
  positions: number[];
  indices: number[];
} {
  const rings = stations.map(loftRing);
  const perRing = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < stations.length; i += 1) {
    for (const [x, y] of rings[i]) positions.push(x, y, stations[i].z);
  }

  // Side walls between consecutive stations.
  for (let i = 0; i < stations.length - 1; i += 1) {
    for (let j = 0; j < perRing; j += 1) {
      const a = i * perRing + j;
      const b = i * perRing + ((j + 1) % perRing);
      const c = (i + 1) * perRing + j;
      const d = (i + 1) * perRing + ((j + 1) % perRing);
      indices.push(a, b, c, b, d, c);
    }
  }

  // Triangle-fan caps at the nose and tail.
  const frontCenter = positions.length / 3;
  const fs = stations[0];
  positions.push(0, (fs.bottom + fs.deck) / 2, fs.z);
  for (let j = 0; j < perRing; j += 1) {
    indices.push(frontCenter, (j + 1) % perRing, j);
  }

  const tailCenter = positions.length / 3;
  const ts = stations[stations.length - 1];
  positions.push(0, (ts.bottom + ts.deck) / 2, ts.z);
  const rearBase = (stations.length - 1) * perRing;
  for (let j = 0; j < perRing; j += 1) {
    indices.push(tailCenter, rearBase + j, rearBase + ((j + 1) % perRing));
  }

  // Stations run front → rear, so reverse every triangle to face outward.
  for (let i = 0; i < indices.length; i += 3) {
    const swap = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = swap;
  }

  return { positions, indices };
}
