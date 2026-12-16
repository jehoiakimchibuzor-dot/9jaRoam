import * as THREE from 'three';
import type { Collider } from '../world/City';

const DEFAULT_ACTOR_HEIGHT = 1.75;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Optional Y bounds are opt-in: a collider without them stays vertically
 * infinite, exactly as before. Tagged colliders only apply at overlapping
 * heights, so a bridge deck ignores the buildings underneath it.
 */
export function colliderOverlapsY(
  collider: Collider,
  minY: number,
  maxY: number,
  epsilon = 0.05
): boolean {
  const cMin = collider.minY ?? -Infinity;
  const cMax = collider.maxY ?? Infinity;
  return cMax >= minY - epsilon && cMin <= maxY + epsilon;
}

export function colliderBlocksPoint(collider: Collider, x: number, z: number, radius: number): boolean {
  if (collider.obb) {
    const o = collider.obb;
    const dx = x - o.cx;
    const dz = z - o.cz;
    const lx = dx * o.ux + dz * o.uz;
    const lz = -dx * o.uz + dz * o.ux;
    return Math.abs(lx) < o.hx + radius && Math.abs(lz) < o.hz + radius;
  }
  return (
    x > collider.minX - radius &&
    x < collider.maxX + radius &&
    z > collider.minZ - radius &&
    z < collider.maxZ + radius
  );
}

function segmentHitsBox(
  ax: number, az: number, bx: number, bz: number,
  minX: number, maxX: number, minZ: number, maxZ: number
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  let tMin = 0;
  let tMax = 1;
  if (Math.abs(dx) < 0.000001) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const t1 = (minX - ax) / dx;
    const t2 = (maxX - ax) / dx;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  }
  if (Math.abs(dz) < 0.000001) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const t1 = (minZ - az) / dz;
    const t2 = (maxZ - az) / dz;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  }
  return tMax >= tMin && tMax >= 0 && tMin <= 1;
}

export function pushOutColliders(
  colliders: readonly Collider[],
  point: THREE.Vector3,
  radius: number,
  minY = point.y,
  maxY = point.y + DEFAULT_ACTOR_HEIGHT
): void {
  for (const c of colliders) {
    if (!colliderOverlapsY(c, minY, maxY)) continue;
    if (!colliderBlocksPoint(c, point.x, point.z, radius)) continue;
    if (c.obb) {
      const o = c.obb;
      const dx = point.x - o.cx;
      const dz = point.z - o.cz;
      const lx = dx * o.ux + dz * o.uz;
      const lz = -dx * o.uz + dz * o.ux;
      const penX = o.hx + radius - Math.abs(lx);
      const penZ = o.hz + radius - Math.abs(lz);
      if (penX < penZ) {
        const s = lx >= 0 ? 1 : -1;
        point.x += o.ux * s * penX;
        point.z += o.uz * s * penX;
      } else {
        const s = lz >= 0 ? 1 : -1;
        point.x += -o.uz * s * penZ;
        point.z += o.ux * s * penZ;
      }
      continue;
    }
    const dl = point.x - (c.minX - radius);
    const dr = c.maxX + radius - point.x;
    const db = point.z - (c.minZ - radius);
    const df = c.maxZ + radius - point.z;
    const min = Math.min(dl, dr, db, df);
    if (min === dl) point.x = c.minX - radius;
    else if (min === dr) point.x = c.maxX + radius;
    else if (min === db) point.z = c.minZ - radius;
    else point.z = c.maxZ + radius;
  }
}

export function segmentBlocked(
  colliders: readonly Collider[],
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minY = -Infinity,
  maxY = Infinity
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  for (const c of colliders) {
    if (!colliderOverlapsY(c, minY, maxY)) continue;
    if (c.obb) {
      const o = c.obb;
      const toLocal = (x: number, z: number): [number, number] => {
        const dx = x - o.cx;
        const dz = z - o.cz;
        return [dx * o.ux + dz * o.uz, -dx * o.uz + dz * o.ux];
      };
      const [lax, laz] = toLocal(ax, az);
      const [lbx, lbz] = toLocal(bx, bz);
      if (segmentHitsBox(lax, laz, lbx, lbz, -o.hx, o.hx, -o.hz, o.hz)) return true;
      continue;
    }
    let tMin = 0;
    let tMax = 1;
    if (Math.abs(dx) < 0.000001) {
      if (ax < c.minX || ax > c.maxX) continue;
    } else {
      const t1 = (c.minX - ax) / dx;
      const t2 = (c.maxX - ax) / dx;
      tMin = Math.max(tMin, Math.min(t1, t2));
      tMax = Math.min(tMax, Math.max(t1, t2));
    }
    if (Math.abs(dz) < 0.000001) {
      if (az < c.minZ || az > c.maxZ) continue;
    } else {
      const t1 = (c.minZ - az) / dz;
      const t2 = (c.maxZ - az) / dz;
      tMin = Math.max(tMin, Math.min(t1, t2));
      tMax = Math.min(tMax, Math.max(t1, t2));
    }
    if (tMax >= tMin && tMax >= 0 && tMin <= 1) return true;
  }
  return false;
}

