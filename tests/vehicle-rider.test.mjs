import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createAzureGTCar,
  createBike,
  createDanfo,
  createKeke,
  createLuxuryCar,
  createMaverickHelicopter,
  createPoliceCar,
  createSedan,
  createShamalJet,
  createSportCar,
  createStuntPlane,
  setVehicleCrewVisible
} from '../src/game/entities/Vehicle.ts';
import { Player } from '../src/game/entities/Player.ts';
import { DEFAULT_PLAYER_APPEARANCE } from '../src/game/entities/PlayerAppearance.ts';

// Vehicle decals and headlight washes paint onto a canvas in the browser.
// The rig maths needs no pixels, so give Node a harmless canvas stub.
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const context = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    fillRect() {},
    clearRect() {},
    fillText() {},
    measureText: () => ({ width: 0 })
  };
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      return { width: 0, height: 0, getContext: () => context };
    }
  };
}

const point = (object, x = 0, y = 0, z = 0) =>
  object.localToWorld(new THREE.Vector3(x, y, z));
const nearest = (points, target) =>
  Math.min(...points.map((candidate) => candidate.distanceTo(target)));

function seatedBike() {
  const bike = createBike(0xd43a2a);
  // Faces skip their canvas texture when there is no document; the bike rig
  // only needs the canvas stub for its painted decals.
  const canvasDocument = globalThis.document;
  delete globalThis.document;
  const player = new Player(DEFAULT_PLAYER_APPEARANCE);
  globalThis.document = canvasDocument;
  // Game.vehicleLocalToWorld treats the already-scaled access point as a
  // world-space offset; it does not apply the vehicle group's scale twice.
  const seat = bike.access.seat;
  const cos = Math.cos(bike.group.rotation.y);
  const sin = Math.sin(bike.group.rotation.y);
  player.group.position.set(
    bike.group.position.x + seat.x * cos + seat.z * sin,
    bike.group.position.y + seat.y,
    bike.group.position.z - seat.x * sin + seat.z * cos
  );
  player.group.rotation.y = bike.group.rotation.y;
  player.setRiding(true);
  player.ridePose(0);
  bike.group.updateMatrixWorld(true);
  player.group.updateMatrixWorld(true);
  return { bike, player };
}

test('okada seat puts the full player body on the saddle with hands and boots on the controls', () => {
  const { bike, player } = seatedBike();
  const rig = player.rig;
  const saddle = point(bike.group, 0, 0.94, -0.38);
  const bars = [-0.28, 0.28].map((x) => point(bike.group, x, 1.06, 0.13));
  const pegs = [-0.33, 0.33].map((x) => point(bike.group, x, 0.62, 0.01));
  const hands = [
    point(rig.leftElbow, 0, -0.28, 0),
    point(rig.rightElbow, 0, -0.28, 0)
  ];
  const feet = [
    point(rig.leftKnee, 0, -0.39, 0),
    point(rig.rightKnee, 0, -0.39, 0)
  ];

  assert.ok(point(rig.torso).distanceTo(saddle) < 0.1, 'hips sit on the saddle');
  for (const hand of hands) {
    assert.ok(nearest(bars, hand) < 0.12, 'both hands reach a bar grip');
  }
  for (const boot of feet) {
    assert.ok(nearest(pegs, boot) < 0.12, 'both boots reach a foot peg');
  }
  assert.ok(hands[0].x > hands[1].x, 'left hand splays to its own side of the bars');
  assert.ok(feet[0].x > feet[1].x, 'left leg splays around the tank instead of crossing it');

  // A steering input must lean the torso without pulling hands or boots off.
  player.ridePose(0.8);
  player.group.updateMatrixWorld(true);
  assert.ok(Math.abs(rig.torso.rotation.y) > 0.05, 'steering turns the shoulders');
});

