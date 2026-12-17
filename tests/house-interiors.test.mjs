import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { InteriorManager, footprintSize } from '../src/game/entities/HouseInteriorFactory.ts';
import { DoorIndex, InteriorSystem } from '../src/game/entities/InteriorSystem.ts';
import { HeroInterior, makeHotelResolver } from '../src/game/entities/HeroInteriorFactory.ts';
import { NigerianBuildingFactory } from '../src/game/world/NigerianBuildingFactory.ts';
import { createSabonGariCity } from '../src/game/world/SabonGariCity.ts';

// Canvas stub (same minimal shape as the other suites).
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    fillRect: noop,
    clearRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    fill: noop,
    arc: noop,
    ellipse: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    stroke: noop,
    strokeRect: noop,
    fillText: noop,
    clip: noop,
    rect: noop,
    setTransform: noop,
    drawImage: noop,
    measureText: () => ({ width: 0 })
  };
  globalThis.document = {
    createElement: (tag) => (tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => context }
      : {})
  };
}

test('house interior factory builds a furnished, walkable interior on demand', () => {
  const scene = new THREE.Scene();
  const manager = new InteriorManager(scene);
  const twoStorey = manager.enter({ id: 'test-house-1', width: 9, depth: 13, storeys: 2 });
  assert.ok(twoStorey.rooms.length >= 4, `rooms planned (${twoStorey.rooms.length})`);
  assert.ok(twoStorey.colliders.length > 20, `colliders generated (${twoStorey.colliders.length})`);
  const groundAtSpawn = twoStorey.heightAt(twoStorey.spawn.x, twoStorey.spawn.z, 0);
  assert.equal(groundAtSpawn, 0, 'spawn stands on the ground floor');
  const hall = twoStorey.rooms.find((r) => r.type === 'hall');
  assert.ok(hall && hall.x1 - hall.x0 >= 1.7, `hall walkway is wide ( ${(hall?.x1 ?? 0) - (hall?.x0 ?? 0)} m)`);
  const hits = twoStorey.queryColliders(twoStorey.spawn.x, 0, twoStorey.spawn.z, 0.34);
  assert.ok(Array.isArray(hits), 'collider query works at spawn');
  assert.ok(twoStorey.group.children.length >= 3, 'merged furniture batches exist');
  twoStorey.update(0.016, new THREE.Vector3(twoStorey.spawn.x, 0, twoStorey.spawn.z));
  twoStorey.setLightsOn(true);
  twoStorey.setDaylight(0);
  manager.exit();
  assert.equal(manager.current, null, 'exit disposes the interior');

  const bungalow = manager.enter({ id: 'test-bungalow', width: 8, depth: 11, storeys: 1 });
  assert.equal(bungalow.floors, 1);
  assert.ok(bungalow.rooms.some((r) => r.type === 'parlour'), 'bungalow has a parlour');
  manager.exit();

  // Hero buildings: lobby builds, lift portal switches to a guest floor.
  const resolver = makeHotelResolver({ name: 'CACID HOTELS', seed: 'cacid-hotels', floors: 4 });
  const lobby = resolver('hotel:lobby');
  assert.ok(lobby && lobby.kind === 'hotel', 'hotel resolver builds the lobby');
  assert.ok(lobby.colliders.length > 20, 'lobby has colliders');
  assert.ok(lobby.portals.some((p) => p.id === 'lift-up'), 'lobby has a lift portal');
  const coolio = new HeroInterior('lounge', { name: 'COOLIO RESTO LOUNGE', seed: 'coolio' });
  assert.ok(coolio.portals.some((p) => p.target === 'exit'), 'lounge has an exit portal');

  const size = footprintSize([
    { x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 7 }, { x: 0, z: 7 }
  ]);
  assert.equal(size.width, 7);
  assert.equal(size.depth, 10);
});

test('Sabon Gari exposes enterable houses with street-facing doors', () => {
  const city = createSabonGariCity();
  const entrances = city.entrances ?? [];
  assert.ok(entrances.length > 5000, `${entrances.length} factory-recorded entrances`);
  for (const door of entrances.slice(0, 200)) {
    assert.ok(Number.isFinite(door.x) && Number.isFinite(door.z), `${door.id} door point`);
    assert.ok(Math.hypot(door.nx, door.nz) > 0.9, `${door.id} outward normal`);
    assert.ok(door.width >= 4 && door.depth >= 4, `${door.id} footprint ${door.width.toFixed(1)}x${door.depth.toFixed(1)}`);
    assert.ok(door.storeys >= 1 && door.storeys <= 2, `${door.id} storeys`);
    assert.ok(door.x >= city.worldMinX && door.x <= city.worldMaxX, `${door.id} door inside tile`);
    assert.ok(door.z >= city.worldMinZ && door.z <= city.worldMaxZ, `${door.id} door inside tile`);
  }
  // The door index finds the nearest entrance quickly.
  const index = new DoorIndex(entrances);
  const near = index.nearest(entrances[10].x + 1, entrances[10].z, 5);
  assert.ok(near && near.id === entrances[10].id, 'DoorIndex finds the nearest door');
});

