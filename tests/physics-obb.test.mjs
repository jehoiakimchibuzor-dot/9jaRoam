import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  colliderBlocksPoint,
  pushOutColliders,
  segmentBlocked,
  rayWallDistance
} from '../src/game/systems/Physics.ts';
import { vehicleOverlap } from '../src/game/entities/Vehicle.ts';

// 45° rotated square half-extent 5 centred at origin. Its AABB is
// [-7.07, 7.07]^2, but the true diamond footprint leaves the AABB corners
// free — collision must not block there.
const S = Math.SQRT1_2;
const rotated = {
  minX: -7.07, maxX: 7.07, minZ: -7.07, maxZ: 7.07,
  minY: 0, maxY: 5,
  obb: { cx: 0, cz: 0, hx: 5, hz: 5, ux: S, uz: S }
};

test('OBB collider leaves AABB corner triangles free', () => {
  // (6.5, 6.5) is inside the AABB but outside the rotated square.
  assert.equal(colliderBlocksPoint(rotated, 6.5, 6.5, 0.2), false);
  const point = new THREE.Vector3(6.5, 1, 6.5);
  pushOutColliders([rotated], point, 0.2);
  assert.deepEqual([point.x, point.z], [6.5, 6.5], 'corner point is not pushed');
});

test('OBB push-out resolves along the local axis', () => {
  // (3,3) is inside the diamond: local coords (4.24, 0). Push should move it
  // out along local X to |lx| = 5 + radius.
  const point = new THREE.Vector3(3, 1, 3);
  pushOutColliders([rotated], point, 0.3);
  const lx = point.x * S + point.z * S;
  assert.ok(Math.abs(lx - 5.3) < 1e-6, `pushed to local edge (lx=${lx})`);
});

test('segmentBlocked and rayWallDistance respect OBBs', () => {
  // Segment passing through the AABB corner region only: misses the diamond.
  assert.equal(segmentBlocked([rotated], 6.5, 5.5, 5.5, 6.5), false);
  // Segment through the centre is blocked.
  assert.equal(segmentBlocked([rotated], -10, 0, 10, 0), true);
  const hit = rayWallDistance(
    [rotated],
    new THREE.Vector3(-10, 1, 0),
    new THREE.Vector3(1, 0, 0),
    30,
    0,
    3
  );
  // Diamond vertex toward -x is at (-7.07, 0): entry at 10 - 7.07 = 2.93.
  assert.ok(Math.abs(hit - (10 - 5 * Math.SQRT2)) < 0.05, `ray entry ${hit}`);
  const miss = rayWallDistance(
    [rotated],
    new THREE.Vector3(6.5, 1, 6.5),
    new THREE.Vector3(1, 0, 0),
    30,
    0,
    3
  );
  assert.equal(miss, 30, 'ray in the AABB corner triangle misses the OBB');
});

test('car-vs-OBB uses the correct axes (long thin walls stay thin)', () => {
  // Wall along X at origin: hx 5 (along ux=1,uz=0), hz 0.375. Game derives
  // yawB = atan2(-uz, ux) so widthB measures along ux. A car beside the wall
  // (not in front of it) must NOT collide; the swapped-axis bug made the
  // wall 5 m thick perpendicular to itself — the invisible-blocker report.
  const yawB = Math.atan2(-0, 1);
  const beside = vehicleOverlap(new THREE.Vector3(4, 0, 3), 0, 1.8, 4, new THREE.Vector3(0, 0, 0), yawB, 10, 0.75);
  assert.equal(beside, null, 'car beside the thin wall is free');
  const against = vehicleOverlap(new THREE.Vector3(0, 0, 2), 0, 1.8, 4, new THREE.Vector3(0, 0, 0), yawB, 10, 0.75);
  assert.ok(against, 'car nose into the wall collides');
  // Rotated wall (45°): same convention via yawB = atan2(-uz, ux).
  const yawB45 = Math.atan2(-S, S);
  const clear45 = vehicleOverlap(new THREE.Vector3(6, -6, 0), 0, 1.8, 4, new THREE.Vector3(0, 0, 0), yawB45, 10, 0.75);
  assert.equal(clear45, null, 'car clear of the rotated wall is free');
});

test('plain AABB colliders keep their previous behaviour', () => {
  const box = { minX: -2, maxX: 2, minZ: -2, maxZ: 2 };
  assert.equal(colliderBlocksPoint(box, 1.9, 1.9, 0.2), true);
  assert.equal(colliderBlocksPoint(box, 2.5, 0, 0.2), false);
  const point = new THREE.Vector3(1.5, 1, 0);
  pushOutColliders([box], point, 0.3);
  assert.ok(Math.abs(point.x - 2.3) < 1e-9 || Math.abs(point.z - 2.3) < 1e-9, 'AABB push-out still works');
});
