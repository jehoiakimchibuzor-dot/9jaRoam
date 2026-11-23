import test from 'node:test';
import assert from 'node:assert/strict';
import { SpatialGrid } from '../src/game/systems/SpatialGrid.ts';

const box = (minX, maxX, minZ, maxZ) => ({ minX, maxX, minZ, maxZ });

test('query returns only colliders in the searched cells', () => {
  const grid = new SpatialGrid(10);
  const near = box(0, 5, 0, 5);
  const far = box(100, 105, 100, 105);
  grid.insert(near);
  grid.insert(far);

  assert.deepEqual(grid.query(-1, 6, -1, 6), [near]);
  assert.equal(grid.query(-1, 6, -1, 6).length, 1);
  assert.equal(grid.count, 2);
});

test('a collider spanning many cells is returned only once', () => {
  const grid = new SpatialGrid(10);
  const longWall = box(-50, 50, -5, 5);
  grid.insert(longWall);

  const found = grid.query(-1, 1, -1, 1);
  assert.equal(found.length, 1);
  assert.equal(found[0], longWall);
});

test('radius queries and reusable output arrays work across negative coordinates', () => {
  const grid = new SpatialGrid(10);
  const target = box(-25, -15, -25, -15);
  grid.insert(target);

  const out = [];
  grid.queryRadius(-20, -20, 2, out);
  assert.deepEqual(out, [target]);

  out.length = 0;
  grid.queryRadius(20, 20, 2, out);
  assert.deepEqual(out, []);
});

test('clear removes all indexed entries', () => {
  const grid = new SpatialGrid(10);
  grid.insert(box(0, 1, 0, 1));
  grid.clear();
  assert.equal(grid.count, 0);
  assert.deepEqual(grid.query(-5, 5, -5, 5), []);
});

test('a reused output array is cleared by each query', () => {
  const grid = new SpatialGrid(10);
  grid.insert(box(0, 1, 0, 1));
  const out = [box(50, 51, 50, 51)];

  grid.query(-5, 5, -5, 5, out);
  assert.equal(out.length, 1);

  grid.query(40, 60, 40, 60, out);
  assert.equal(out.length, 0);
});
