import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionSystem } from '../src/game/systems/CollisionSystem.ts';

const collider = (minX, maxX, minZ, maxZ) => ({ minX, maxX, minZ, maxZ });

test('camera index uses a filtered snapshot and ignores later city additions', () => {
  const system = new CollisionSystem();
  const small = collider(0, 1, 0, 1);
  const large = collider(10, 20, 0, 5);
  const site = { x: 100, z: 100, width: 8, depth: 6 };

  system.buildCameraColliders([small, large], [site]);
  assert.equal(system.cameraColliders.length, 2);
  assert.ok(!system.cameraColliders.includes(small));
  assert.equal(system.cameraGrid.count, 2);

  system.buildCityIndex([small, collider(200, 201, 200, 201)]);
  assert.equal(system.cityGrid.count, 2);
  assert.equal(system.cameraGrid.count, 2);
});

test('query helpers reuse scratch buffers and clear them between calls', () => {
  const system = new CollisionSystem();
  const target = collider(5, 6, 0, 1);
  const cameraTarget = collider(5, 12, 0, 5);
  system.buildCityIndex([target]);
  system.buildCameraColliders([cameraTarget], []);

  assert.deepEqual(system.footCandidates(0, 0, 1), [target]);
  assert.deepEqual(system.carCandidates(5.5, 0.5, 0.1), [target]);
  assert.deepEqual(system.exitCandidates(0, 0, 1), [target]);
  assert.deepEqual(system.cameraCandidates(0, 0, 10, 0, 1), [cameraTarget]);

  assert.deepEqual(system.footCandidates(1000, 1000, 1), []);
  assert.deepEqual(system.carCandidates(1000, 1000, 1), []);
  assert.deepEqual(system.exitCandidates(1000, 1000, 1), []);
  assert.deepEqual(system.cameraCandidates(1000, 1000, 1010, 1000, 1), []);
});

test('obstacleAt returns the reused collider centre vector with the supplied height', () => {
  const system = new CollisionSystem();
  const target = collider(5, 6, 0, 1);

  const first = system.obstacleAt(target, 7);
  assert.equal(first.x, 5.5);
  assert.equal(first.y, 7);
  assert.equal(first.z, 0.5);

  const second = system.obstacleAt(collider(0, 1, 2, 4), 9);
  assert.equal(first, second);
  assert.equal(second.x, 0.5);
  assert.equal(second.y, 9);
  assert.equal(second.z, 3);
});
