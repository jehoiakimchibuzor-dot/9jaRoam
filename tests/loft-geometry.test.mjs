import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildLoftGeometryData } from '../src/game/entities/LoftGeometry.ts';

const stations = [
  { z: 2.16, hw: 0.78, bottom: 0.26, shoulder: 0.48, deck: 0.60 },
  { z: 0, hw: 0.97, bottom: 0.26, shoulder: 0.74, deck: 0.88 },
  { z: -2.12, hw: 0.84, bottom: 0.31, shoulder: 0.60, deck: 0.72 }
];

function normalAt(geometry, index) {
  const normals = geometry.getAttribute('normal');
  return new THREE.Vector3(normals.getX(index), normals.getY(index), normals.getZ(index));
}

test('lofted car shell has outward-facing normals', () => {
  const { positions, indices } = buildLoftGeometryData(stations);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // Station 1, ring point 0 = flat underside.
  const bottom = normalAt(geometry, 10);
  // Station 1, ring point 2 = right side panel.
  const rightSide = normalAt(geometry, 12);
  // Extra centre vertices: front cap then tail cap.
  const frontCap = normalAt(geometry, positions.length / 3 - 2);
  const tailCap = normalAt(geometry, positions.length / 3 - 1);

  assert.ok(bottom.y < 0, `bottom normal should face -Y, got ${bottom.y}`);
  assert.ok(rightSide.x > 0, `right side normal should face +X, got ${rightSide.x}`);
  assert.ok(frontCap.z > 0, `front cap should face +Z, got ${frontCap.z}`);
  assert.ok(tailCap.z < 0, `tail cap should face -Z, got ${tailCap.z}`);
});
