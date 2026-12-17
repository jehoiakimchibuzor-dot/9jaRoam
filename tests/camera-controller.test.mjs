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

test('camera collision ignores colliders below the sightline height band', () => {
  const lowWall = { minX: 4, maxX: 6, minZ: -1, maxZ: 1, minY: 0, maxY: 3 };
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);

  const horizontalDistance = (playerY) => {
    const ctl = new CameraController();
    ctl.yaw = Math.PI / 2;
    ctl.snapNext = true;
    ctl.update(camera, context({
      playerPosition: new THREE.Vector3(0, playerY, 0),
      queryCameraColliders: () => [lowWall]
    }));
    return Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  };

  const grounded = horizontalDistance(0);
  const airborne = horizontalDistance(40);
  assert.ok(grounded < 4, `ground camera should stop at the low wall, reached ${grounded}`);
  assert.ok(airborne > grounded + 1, `high camera should clear the low wall, reached ${airborne}`);
});

test('untagged colliders still block the camera at any height', () => {
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  const ctl = new CameraController();
  ctl.yaw = Math.PI / 2;
  ctl.snapNext = true;
  ctl.update(camera, context({
    playerPosition: new THREE.Vector3(0, 40, 0),
    queryCameraColliders: () => [{ minX: 4, maxX: 6, minZ: -1, maxZ: 1 }]
  }));

  const distance = Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  assert.ok(distance < 4, `site boundary should still block, reached ${distance}`);
});

test('steep sightline ignores a tagged collider below the sloped ray', () => {
  const midWall = { minX: 2.5, maxX: 3.5, minZ: -1, maxZ: 1, minY: 0, maxY: 8 };
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);

  const horizontalDistance = (steep) => {
    const ctl = new CameraController();
    ctl.yaw = Math.PI / 2;
    if (steep) ctl.applyLook(0, -600, 0);
    ctl.snapNext = true;
    ctl.update(camera, context({ queryCameraColliders: () => [midWall] }));
    return Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  };

  const shallow = horizontalDistance(false);
  const steep = horizontalDistance(true);
  assert.ok(shallow < 3.6, `shallow camera should stop at the wall, reached ${shallow}`);
  assert.ok(steep > shallow + 1, `steep sightline should clear the low wall, reached ${steep}`);
});

test('elevated road camera clears a tagged wall below the bridge deck', () => {
  const lowWall = { minX: 4, maxX: 6, minZ: -1, maxZ: 1, minY: 0, maxY: 3 };
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);

  const horizontalDistance = (y) => {
    const ctl = new CameraController();
    ctl.yaw = Math.PI / 2;
    ctl.snapNext = true;
    ctl.update(camera, context({
      mode: 'drive',
      vehicle: vehicle('car', y),
      queryCameraColliders: () => [lowWall]
    }));
    return Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  };

  const ground = horizontalDistance(0);
  const bridge = horizontalDistance(6);
  assert.ok(ground < 4, `ground camera should stop at the wall, reached ${ground}`);
  assert.ok(bridge > ground + 1, `bridge camera should clear the wall, reached ${bridge}`);
});

test('aircraft camera clears tagged ground structures', () => {
  const lowWall = { minX: 4, maxX: 6, minZ: -1, maxZ: 1, minY: 0, maxY: 3 };
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  const ctl = new CameraController();
  ctl.yaw = Math.PI / 2;
  ctl.snapNext = true;
  ctl.update(camera, context({
    mode: 'drive',
    vehicle: vehicle('plane', 12),
    queryCameraColliders: () => [lowWall]
  }));
  const distance = Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  assert.ok(distance > 4, `aircraft camera should not pull in below the flight deck, reached ${distance}`);
});

test('indoor camera adapts distance to room size and never exits building bounds', () => {
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);

  const measureIndoor = (roomW, roomD) => {
    const ctl = new CameraController();
    ctl.snapNext = true;
    ctl.update(camera, context({
      inside: true,
      playerPosition: new THREE.Vector3(0, 0, 0),
      activeInterior: {
        center: new THREE.Vector3(0, 0, 0),
        roomW,
        roomD,
        floorY: 0,
        ceilingY: 3.0,
        buildingMinX: -6,
        buildingMaxX: 6,
        buildingMinZ: -6,
        buildingMaxZ: 6,
      }
    }));
    // Step a few frames so indoorDist converges.
    for (let i = 0; i < 60; i++) {
      ctl.update(camera, context({
        dt: 1 / 60,
        inside: true,
        playerPosition: new THREE.Vector3(0, 0, 0),
        activeInterior: {
          center: new THREE.Vector3(0, 0, 0),
          roomW,
          roomD,
          floorY: 0,
          ceilingY: 3.0,
          buildingMinX: -6,
          buildingMaxX: 6,
          buildingMinZ: -6,
          buildingMaxZ: 6,
        }
      }));
    }
    return Math.hypot(ctl.position.x - ctl.target.x, ctl.position.z - ctl.target.z);
  };

  const smallDist = measureIndoor(2.2, 2.4);
  const largeDist = measureIndoor(8.0, 9.0);
  assert.ok(smallDist < 2.2, `small room should use compact camera distance, got ${smallDist}`);
  assert.ok(largeDist > smallDist + 0.8, `large room (${largeDist}) should frame wider than small room (${smallDist})`);
});

test('indoor camera blocks wall penetration and steers around close walls', () => {
  const camera = new THREE.PerspectiveCamera(58, 1, 0.5, 480);
  const ctl = new CameraController();
  const wallBehind = { minX: -3, maxX: 3, minY: 0, maxY: 3.0, minZ: 0.7, maxZ: 0.9 };
  ctl.snapNext = true;

  for (let i = 0; i < 45; i++) {
    ctl.update(camera, context({
      dt: 1 / 60,
      inside: true,
      playerPosition: new THREE.Vector3(0, 0, 0),
      activeInterior: {
        center: new THREE.Vector3(0, 0, -2),
        roomW: 6,
        roomD: 6,
        floorY: 0,
        ceilingY: 3.0,
        buildingMinX: -3,
        buildingMaxX: 3,
        buildingMinZ: -5,
        buildingMaxZ: 0.9,
      },
      interiorColliders: [wallBehind],
    }));
  }

  assert.ok(ctl.position.z <= 0.7, `camera must stay in front of wallBehind (z=${ctl.position.z})`);
  assert.ok(ctl.position.z >= -4.72, `camera must stay inside building bounds (z=${ctl.position.z})`);
});
