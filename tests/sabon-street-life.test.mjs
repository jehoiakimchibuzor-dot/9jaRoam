import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSabonGariCity } from '../src/game/world/SabonGariCity.ts';
import { createSabonGariRoadNetwork, getSabonGariRoadLines } from '../src/game/world/SabonGariMap.ts';
import { SabonTraffic } from '../src/game/entities/SabonTraffic.ts';
import { Pedestrians } from '../src/game/entities/Pedestrians.ts';

// Canvas stub for the plate/sign texture painters (same as the map suite).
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

// Deterministic Math.random for this suite (traffic kinds/spawns, ped lanes).
let randomState = 987654321;
Math.random = () => {
  randomState = (randomState * 1664525 + 1013904223) >>> 0;
  return randomState / 4294967296;
};

function distanceToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

test('Sabon traffic drives the real network and recycles near the player', () => {
  const scene = new THREE.Scene();
  const traffic = new SabonTraffic(scene, createSabonGariRoadNetwork(), 8);
  assert.equal(traffic.list.length, 8);
  assert.equal(traffic.activeCount, 8);
  const kinds = new Set(traffic.list.map((entry) => entry.kind));
  assert.ok(kinds.size >= 3, `mixed fleet, saw ${[...kinds].join(', ')}`);

  const network = createSabonGariRoadNetwork();
  const player = new THREE.Vector3(-200, 0, 300);
  const starts = traffic.list.map((entry) => entry.rig.group.position.clone());
  for (let i = 0; i < 240; i += 1) {
    traffic.update(0.1, player, null, 0, 0, [], false, 10.25);
  }
  let moved = 0;
  traffic.list.forEach((entry, index) => {
    const pos = entry.rig.group.position;
    assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.z), `${entry.kind} stays finite`);
    let best = Infinity;
    let bestHalf = 0;
    for (const edge of network.edges) {
      const d = distanceToSegment(pos.x, pos.z, edge.ax, edge.az, edge.bx, edge.bz);
      if (d < best) {
        best = d;
        bestHalf = edge.halfWidth;
      }
    }
    assert.ok(best <= bestHalf + 3.5, `${entry.kind} rides its carriageway (off by ${best.toFixed(1)} m)`);
    if (pos.distanceTo(starts[index]) > 3) moved += 1;
  });
  assert.ok(moved >= 4, `${moved} vehicles actually drove`);
  assert.ok(traffic.findNear(player, 300), 'a vehicle can be found near the player');
  assert.equal(traffic.nearestSignal(player), null);
});

test('Sabon pedestrians walk pavements along real streets', () => {
  const scene = new THREE.Scene();
  const city = createSabonGariCity();
  const pedestrians = new Pedestrians(scene, city, 16);
  assert.equal(pedestrians.list.length, 16);
  const player = new THREE.Vector3(-200, 0, 300);
  for (let i = 0; i < 100; i += 1) {
    pedestrians.update(0.1, city, player, null, 10.25);
  }
  const lines = getSabonGariRoadLines();
  for (const ped of pedestrians.list) {
    const pos = ped.group.position;
    assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.z));
    assert.ok(pos.x >= city.worldMinX && pos.x <= city.worldMaxX, 'pedestrian inside tile X');
    assert.ok(pos.z >= city.worldMinZ && pos.z <= city.worldMaxZ, 'pedestrian inside tile Z');
    let best = Infinity;
    let bestHalf = 0;
    for (const line of lines) {
      for (let i = 0; i < line.points.length - 1; i += 1) {
        const d = distanceToSegment(pos.x, pos.z, line.points[i][0], line.points[i][1], line.points[i + 1][0], line.points[i + 1][1]);
        if (d < best) {
          best = d;
          bestHalf = line.halfWidth;
        }
      }
    }
    // Pavement band: within ~14.5 m of a centreline (lane offset is
    // halfWidth+1 on its own street — up to 13 m on primaries — and the
    // nearest street may be narrower) and never deep inside that street's
    // carriageway — except within 20 m of a junction centre, where
    // pedestrians legitimately cross carriageways.
    const nearJunction = createSabonGariRoadNetwork().junctions.some(
      (j) => Math.hypot(pos.x - j.x, pos.z - j.z) < 20
    );
    assert.ok(best <= 14.5 && (nearJunction || best >= bestHalf - 4.5), `${ped.name} walks beside a street (dist ${best.toFixed(1)} m, nearest half ${bestHalf})`);
  }
});

