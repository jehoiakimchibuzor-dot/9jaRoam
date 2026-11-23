import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  colliderOverlapsY,
  pushOutColliders,
  rayWallDistance,
  segmentBlocked
} from '../src/game/systems/Physics.ts';

const box = (extra = {}) => ({ minX: -1, maxX: 1, minZ: -1, maxZ: 1, ...extra });

test('untagged colliders stay vertically infinite', () => {
  const collider = box();
  assert.equal(colliderOverlapsY(collider, 100, 101), true);

  const point = new THREE.Vector3(0, 100, 0);
  pushOutColliders([collider], point, 0.3);
  assert.equal(point.x, -1.3);
});

test('tagged colliders only push actors inside their height band', () => {
  const collider = box({ minY: 0, maxY: 3 });
  assert.equal(colliderOverlapsY(collider, 1, 2.5), true);
  assert.equal(colliderOverlapsY(collider, 10, 11), false);

  const above = new THREE.Vector3(0, 10, 0);
  pushOutColliders([collider], above, 0.3);
  assert.equal(above.x, 0);

  const inside = new THREE.Vector3(0, 1, 0);
  pushOutColliders([collider], inside, 0.3);
  assert.equal(inside.x, -1.3);
});

test('ray casts skip tagged colliders outside the shot height band', () => {
  const building = { minX: 4, maxX: 6, minZ: -1, maxZ: 1, minY: 0, maxY: 12 };
  const dir = new THREE.Vector3(1, 0, 0);

  const groundShot = new THREE.Vector3(0, 1, 0);
  assert.equal(rayWallDistance([building], groundShot, dir, 20), 4);

  const airShot = new THREE.Vector3(0, 40, 0);
  assert.equal(rayWallDistance([building], airShot, dir, 20, 39.75, 40.25), 20);
});

test('segment blocking accepts an explicit height band', () => {
  const wall = { minX: 4, maxX: 6, minZ: -1, maxZ: 1, minY: 0, maxY: 3 };
  assert.equal(segmentBlocked([wall], 0, 0, 10, 0), true);
  assert.equal(segmentBlocked([wall], 0, 0, 10, 0, 10, 11), false);
});
