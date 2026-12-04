import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { collectConsoleErrors } from './console-errors';

/**
 * W1 verification: canonical road topology, phantom-road rejection, junction
 * continuity and genuine two-way vehicle traversal of the Lake Chad bridge.
 */

const SHOTS = path.join(process.env.TEMP || 'C:\\Windows\\Temp', 'opencode', 'w1-shots');

async function waitForGame(page: Page, timeout = 180_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(() => Boolean((window as any).__roam?.game?.running))) return;
    } catch { /* still constructing */ }
    await page.waitForTimeout(200);
  }
  throw new Error('Timed out waiting for the game loop');
}

interface DriveSample {
  t: number;
  x: number;
  y: number;
  z: number;
  speed: number;
  layer: string;
  water: boolean;
}

async function driveLakeBridge(
  page: Page,
  startZ: number,
  yaw: number,
  frames: number
): Promise<DriveSample[]> {
  return page.evaluate(({ startZ, yaw, frames }) => {
    const g: any = (window as any).__roam.game;
    const car: any = g.drivableVehicles[0];
    car.group.position.set(1000, 0, startZ);
    car.group.rotation.y = yaw;
    car.fuel = car.maxFuel || 100;
    car.wrecked = false;
    g.activeVehicle = car;
    g.mode = 'drive';
    g.carYaw = yaw;
    g.carSpeed = 0;
    g.playerRoadLayer = 'ground';
    car.group.userData.roadLayer = 'ground';
    g.input.state.gasHeld = true;
    g.input.state.moveX = 0;
    g.input.state.reverseHeld = false;
    g.input.state.dHeld = false;
    g.input.state.sprintHeld = false;
    const samples: DriveSample[] = [];
    for (let i = 0; i < frames; i += 1) {
      // The real GAS button is held continuously; re-assert it each simulated
      // frame because UI mode syncs can reset transient input state.
      g.input.state.gasHeld = true;
      g.update(1 / 60);
      if (i % 120 === 0 || i === frames - 1) {
        const p = car.group.position;
        const layer = String(car.group.userData.roadLayer || 'ground');
        samples.push({
          t: Math.round(i / 60),
          x: Math.round(p.x * 100) / 100,
          y: Math.round(p.y * 100) / 100,
          z: Math.round(p.z * 100) / 100,
          speed: Math.round(g.carSpeed),
          layer,
          water: g.city.waterAt(p.x, p.z, 'z', p.y, layer) !== null
        });
      }
    }
    g.input.state.gasHeld = false;
    return samples;
  }, { startZ, yaw, frames });
}

async function shot(
  page: Page,
  name: string,
  pos: [number, number, number],
  look: [number, number, number],
  fov = 60,
  far = 2000
): Promise<void> {
  await page.evaluate(({ pos, look, fov, far }) => {
    const g: any = (window as any).__roam.game;
    g.camera.position.set(pos[0], pos[1], pos[2]);
    g.camera.fov = fov;
    g.camera.far = far;
    g.camera.updateProjectionMatrix();
    g.camera.lookAt(look[0], look[1], look[2]);
    g.renderer.render(g.scene, g.camera);
  }, { pos, look, fov, far });
  await page.waitForTimeout(200);
  await page.locator('#scene').screenshot({ path: path.join(SHOTS, name + '.png') });
}