test('the generic okada rider is a full straddled body in one draw call', () => {
  const { bike } = seatedBike();
  const meshes = bike.driver.children.filter((child) => child.isMesh);
  assert.equal(meshes.length, 1, 'driver stays merged for the low-draw-call budget');
  assert.equal(bike.driver.visible, true, 'NPC bikers show their own body');

  bike.group.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(bike.driver);
  const bars = [-0.28, 0.28].map((x) => point(bike.group, x, 1.06, 0.13));
  const pegs = [-0.33, 0.33].map((x) => point(bike.group, x, 0.62, 0.01));
  for (const control of [...bars, ...pegs]) {
    assert.ok(bounds.containsPoint(control), 'rider geometry covers the bars and pegs');
  }
  assert.ok(bounds.max.y - bounds.min.y > 1.2, 'rider is a full body, not a floating head');
});

test('every drivable rig exposes scaled passenger seats and a boarding point', () => {
  const rigs = [
    createDanfo(),
    createSedan(),
    createLuxuryCar(),
    createKeke(),
    createBike(),
    createSportCar(),
    createAzureGTCar(),
    createShamalJet(),
    createMaverickHelicopter(),
    createStuntPlane()
  ];
  for (const rig of rigs) {
    const access = rig.access;
    assert.ok(access, 'drivable rigs keep their access descriptor');
    assert.ok(access.passengerEntry instanceof THREE.Vector3, 'passenger entry is a point');
    assert.ok(access.passengerLabel, 'passenger boarding has a label');
    assert.ok(access.seats && access.seats.length >= 2, 'at least two passenger seats');
    for (const seat of access.seats) {
      assert.ok(
        [seat.x, seat.y, seat.z].every(Number.isFinite),
        'seats are finite local offsets'
      );
    }
  }
  // Police cars are deliberately access-free, so they stay save-compatible.
  assert.equal(createPoliceCar().access, undefined);
});

test('the airliner is full size with usable scaled camera height and boarding range', () => {
  const jet = createShamalJet();
  assert.equal(jet.group.scale.x, 4.3, 'airliner uses the full-size scale');
  assert.ok(Math.abs(jet.length - 71) < 1, 'about 71 m long after scaling');
  assert.ok(Math.abs(jet.width - 64.5) < 1, 'about 64 m wingspan after scaling');
  assert.ok(jet.access.cameraHeight >= 10 && jet.access.cameraHeight <= 12, 'camera stays usable');
  assert.ok(
    jet.access.interactionRange >= 14 && jet.access.interactionRange <= 18,
    'boarding range stays reasonable'
  );
  assert.ok(jet.access.seats.length >= 6 && jet.access.seats.length <= 8, 'a full cabin');
  assert.ok(
    Math.abs(jet.access.passengerEntry.x - -2.6 * 4.3) < 1e-6,
    'passenger entry scales with the shell'
  );
  assert.ok(
    Math.abs(jet.access.seats[0].x - -0.55 * 4.3) < 1e-6,
    'cabin seats scale with the shell'
  );
});

test('crew visibility toggles the driver and any merged cabin passengers', () => {
  for (const rig of [createDanfo(), createShamalJet()]) {
    const passengers = rig.group.userData.passengers;
    assert.ok(Array.isArray(passengers) && passengers.length > 0, 'cabin bodies exist');
    for (const passenger of passengers) {
      assert.equal(
        passenger.children.filter((child) => child.isMesh).length,
        1,
        'each passenger stays one draw call'
      );
    }

    setVehicleCrewVisible(rig, false, 0);
    assert.equal(rig.driver.visible, false);
    assert.ok(passengers.every((passenger) => !passenger.visible));

    setVehicleCrewVisible(rig, true, 1);
    assert.equal(rig.driver.visible, true);
    assert.deepEqual(
      passengers.map((passenger) => passenger.visible),
      passengers.map((_, index) => index < 1)
    );

    setVehicleCrewVisible(rig, false, passengers.length);
    assert.equal(rig.driver.visible, false);
    assert.ok(passengers.every((passenger) => passenger.visible));
  }

  // Rigs without passenger meshes still compile and toggle their driver.
  const bike = createBike();
  setVehicleCrewVisible(bike, false, 3);
  assert.equal(bike.driver.visible, false);
  setVehicleCrewVisible(bike, true, 3);
  assert.equal(bike.driver.visible, true);
});
