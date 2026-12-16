import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ExhaustSmoke } from '../src/game/systems/ExhaustSmoke.ts';
import { createVehicle } from '../src/game/entities/VehicleFactory.ts';
import { createBike, createCoach, createDanfo, createJeep, createKeke, createSportCar, createTruck } from '../src/game/entities/Vehicle.ts';

// Canvas stub for the plate textures painted by vehicle builds.
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    fillRect: noop,
    clearRect: noop,
    fillText: noop,
    ellipse: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
    fill: noop,
    stroke: noop,
    arc: noop,
    clip: noop,
    strokeRect: noop,
    rect: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    drawImage: noop,
    measureText: () => ({ width: 0 })
  };
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      return { width: 0, height: 0, getContext: () => context };
    }
  };
}

test('every factory vehicle kind declares exhaust tip anchors', () => {
  for (const kind of ['sports', 'jeep', 'truck', 'bus', 'tricycle', 'motorcycle']) {
    const vehicle = createVehicle(kind);
    assert.ok(vehicle.anchors.exhausts.length > 0, `${kind} has an exhaust anchor`);
    for (const point of vehicle.anchors.exhausts) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z), `${kind} exhaust is a real point`);
    }
  }
  const danfo = createVehicle('bus', { variant: 'danfo' });
  const coach = createVehicle('bus', { variant: 'coach' });
  assert.ok(danfo.anchors.exhausts[0].z < -2, 'danfo exhausts at the rear');
  assert.ok(coach.anchors.exhausts[0].z < -5, 'coach exhausts at the rear');
});

test('drivable rigs carry world-space exhaust anchors behind the vehicle', () => {
  for (const rig of [createSportCar(), createJeep(), createDanfo(), createKeke(), createBike(), createTruck('box'), createCoach()]) {
    assert.ok(rig.exhaustAnchors && rig.exhaustAnchors.length > 0, `${rig.access?.label ?? rig.kind} rig has exhaust anchors`);
    rig.group.updateMatrixWorld(true);
    const forward = new THREE.Vector3(Math.sin(rig.group.rotation.y), 0, Math.cos(rig.group.rotation.y));
    for (const anchor of rig.exhaustAnchors) {
      const world = anchor.getWorldPosition(new THREE.Vector3());
      const offset = world.clone().sub(rig.group.position);
      assert.ok(offset.length() > 0.3, 'anchor sits away from the vehicle centre');
      if (!anchor.userData.exhaustUp) {
        assert.ok(offset.dot(forward) < 0, 'exhaust sits behind the vehicle centre');
      }
    }
  }
  const truck = createTruck('box');
  truck.group.updateMatrixWorld(true);
  const stackTip = truck.exhaustAnchors[0].getWorldPosition(new THREE.Vector3());
  assert.equal(truck.exhaustAnchors[0].userData.exhaustUp, true, 'truck stack flagged upward');
  assert.ok(stackTip.y > 2.4, `truck stack tip is high (y=${stackTip.y.toFixed(2)})`);
  assert.ok(truck.exhaustAnchors[0].userData.smokeDarkness >= 0.7, 'diesel truck smoke is dark');
});

test('smoke puffs spawn with fractional emission credit and fade out', () => {
  const scene = new THREE.Scene();
  const smoke = new ExhaustSmoke(scene);
  const anchor = new THREE.Object3D();
  anchor.position.set(0, 0.3, -2);
  scene.add(anchor);
  const backward = new THREE.Vector3(0, 0, -1);

  smoke.emitFromAnchor(anchor, backward, 5, 0.1, {});
  assert.equal(smoke.aliveCount, 0, 'half a puff of credit spawns nothing yet');
  smoke.emitFromAnchor(anchor, backward, 5, 0.1, {});
  assert.ok(smoke.aliveCount >= 1, 'accumulated credit spawns a puff');

  smoke.emitFromAnchor(anchor, backward, 20, 0.5, { sizeMul: 1.4, darkness: 0.7 });
  smoke.update(0.5);
  assert.ok(smoke.aliveCount > 0, 'puffs live after emission');
  const positions = smoke.points.geometry.getAttribute('position');
  assert.ok(Number.isFinite(positions.getX(0)), 'particle positions are finite');

  smoke.update(4);
  assert.equal(smoke.aliveCount, 0, 'all puffs die after their lifetime');
});
