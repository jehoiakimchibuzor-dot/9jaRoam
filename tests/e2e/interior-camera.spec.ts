import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors } from './console-errors';
import {
  attachWebglDiagnostics,
  installWebglDiagnostics,
  type WebglDiagnostics
} from './webgl-diagnostics';

async function waitForPageState(
  page: Page,
  check: () => boolean,
  timeout = 120_000,
  label = 'page state'
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(check)) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('interior camera: enter house, room framing, wall avoidance, room transition, exit', async ({ page }) => {
  const { errors } = collectConsoleErrors(page);
  const diagnostics: WebglDiagnostics = { events: [], final: null };
  await installWebglDiagnostics(page, diagnostics);

  await page.addInitScript(() => {
    localStorage.setItem('9ja_roam_onboard_seen', 'true');
    localStorage.setItem('9ja_roam_persona_seen', 'true');
    localStorage.setItem('9ja_roam_session_v1', JSON.stringify({
      id: 'cam-test-guest',
      username: 'Cam Tester',
      isGuest: true,
      avatar: 'street-rebel',
      gender: 'male',
      occupation: 'Hustler',
      joinedAt: '',
      stats: { cash: 150, bank: 2000, missionsCompleted: 0, playTimeMinutes: 0 }
    }));
  });

  await page.goto('/?diag');
  await waitForPageState(
    page,
    () => (window as any).__roam?.game?.running === true,
    180_000,
    'game loop'
  );
  await page.evaluate(() => {
    (window as any).__roam.game.running = false;
  });

  // Enter the nearest house via houseInteriors using a real entrance from city.entrances.
  const entry = await page.evaluate(() => {
    const g = (window as any).__roam.game;
    const door = g.city.entrances.find((d: any) => d.width >= 8 && d.depth >= 10) ?? g.city.entrances[0];
    if (!door) throw new Error('No building entrances found');
    g.player.group.position.set(door.x + door.nx * 1.1, 0, door.z + door.nz * 1.1);
    g.houseInteriors.enter(door);
    g.inside = true;
    g.cameraCtl.yaw = g.player.yaw + Math.PI;
    g.cameraCtl.pitch = 0.22;
    g.cameraCtl.snapNext = true;
    for (let i = 0; i < 30; i++) g.update(1 / 60);
    g.renderer.render(g.scene, g.camera);

    const hi = g.houseInteriors.interior;
    const origin = g.houseInteriors.manager.origin;
    const cam = g.camera.position;
    const p = g.player.group.position;
    const room = g.houseInteriors.getCameraRoom();
    return {
      inside: g.inside,
      bounds: hi.bounds,
      localCam: { x: cam.x - origin.x, y: cam.y - origin.y, z: cam.z - origin.z },
      localPlayer: { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z },
      dist: cam.distanceTo(p),
      roomType: room?.type ?? null,
      roomCount: hi.rooms.length,
    };
  });

  expect(entry.inside).toBe(true);
  expect(entry.localCam.x).toBeGreaterThanOrEqual(entry.bounds.x0);
  expect(entry.localCam.x).toBeLessThanOrEqual(entry.bounds.x1);
  expect(entry.localCam.z).toBeGreaterThanOrEqual(entry.bounds.z0);
  expect(entry.localCam.z).toBeLessThanOrEqual(entry.bounds.z1);
  expect(entry.localCam.y).toBeGreaterThan(0.2);
  expect(entry.localCam.y).toBeLessThan(entry.bounds.maxY);
  expect(entry.dist).toBeLessThan(6);

  await page.screenshot({ path: 'test-results/interior-camera/interior-hall.png' });

  // Test room transition + wall/corner + 360-degree camera rotation.
  const roomAndAngles = await page.evaluate(() => {
    const g = (window as any).__roam.game;
    const hi = g.houseInteriors.interior;
    const origin = g.houseInteriors.manager.origin;
    const b = hi.bounds;
    const targetRoom = hi.rooms.find((r: any) => r.floor === 0 && r.type !== 'hall') ?? hi.rooms[0];

    // Move walker into the center of the target room, then into a corner near a wall.
    const w = g.houseInteriors.walker;
    w.teleport(targetRoom.center.x, 0, targetRoom.center.z);
    g.player.group.position.set(targetRoom.center.x + origin.x, 0, targetRoom.center.z + origin.z);
    for (let i = 0; i < 45; i++) g.update(1 / 60);
    g.renderer.render(g.scene, g.camera);

    const midRoom = g.houseInteriors.getCameraRoom();
    const midCamDist = g.camera.position.distanceTo(g.player.group.position);

    // Sweep 8 yaw angles around the player while standing near a room corner.
    w.teleport(targetRoom.x0 + 0.55, 0, targetRoom.z0 + 0.55);
    g.player.group.position.set(targetRoom.x0 + 0.55 + origin.x, 0, targetRoom.z0 + 0.55 + origin.z);
    let outOfBounds = 0;
    for (let a = 0; a < 8; a++) {
      g.cameraCtl.yaw = (a * Math.PI) / 4;
      for (let i = 0; i < 20; i++) g.update(1 / 60);
      const lx = g.camera.position.x - origin.x;
      const ly = g.camera.position.y - origin.y;
      const lz = g.camera.position.z - origin.z;
      if (lx < b.x0 || lx > b.x1 || lz < b.z0 || lz > b.z1 || ly < 0.1 || ly > b.maxY) {
        outOfBounds++;
      }
    }
    g.renderer.render(g.scene, g.camera);

    return {
      expectedRoomType: targetRoom.type,
      detectedRoomType: midRoom?.type ?? null,
      midCamDist,
      outOfBounds,
    };
  });

  expect(roomAndAngles.detectedRoomType).toBe(roomAndAngles.expectedRoomType);
  expect(roomAndAngles.outOfBounds).toBe(0);

  await page.screenshot({ path: 'test-results/interior-camera/interior-room-corner.png' });

  // Test exit back to street: camera must snap back to street near player (not stuck at 9000,9000).
  const exited = await page.evaluate(() => {
    const g = (window as any).__roam.game;
    g.houseInteriors.exit();
    g.inside = false;
    g.cameraCtl.snapNext = true;
    for (let i = 0; i < 10; i++) g.update(1 / 60);
    g.renderer.render(g.scene, g.camera);
    return {
      inside: g.inside,
      camDist: g.camera.position.distanceTo(g.player.group.position),
      camX: g.camera.position.x,
    };
  });

  expect(exited.inside).toBe(false);
  expect(exited.camDist).toBeLessThan(12);
  expect(Math.abs(exited.camX)).toBeLessThan(5000);

  await page.screenshot({ path: 'test-results/interior-camera/exterior-after-exit.png' });

  await attachWebglDiagnostics(page, diagnostics, errors);
  expect(errors).toEqual([]);
});
