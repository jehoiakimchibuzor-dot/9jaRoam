import * as THREE from 'three';
import type { Collider } from '../world/City';
import { SpatialGrid } from './SpatialGrid.ts';

export interface CameraSiteBounds {
  x: number;
  z: number;
  width: number;
  depth: number;
}

/**
 * Owns the static collider indexes and their allocation-free queries.
 *
 * Gameplay decisions (damage, camera shake, audio, wanted level) stay in the
 * caller. The camera index is deliberately built from a pre-interior snapshot
 * while the city index is built after interiors add their shell colliders.
 */
export class CollisionSystem {
  readonly cameraColliders: Collider[] = [];
  readonly cityGrid = new SpatialGrid<Collider>(32);
  readonly cameraGrid = new SpatialGrid<Collider>(32);

  private readonly footScratch: Collider[] = [];
  private readonly carScratch: Collider[] = [];
  private readonly exitScratch: Collider[] = [];
  private readonly cameraScratch: Collider[] = [];
  private readonly obstacle = new THREE.Vector3();

  buildCameraColliders(colliders: readonly Collider[], sites: readonly CameraSiteBounds[]): void {
    this.cameraColliders.length = 0;
    for (const collider of colliders) {
      if (Math.max(collider.maxX - collider.minX, collider.maxZ - collider.minZ) >= 3.2) {
        this.cameraColliders.push(collider);
      }
    }
    for (const site of sites) {
      this.cameraColliders.push({
        minX: site.x - site.width / 2,
        maxX: site.x + site.width / 2,
        minZ: site.z - site.depth / 2,
        maxZ: site.z + site.depth / 2
      });
    }
    this.cameraGrid.clear();
    for (const collider of this.cameraColliders) this.cameraGrid.insert(collider);
  }

  buildCityIndex(colliders: readonly Collider[]): void {
    this.cityGrid.clear();
    for (const collider of colliders) this.cityGrid.insert(collider);
  }

  footCandidates(x: number, z: number, radius: number): readonly Collider[] {
    return this.cityGrid.queryRadius(x, z, radius + 1, this.footScratch);
  }

  carCandidates(x: number, z: number, reach: number): readonly Collider[] {
    return this.cityGrid.queryRadius(x, z, reach, this.carScratch);
  }

  exitCandidates(x: number, z: number, radius: number): readonly Collider[] {
    return this.cityGrid.queryRadius(x, z, radius + 1, this.exitScratch);
  }

  cameraCandidates(ax: number, az: number, bx: number, bz: number, pad: number): readonly Collider[] {
    return this.cameraGrid.query(
      Math.min(ax, bx) - pad,
      Math.max(ax, bx) + pad,
      Math.min(az, bz) - pad,
      Math.max(az, bz) + pad,
      this.cameraScratch
    );
  }

  obstacleAt(collider: Collider, y: number): THREE.Vector3 {
    return this.obstacle.set(
      (collider.minX + collider.maxX) / 2,
      y,
      (collider.minZ + collider.maxZ) / 2
    );
  }
}