test('canonical road network, junctions and two-way Lake Chad traversal', async ({ page }) => {
  const { errors } = collectConsoleErrors(page);
  fs.mkdirSync(SHOTS, { recursive: true });

  await page.addInitScript(() => {
    localStorage.setItem('9ja_roam_onboard_seen', 'true');
    localStorage.setItem('9ja_roam_persona_seen', 'true');
    localStorage.setItem('9ja_roam_session_v1', JSON.stringify({
      id: 'w1-guest', username: 'Road Audit', isGuest: true, avatar: 'street-rebel',
      gender: 'male', occupation: 'Hustler', joinedAt: '',
      stats: { cash: 150, bank: 2000, missionsCompleted: 0, playTimeMinutes: 0 }
    }));
    sessionStorage.setItem('__w1', '1');
  });

  await page.goto('/?diag=smoke', { waitUntil: 'commit' });
  await waitForGame(page);
  await page.evaluate(() => { (window as any).__roam.game.running = false; });

  const topology = await page.evaluate(() => {
    const city: any = (window as any).__roam.game.city;
    return {
      issues: city.validateRoadNetwork(),
      edges: city.roadNetwork.edges.length,
      junctions: city.roadNetwork.junctions.length,
      crossings: city.roadNetwork.crossings.length,
      phantomRoad: city.isRoad(700, -336),
      realRoad: city.isRoad(64, -12),
      lakeRoad: city.isRoad(1000, 1000),
      auditedJunction: city.roadNetwork.junctions.some((j: any) => j.x === 64 && j.z === -12)
    };
  });
  expect(topology.issues, JSON.stringify(topology.issues)).toEqual([]);
  expect(topology.edges).toBeGreaterThan(20);
  expect(topology.junctions).toBeGreaterThan(20);
  expect(topology.crossings).toBe(8);
  expect(topology.phantomRoad).toBe(false);
  expect(topology.realRoad).toBe(true);
  expect(topology.lakeRoad).toBe(true);
  expect(topology.auditedJunction).toBe(true);

  // Mapped roads must come from the same network; no phantom road in either panel.
  const miniPresent = await page.evaluate(() => {
    (window as any).__roam.game.maps.drawMinimap();
    return Boolean(document.getElementById('minimap'));
  });
  expect(miniPresent).toBe(true);
  await page.locator('#minimap').screenshot({ path: path.join(SHOTS, 'minimap.png') });

  const mapPresent = await page.evaluate(() => {
    const g: any = (window as any).__roam.game;
    g.maps.setWorldMapOpen(true);
    g.maps.drawWorldMap();
    return Boolean(document.getElementById('world-map-canvas'));
  });
  expect(mapPresent).toBe(true);
  await page.locator('#world-map-canvas').screenshot({ path: path.join(SHOTS, 'world-map.png') });
  await page.evaluate(() => { (window as any).__roam.game.maps.setWorldMapOpen(false); });

  await shot(page, 'junction-64--12', [92, 16, -4], [64, 0, -12]);
  await shot(page, 'junction-208-128', [236, 18, 140], [208, 0, 128]);
  await shot(page, 'bridge-north-approach', [1000, 32, 500], [1000, 8, 700], 65);
  await shot(page, 'bridge-south-approach', [1000, 32, 1500], [1000, 8, 1300], 65);

  const northbound = await driveLakeBridge(page, 560, 0, 2700);
  await page.evaluate(() => {
    const car: any = (window as any).__roam.game.drivableVehicles[0];
    car.group.position.set(1000, 18.08, 1000);
    car.group.rotation.y = 0;
  });
  await shot(page, 'vehicle-on-bridge-northbound', [1018, 24, 970], [1000, 18, 1000], 60);
  const southbound = await driveLakeBridge(page, 1420, Math.PI, 2800);
  await page.evaluate(() => {
    const car: any = (window as any).__roam.game.drivableVehicles[0];
    car.group.position.set(1000, 18.08, 1000);
    car.group.rotation.y = Math.PI;
  });
  await shot(page, 'vehicle-on-bridge-southbound', [1018, 24, 1030], [1000, 18, 1000], 60);

  for (const [name, samples] of [['north', northbound], ['south', southbound]] as const) {
    const onDeck = samples.filter((s) => s.z >= 660 && s.z <= 1340);
    expect(onDeck.length, `${name}: reached deck`).toBeGreaterThan(4);
    expect(onDeck.every((s) => s.layer === 'lake-high-bridge'), `${name}: elevated layer`).toBe(true);
    expect(onDeck.every((s) => s.y > 0.5), `${name}: deck height`).toBe(true);
    expect(onDeck.every((s) => !s.water), `${name}: no water contact`).toBe(true);
    expect(onDeck.some((s) => s.speed > 18), `${name}: no speed collapse`).toBe(true);
  }
  expect(northbound[northbound.length - 1].z).toBeGreaterThan(1380);
  expect(southbound[southbound.length - 1].z).toBeLessThan(620);
  expect(northbound[northbound.length - 1].layer).toBe('ground');
  expect(southbound[southbound.length - 1].layer).toBe('ground');

  await test.info().attach('w1-bridge-traversal', {
    body: JSON.stringify({ topology, northbound, southbound }, null, 2),
    contentType: 'application/json'
  });

  expect(errors).toEqual([]);
});
