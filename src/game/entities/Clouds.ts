import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Clouds — low-poly cumulus clusters drifting high over the city.
 * Each cloud is a few flattened icosahedron blobs merged into one mesh;
 * a seeded layout (no Math.random in generation) is shared across three
 * geometry variants. Clouds drift with a light wind and wrap around a
 * box centred on the player, so the sky is populated anywhere on the
 * tile without travelling with the camera.
 */

function seededRandom(seedText: string): () => number {
  let a = 2166136261 >>> 0;
  for (let i = 0; i < seedText.length; i += 1) {
    a ^= seedText.charCodeAt(i);
    a = Math.imul(a, 16777619) >>> 0;
  }
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloudGeometry(seed: string): THREE.BufferGeometry {
  const rnd = seededRandom(seed);
  const parts: THREE.BufferGeometry[] = [];
  const blobs = 4 + Math.floor(rnd() * 3);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < blobs; i += 1) {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    dummy.position.set(
      (i - (blobs - 1) / 2) * (0.55 + rnd() * 0.3),
      (rnd() - 0.5) * 0.16,
      (rnd() - 0.5) * 0.35
    );
    dummy.rotation.set(0, rnd() * Math.PI, 0);
    dummy.scale.set(0.75 + rnd() * 0.55, 0.32 + rnd() * 0.16, 0.55 + rnd() * 0.35);
    dummy.updateMatrix();
    geo.applyMatrix4(dummy.matrix);
    parts.push(geo);
  }
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged ?? new THREE.IcosahedronGeometry(1, 1);
}

interface CloudCell {
  mesh: THREE.Mesh;
  /** Offset from the focus, metres (drifts with wind, wrapped). */
  ox: number;
  oz: number;
  /** Drift speed multiplier per cloud. */
  drift: number;
}

const WRAP = 750;
const WIND_X = 2.6;

export class Clouds {
  readonly group = new THREE.Group();
  private readonly cells: CloudCell[] = [];

  constructor(scene: THREE.Scene) {
    this.group.name = 'clouds';
    const geometries = [cloudGeometry('cloud-a'), cloudGeometry('cloud-b'), cloudGeometry('cloud-c')];
    const material = new THREE.MeshStandardMaterial({
      color: 0xf6f9fc,
      roughness: 1,
      metalness: 0,
      flatShading: true,
      transparent: true,
      opacity: 0.94
    });
    const rnd = seededRandom('sabon-gari-clouds');
    for (let i = 0; i < 15; i += 1) {
      const mesh = new THREE.Mesh(geometries[i % geometries.length], material);
      mesh.name = 'cloud';
      const scale = 26 + rnd() * 30;
      mesh.scale.set(scale, scale * (0.8 + rnd() * 0.3), scale * (0.55 + rnd() * 0.3));
      mesh.rotation.y = rnd() * Math.PI * 2;
      mesh.frustumCulled = false;
      const cell: CloudCell = {
        mesh,
        ox: (rnd() - 0.5) * WRAP * 2,
        oz: (rnd() - 0.5) * WRAP * 2,
        drift: 0.75 + rnd() * 0.5
      };
      mesh.position.set(cell.ox, 175 + rnd() * 75, cell.oz);
      this.cells.push(cell);
      this.group.add(mesh);
    }
    scene.add(this.group);
  }

  update(dt: number, focus?: THREE.Vector3 | null): void {
    if (!focus) return;
    const wind = Math.max(0, dt) * WIND_X;
    for (const cell of this.cells) {
      cell.ox += wind * cell.drift;
      const relX = wrapOffset(cell.ox - focus.x);
      const relZ = wrapOffset(cell.oz - focus.z);
      cell.mesh.position.x = focus.x + relX;
      cell.mesh.position.z = focus.z + relZ;
    }
  }
}

function wrapOffset(value: number): number {
  const range = WRAP * 2;
  let wrapped = (value + WRAP) % range;
  if (wrapped < 0) wrapped += range;
  return wrapped - WRAP;
}