export function hasLineOfSight(
  colliders: readonly Collider[],
  from: THREE.Vector3,
  to: THREE.Vector3
): boolean {
  return !segmentBlocked(colliders, from.x, from.z, to.x, to.z);
}

export function hasLineOfSightY(
  colliders: readonly Collider[],
  from: THREE.Vector3,
  to: THREE.Vector3,
  minY: number,
  maxY: number
): boolean {
  return !segmentBlocked(colliders, from.x, from.z, to.x, to.z, minY, maxY);
}

/**
 * Optional `originY`/`endY` narrow the Y test to the sloped sightline over the
 * collider's actual XZ entry/exit interval. Callers that omit them keep the
 * earlier conservative height-band behaviour.
 */
export function rayWallDistance(
  colliders: readonly Collider[],
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  maxRange: number,
  minY = -Infinity,
  maxY = Infinity,
  originY?: number,
  endY?: number
): number {
  if (maxRange <= 0) return maxRange;
  let nearest = maxRange;
  for (const c of colliders) {
    if (!colliderOverlapsY(c, minY, maxY)) continue;
    let tMin = -Infinity;
    let tMax = Infinity;

    if (c.obb) {
      const o = c.obb;
      const relX = origin.x - o.cx;
      const relZ = origin.z - o.cz;
      const ox = relX * o.ux + relZ * o.uz;
      const oz = -relX * o.uz + relZ * o.ux;
      const ddx = dir.x * o.ux + dir.z * o.uz;
      const ddz = -dir.x * o.uz + dir.z * o.ux;
      if (Math.abs(ddx) < 0.000001) {
        if (ox < -o.hx || ox > o.hx) continue;
      } else {
        const tx1 = (-o.hx - ox) / ddx;
        const tx2 = (o.hx - ox) / ddx;
        tMin = Math.max(tMin, Math.min(tx1, tx2));
        tMax = Math.min(tMax, Math.max(tx1, tx2));
      }
      if (Math.abs(ddz) < 0.000001) {
        if (oz < -o.hz || oz > o.hz) continue;
      } else {
        const tz1 = (-o.hz - oz) / ddz;
        const tz2 = (o.hz - oz) / ddz;
        tMin = Math.max(tMin, Math.min(tz1, tz2));
        tMax = Math.min(tMax, Math.max(tz1, tz2));
      }
    } else if (Math.abs(dir.x) < 0.000001) {
      if (origin.x < c.minX || origin.x > c.maxX) continue;
    } else {
      const tx1 = (c.minX - origin.x) / dir.x;
      const tx2 = (c.maxX - origin.x) / dir.x;
      tMin = Math.max(tMin, Math.min(tx1, tx2));
      tMax = Math.min(tMax, Math.max(tx1, tx2));
    }
    if (!c.obb) {
      if (Math.abs(dir.z) < 0.000001) {
        if (origin.z < c.minZ || origin.z > c.maxZ) continue;
      } else {
        const tz1 = (c.minZ - origin.z) / dir.z;
        const tz2 = (c.maxZ - origin.z) / dir.z;
        tMin = Math.max(tMin, Math.min(tz1, tz2));
        tMax = Math.min(tMax, Math.max(tz1, tz2));
      }
    }

    if (tMax < 0 || tMin > tMax || tMin > maxRange) continue;
    if (originY !== undefined && endY !== undefined) {
      // The ray is linear, so testing the Y values at both ends of the XZ
      // overlap covers every height the sightline reaches inside the collider
      // without sampling or allocating per frame.
      const enter = clamp(Math.max(tMin, 0), 0, maxRange);
      const exit = clamp(Math.min(tMax, maxRange), 0, maxRange);
      const yEnter = originY + ((endY - originY) * enter) / maxRange;
      const yExit = originY + ((endY - originY) * exit) / maxRange;
      if (!colliderOverlapsY(c, Math.min(yEnter, yExit), Math.max(yEnter, yExit))) continue;
    }
    const t = Math.max(0, tMin);
    if (t < nearest) nearest = t;
  }
  return nearest;
}