test('Sabon traffic seeds around the player and unseen vehicles keep driving', () => {
  const scene = new THREE.Scene();
  const network = createSabonGariRoadNetwork();
  const traffic = new SabonTraffic(scene, network, 26);
  const player = new THREE.Vector3(-200, 0, 300);
  traffic.update(0.1, player, null, 0, 0, [], false, 10.25);
  const distances = traffic.list.map((v) => Math.hypot(
    v.rig.group.position.x - player.x,
    v.rig.group.position.z - player.z
  ));
  assert.ok(
    distances.every((d) => d <= 400),
    `whole fleet seeded into the recycle band (max ${Math.max(...distances).toFixed(0)} m)`
  );
  const visible = traffic.list.filter((v) => v.visible).length;
  assert.ok(visible >= 3, `${visible} vehicles already visible around the player`);
  // Vehicles beyond the view edge must keep simulating (they stream into
  // view), not freeze where they spawned. Park one entry on an empty road
  // ~300 m out (past the 230 m desktop view distance) and watch it drive.
  const farEdge = network.edges.find((e) => {
    const mx = (e.ax + e.bx) / 2;
    const mz = (e.az + e.bz) / 2;
    const d = Math.hypot(mx - player.x, mz - player.z);
    return d > 280 && d < 320;
  });
  assert.ok(farEdge, 'found a road beyond the view edge for the unseen-vehicle check');
  const unseen = traffic.list[0];
  unseen.edge = farEdge;
  unseen.dirSign = 1;
  unseen.s = Math.hypot(farEdge.bx - farEdge.ax, farEdge.bz - farEdge.az) * 0.5;
  unseen.speed = unseen.cruise;
  unseen.stop = 0;
  traffic.update(0.1, player, null, 0, 0, [], false, 10.25);
  traffic.update(0.1, player, null, 0, 0, [], false, 10.25);
  assert.equal(unseen.visible, false, 'vehicle beyond the view edge is not rendered');
  const before = unseen.rig.group.position.clone();
  for (let i = 0; i < 20; i += 1) traffic.update(0.1, player, null, 0, 0, [], false, 10.25);
  const moved = before.distanceTo(unseen.rig.group.position);
  assert.ok(moved > 1, `unseen vehicle kept driving (${moved.toFixed(1)} m in 2 s)`);
});

test('SabonTraffic honours the Game-facing contract', () => {
  const scene = new THREE.Scene();
  const network = createSabonGariRoadNetwork();
  const traffic = new SabonTraffic(scene, network, 4);
  const entry = traffic.list[0];
  const pos = entry.rig.group.position.clone();
  assert.equal(traffic.contains(entry.rig), true);
  assert.equal(traffic.findNear(pos, 4.2), entry.rig);
  assert.equal(traffic.findNear(new THREE.Vector3(pos.x + 5000, 0, pos.z + 5000), 4.2), null);

  traffic.halt(entry.rig);
  assert.equal(entry.speed, 0);
  traffic.stopNear(pos, 10);
  assert.ok(entry.stop > 0, 'stopNear holds a nearby vehicle');
  traffic.hesitateNear(pos, 10, 0.3, 2);
  assert.ok(entry.hesitation > 0 && entry.hesitationFactor <= 0.3, 'hesitateNear slows without stopping');

  let wreckFired = false;
  traffic.onWreck = () => { wreckFired = true; };
  assert.equal(traffic.damage(entry.rig, 99999), true);
  assert.equal(entry.rig.wrecked, true);
  assert.equal(entry.rig.driver?.visible, false);
  assert.equal(wreckFired, true);
  assert.notEqual(traffic.findNear(pos, 4.2), entry.rig, 'wrecked rigs are not entry candidates');
  assert.equal(traffic.damage(entry.rig, 10), false, 'second damage is a no-op');

  assert.equal(traffic.takeVehicle(entry.rig), true);
  assert.equal(traffic.contains(entry.rig), false);
  assert.equal(traffic.takeVehicle(entry.rig), false, 'takeVehicle removes exactly once');

  const junction = network.junctions[0];
  assert.equal(traffic.nearestSignal(new THREE.Vector3(junction.x, 0, junction.z)), null);
});

test('SabonTraffic recycles far vehicles into the view band', () => {
  const scene = new THREE.Scene();
  const traffic = new SabonTraffic(scene, createSabonGariRoadNetwork(), 8);
  const farPlayer = new THREE.Vector3(1200, 0, 7200);
  traffic.update(0.1, farPlayer, null, 0, 0, [], false, 10.25);
  for (const entry of traffic.list) {
    const d = Math.hypot(entry.rig.group.position.x - farPlayer.x, entry.rig.group.position.z - farPlayer.z);
    assert.ok(d < 300, `${entry.kind} recycled near the player (at ${d.toFixed(0)} m)`);
  }
});
