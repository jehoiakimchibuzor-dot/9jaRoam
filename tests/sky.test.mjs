import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Planes } from '../src/game/entities/Planes.ts';
import { Clouds } from '../src/game/entities/Clouds.ts';

test('airliners cruise high above the city', () => {
  const planes = new Planes(new THREE.Scene());
  assert.ok(planes.list.length >= 3, 'ambient airliners exist');
  for (const plane of planes.list) {
    assert.ok(plane.height >= 140, `plane flies at ${plane.height} m`);
    assert.ok(plane.group.scale.x > 2, 'wide-body scale reads as an airliner from the ground');
  }
});

test('plane orbits follow the player area', () => {
  const planes = new Planes(new THREE.Scene());
  const focus = new THREE.Vector3(2000, 0, 3000);
  for (let i = 0; i < 60; i += 1) planes.update(1, focus);
  for (const plane of planes.list) {
    const d = Math.hypot(plane.group.position.x - focus.x, plane.group.position.z - focus.z);
    assert.ok(d < 700, `plane orbits near the player (dist ${d.toFixed(0)} m)`);
    assert.ok(plane.group.position.y >= 140, 'plane stays high while following');
  }
});

test('clouds drift high and wrap around the player', () => {
  const clouds = new Clouds(new THREE.Scene());
  const meshes = clouds.group.children.filter((c) => c.name === 'cloud');
  assert.ok(meshes.length >= 12, `${meshes.length} clouds`);
  for (const mesh of meshes) {
    assert.ok(mesh.position.y >= 160, `cloud altitude ${mesh.position.y.toFixed(0)} m`);
    assert.ok(mesh.scale.x > 10, 'clouds are broad clusters, not specks');
  }
  const focus = new THREE.Vector3(3000, 0, 4000);
  clouds.update(5, focus);
  for (const mesh of meshes) {
    const d = Math.hypot(mesh.position.x - focus.x, mesh.position.z - focus.z);
    assert.ok(d <= 1100, `cloud wrapped near focus (dist ${d.toFixed(0)} m)`);
  }
  // Wind drift: with a static focus the clouds keep moving.
  const before = meshes[0].position.x;
  clouds.update(10, focus);
  assert.notEqual(meshes[0].position.x, before, 'clouds drift with the wind');
});
