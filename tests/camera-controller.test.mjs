import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraController } from '../src/game/systems/CameraController.ts';

const approx = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`);

function context(overrides = {}) {
  return {
    dt: 1 / 60,
    mode: 'foot',
    inside: false,
    activeInterior: null,
    playerPosition: new THREE.Vector3(0, 0, 0),
    playerCrouched: false,
    vehicle: null,
    isBike: false,
    nitroBoostInput: 0,
    interiorCeiling: 3.8,
    queryCameraColliders: () => [],
    ...overrides
  };
}

function vehicle(kind, y = 0, cameraHeight = 1.75) {
  const rig = { kind, group: new THREE.Group(), access: { cameraHeight } };
  rig.group.position.set(0, y, 0);
  return rig;
}

test('applyLook keeps pitch and distance inside their clamps', () => {
  const ctl = new CameraController();
  ctl.applyLook(100, -1000, 100);
  approx(ctl.pitch, 1.25);
  approx(ctl.distance, 14);

  ctl.applyLook(0, 1000, -100);
  approx(ctl.pitch, -0.35);
  approx(ctl.distance, 2.2);
});

test('steep downward look lifts the camera over tall scenery', () => {
  const ctl = new CameraController();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1000);
  ctl.applyLook(0, -600, 0);
  ctl.snapNext = true;
  ctl.update(camera, context());
  assert.ok(camera.position.y > 15, `camera only reached y=${camera.position.y}`);
});

test('forward follows the camera yaw', () => {
  const ctl = new CameraController();
  ctl.yaw = Math.PI / 2;
  const forward = ctl.forward();
  approx(forward.x, -1);
  approx(forward.z, 0);
});

test('shake caps and decays', () => {
  const ctl = new CameraController();
  ctl.addShake(3, 0.95);
  approx(ctl.shake, 0.95);
  ctl.decayShake(0.1);
  approx(ctl.shake, 0.78);
  ctl.decayShake(10);
  approx(ctl.shake, 0);
});

test('snapped foot update targets the player and keeps the base FOV', () => {
  const ctl = new CameraController();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  ctl.snapNext = true;

  ctl.update(camera, context({ playerPosition: new THREE.Vector3(10, 0, 20) }));

  assert.deepEqual(ctl.target.toArray(), [10, 1.5, 20]);
  approx(camera.position.distanceTo(ctl.position), 0);
  approx(camera.fov, 58);
  assert.equal(ctl.snapNext, false);
});

test('bridge blending applies to road vehicles but not aircraft', () => {
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  const horizontalDistance = (kind, y) => {
    const ctl = new CameraController();
    ctl.snapNext = true;
    ctl.update(camera, context({
      mode: 'drive',
      vehicle: vehicle(kind, y, 1.75),
      isBike: false
    }));
    return Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  };

  // Road vehicles ease the boom out as they climb a bridge or ramp.
  assert.ok(horizontalDistance('car', 6) > horizontalDistance('car', 0));
  // Aircraft keep a fixed boom, so altitude does not change the framing.
  approx(horizontalDistance('plane', 6), horizontalDistance('plane', 0));
});

test('interior updates clamp the camera inside the room and under the ceiling', () => {
  const ctl = new CameraController();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  ctl.snapNext = true;

  ctl.update(camera, context({
    inside: true,
    activeInterior: { center: new THREE.Vector3(0, 0, 0), roomW: 6, roomD: 4 }
  }));

  assert.ok(Math.abs(ctl.position.x) <= 2.45 + 1e-9);
  assert.ok(Math.abs(ctl.position.z) <= 1.45 + 1e-9);
  assert.ok(ctl.position.y <= 3.35 + 1e-9);
});

test('tall interiors let the camera rise above the normal ceiling', () => {
  const ctl = new CameraController();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  ctl.applyLook(0, -1000, 0);
  ctl.snapNext = true;

  ctl.update(camera, context({
    inside: true,
    playerPosition: new THREE.Vector3(0, 3.64, 0),
    activeInterior: {
      center: new THREE.Vector3(0, 0, 0),
      roomW: 60,
      roomD: 34,
      ceilingY: 7.6
    }
  }));

  approx(ctl.position.y, 7.15);
});