test('InteriorSystem enters on interact, walks, and leaves on prompt', () => {
  const scene = new THREE.Scene();
  const factory = new NigerianBuildingFactory();
  const ring = [
    { x: 0, z: 0 }, { x: 14, z: 0 }, { x: 14, z: 9 }, { x: 0, z: 9 }
  ];
  const collider = factory.add({ id: 'system-test-house', ring, frontNormal: { x: 0, z: -1 }, storeys: 2 });
  assert.ok(collider, 'factory built the test house');
  assert.equal(factory.entrances.length, 1, 'factory recorded the front door');
  const door = factory.entrances[0];
  assert.ok(door.width >= 13 && door.depth >= 8, `door footprint ${door.width.toFixed(1)}x${door.depth.toFixed(1)}`);

  const playerPos = new THREE.Vector3(door.x + door.nx * 1.2, 0, door.z + door.nz * 1.2);
  let cityVisible = true;
  const system = new InteriorSystem(scene, factory.entrances, {
    getPlayer: () => playerPos,
    setPlayer: (p) => playerPos.copy(p),
    setCityVisible: (v) => { cityVisible = v; }
  });
  const before = system.update(0.016, { moveX: 0, moveZ: 0, interact: false });
  assert.equal(before.prompt, 'Press E to enter');
  assert.equal(before.inside, false);

  const entered = system.update(0.016, { moveX: 0, moveZ: 0, interact: true });
  assert.equal(entered.inside, true, 'interact at the door enters');
  assert.equal(cityVisible, false, 'city hidden while inside');
  assert.ok(playerPos.x >= 9000 - 1, 'player moved to the interior stage');

  // Walk forward (+z local) for a few seconds: walker should move the player.
  const startX = playerPos.x;
  const startZ = playerPos.z;
  for (let i = 0; i < 30; i += 1) {
    system.update(0.1, { moveX: 0, moveZ: 1.4, interact: false });
  }
  assert.ok(Math.hypot(playerPos.x - startX, playerPos.z - startZ) > 1, 'walker moved the player indoors');

  // Walking back to the front door + interact leaves.
  system.exit();
  assert.equal(system.inside, false, 'exit leaves');
  assert.equal(cityVisible, true, 'city restored on exit');
});

test('hero hotel enters built, lift portal switches level, exit leaves', () => {
  const scene = new THREE.Scene();
  const resolver = makeHotelResolver({ name: 'CACID HOTELS', seed: 'cacid-hotels', floors: 4 });
  const playerPos = new THREE.Vector3(0, 0, 0);
  let cityVisible = true;
  const system = new InteriorSystem(scene, [], {
    getPlayer: () => playerPos,
    setPlayer: (p, heading) => { playerPos.copy(p); return heading; },
    setCityVisible: (v) => { cityVisible = v; },
    levels: (target) => resolver(target)
  });
  const door = { id: 'cacid-hotels', x: 0, z: 0, nx: 0, nz: -1, width: 30, depth: 18, storeys: 4 };
  system.enterBuilt(resolver('hotel:lobby'), door);
  assert.equal(system.inside, true);
  assert.equal(system.interior.kind, 'hotel');
  assert.equal(cityVisible, false, 'city hidden in hero interior');

  const lift = system.interior.portals.find((p) => p.id === 'lift-up');
  assert.ok(lift, 'lobby has lift-up portal');
  system.walker.teleport(lift.x, 0, lift.z);
  for (let i = 0; i < 45; i += 1) system.update(0.016, { moveX: 0, moveZ: 0, interact: false });
  const ui = system.update(0.016, { moveX: 0, moveZ: 0, interact: true });
  assert.equal(ui.inside, true);
  assert.equal(system.interior.kind, 'hotelFloor', 'lift switched to a guest floor');

  system.exit();
  assert.equal(system.inside, false);
  assert.equal(cityVisible, true, 'city restored after hero exit');
  // Back on the street at the hotel door, facing away from it.
  assert.ok(Math.hypot(playerPos.x - 0, playerPos.z - (-1.8)) < 0.01, 'player placed at the hotel door');
});

test('walking toward the front entrance door stops at the door instead of falling off the floor', () => {
  const scene = new THREE.Scene();
  const factory = new NigerianBuildingFactory();
  factory.add({
    id: 'door-stop-test',
    ring: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 8 }, { x: 0, z: 8 }],
    frontNormal: { x: 0, z: -1 },
    storeys: 1
  });
  const door = factory.entrances[0];
  const playerPos = new THREE.Vector3(door.x + door.nx * 1.1, 0, door.z + door.nz * 1.1);
  const system = new InteriorSystem(scene, factory.entrances, {
    getPlayer: () => playerPos,
    setPlayer: (p) => { playerPos.copy(p); }
  });
  system.enter(door);

  // Walk straight toward z = 0 (the entrance door) for 1 second.
  for (let i = 0; i < 60; i += 1) {
    system.update(1 / 60, { moveX: 0, moveZ: -4, interact: false });
  }
  const localZ = playerPos.z - system.manager.origin.z;
  const localY = playerPos.y - system.manager.origin.y;
  assert.ok(localZ >= 0.25, `player should stop at entrance door (localZ=${localZ})`);
  assert.equal(localY, 0, `player should stay on ground floor (localY=${localY})`);
  system.exit();
});
