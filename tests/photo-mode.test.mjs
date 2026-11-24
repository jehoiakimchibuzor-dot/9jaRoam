import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PhotoMode } from '../src/game/systems/PhotoMode.ts';

const settle = (photo, camera) => {
  for (let i = 0; i < 90; i += 1) photo.update(camera, 1 / 60);
};

test('billboard presets frame each screen from its lit side', () => {
  const photo = new PhotoMode();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1000);

  photo.setPreset(0);
  settle(photo, camera);
  assert.equal(photo.presetLabel, 'GANO');
  assert.ok(camera.position.z > 40, `gano camera z=${camera.position.z}`);
  assert.ok(camera.position.y > 10, `gano camera y=${camera.position.y}`);

  photo.setPreset(1);
  settle(photo, camera);
  assert.equal(photo.presetLabel, 'APP');
  assert.ok(camera.position.x > 0, `app camera x=${camera.position.x}`);
  assert.ok(camera.position.y > 10, `app camera y=${camera.position.y}`);
});

test('orbit look stays clamped and presets cycle', () => {
  const photo = new PhotoMode();
  photo.applyLook(0, -10000, 10000);
  assert.ok(photo.pitch <= 1.25 && photo.pitch >= -0.4);
  assert.ok(photo.distance <= 80 && photo.distance >= 5);
  photo.applyLook(0, 10000, -10000);
  assert.ok(photo.pitch >= -0.4);
  assert.ok(photo.distance >= 5);

  photo.setPreset(2);
  assert.equal(photo.presetId, 'skyline');
  photo.cycle(1);
  assert.equal(photo.presetId, 'ganoboard');
});
