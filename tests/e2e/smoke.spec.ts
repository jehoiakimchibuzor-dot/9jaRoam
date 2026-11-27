import { expect, test, type Page } from '@playwright/test';

/**
 * The game owns requestAnimationFrame, so Playwright's default rAF polling can
 * starve while a software-rendered city frame is in progress. Poll from JS on
 * a short timer instead; the rest of this suite steers the same loop manually.
 */
async function waitForPageState(
  page: Page,
  check: () => boolean,
  timeout = 90_000,
  label = 'page state'
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(check)) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/**
 * Wait until gameplay is live, then stop requestAnimationFrame. Every assertion
 * steps update() manually, so a live SwiftShader render loop only competes with
 * Playwright and lengthens the suite without adding coverage.
 */
async function bootAndFreezeGame(page: Page, label: string): Promise<void> {
  await waitForPageState(
    page,
    () => (window as any).__roam?.game?.running === true,
    180_000,
    `${label} game loop`
  );
  await page.evaluate(() => {
    (window as any).__roam.game.running = false;
  });
}

/**
 * End-to-end guard for the regressions that keep reaching production:
 * walk vs run, skydiving limb signs, firing, vehicle entry, and save/restore.
 * The game loop is stepped manually because rAF is throttled in a hidden tab.
 */
test('boot → walk → run → air pose → fire → drive → save → restore', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  // Fresh restored guest on first load; keep the session across the reload.
  // The intro DOM is static while the enlarged city is still constructing, so
  // seed a complete guest identity and verify the restored gameplay boot
  // instead of racing the splash/onboarding state machine under SwiftShader.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__smoke_seeded')) {
      localStorage.setItem('9ja_roam_onboard_seen', 'true');
      localStorage.setItem('9ja_roam_persona_seen', 'true');
      localStorage.setItem('9ja_roam_session_v1', JSON.stringify({
        id: 'smoke-guest',
        username: 'Smoke Roamer',
        isGuest: true,
        avatar: 'street-rebel',
        gender: 'male',
        occupation: 'Hustler',
        joinedAt: '',
        stats: { cash: 150, bank: 2000, missionsCompleted: 0, playTimeMinutes: 0 }
      }));
      sessionStorage.setItem('__smoke_seeded', '1');
    }
  });

  await test.step('boot through the restored guest flow', async () => {
    // The load event waits on the software-rendered first frame of the enlarged
    // city. Commit navigation plus a gameplay-state check keep this bounded.
    await page.goto('/?diag=smoke', { waitUntil: 'commit' });
    await bootAndFreezeGame(page, 'initial boot');
  });

  await test.step('collision index and Y bounds are active', async () => {
    const stats = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      return {
        indexed: g.cityColliderGrid.count,
        total: g.city.colliders.length,
        yTagged: g.city.colliders.filter((c: any) => Number.isFinite(c.maxY)).length,
        cameraIndexed: g.cameraColliderGrid.count
      };
    });
    expect(stats.indexed).toBe(stats.total);
    expect(stats.yTagged).toBeGreaterThan(0);
    expect(stats.cameraIndexed).toBeGreaterThan(0);
  });

  await test.step('no elevated deck geometry survives over the west-bay crossings', async () => {
    const deck = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const crossings = [g.city.crossZs[2], g.city.crossZs[4]];
      const raisedColliders = g.city.colliders.filter((c: any) => {
        if (c.maxX < -480 || c.minX > -136) return false;
        if (!Number.isFinite(c.minY) || c.minY < 2) return false;
        return crossings.some((cz: number) => c.maxZ >= cz - 12.6 && c.minZ <= cz + 12.6);
      });
      let raisedSlabs = 0;
      g.city.group.traverse((object: any) => {
        if (!object.isInstancedMesh || !object.instanceMatrix) return;
        const values = object.instanceMatrix.array as Float32Array;
        for (let i = 0; i < values.length; i += 16) {
          const x = values[i + 12];
          const y = values[i + 13];
          const z = values[i + 14];
          const sx = Math.abs(values[i]);
          const sz = Math.abs(values[i + 10]);
          if (
            y > 7 && y < 11 && sx > 150 && sz > 15 &&
            crossings.some((cz: number) => Math.abs(z - cz) < 1)
          ) raisedSlabs += 1;
        }
      });
      return { raisedColliders: raisedColliders.length, raisedSlabs };
    });
    expect(deck.raisedColliders).toBe(0);
    expect(deck.raisedSlabs).toBe(0);
  });

  const underpass = await test.step('flat bay decks stay visible under every cross street', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const crossings = [g.city.crossZs[2], g.city.crossZs[4]];
      const slabs: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number }> = [];
      g.city.group.traverse((object: any) => {
        if (!object.isInstancedMesh || !object.instanceMatrix) return;
        const values = object.instanceMatrix.array as Float32Array;
        for (let i = 0; i < values.length; i += 16) {
          const x = values[i + 12];
          const y = values[i + 13];
          const z = values[i + 14];
          const sx = Math.abs(values[i]);
          const sy = Math.abs(values[i + 5]);
          const sz = Math.abs(values[i + 10]);
          if (
            Math.abs(y + 0.25) < 0.01 && sx > 150 && sy > 0.4 && sy < 0.6 && sz > 15 &&
            crossings.some((cz: number) => Math.abs(z - cz) < 0.01)
          ) slabs.push({ x, y, z, sx, sy, sz });
        }
      });
      return { slabs: slabs.length, sample: slabs.slice(0, 2) };
    })
  );

  expect(underpass.slabs).toBeGreaterThanOrEqual(2);

  const lakeCrossing = await test.step('Lake Chad has a real elevated bridge with tall piers', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const surfaces = {
        ground: g.city.roadSurfaceAt(1000, 1000, 'z', 'ground'),
        legacy: g.city.roadSurfaceAt(1000, 1000, 'z', 'lake-flyover'),
        deck: g.city.roadSurfaceAt(1000, 1000, 'z', 'lake-high-bridge')
      };
      let highBlocks = 0;
      let rails = 0;
      g.city.group.traverse((object: any) => {
        if (!object.isInstancedMesh || !object.instanceMatrix) return;
        const values = object.instanceMatrix.array as Float32Array;
        for (let i = 0; i < values.length; i += 16) {
          const x = values[i + 12];
          const y = values[i + 13];
          const z = values[i + 14];
          const sx = Math.abs(values[i]);
          const sz = Math.abs(values[i + 10]);
          if (x <= 985 || x >= 1015 || z <= 900 || z >= 1100) continue;
          if (y > 7) highBlocks += 1;
          if (y > 16 && y < 20 && sx < 0.3 && sz < 0.3) rails += 1;
        }
      });
      return { surfaces, highBlocks, rails };
    })
  );

  expect(lakeCrossing.surfaces.ground.layer).toBe('ground');
  expect(lakeCrossing.surfaces.ground.height).toBeLessThan(0);
  expect(lakeCrossing.surfaces.legacy.layer).toBe('ground');
  expect(lakeCrossing.surfaces.legacy.height).toBeLessThan(0);
  expect(lakeCrossing.surfaces.deck.layer).toBe('lake-high-bridge');
  expect(lakeCrossing.surfaces.deck.height).toBeGreaterThan(17);
  expect(lakeCrossing.highBlocks).toBeGreaterThan(2);
  expect(lakeCrossing.rails).toBeGreaterThan(2);

  const southState = await test.step('a second full city sits dry south of Lake Chad', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const city = g.city;
      const southBuildings = city.buildings.filter((b: any) => b.minZ > 1480 && b.maxZ < 2520);
      return {
        worldMaxZ: city.worldMaxZ,
        district: city.districtAt(0, 2000),
        roadHeight: city.groundHeightAt(0, 2000),
        pavementHeight: city.groundHeightAt(20, 2000),
        water: city.waterAt(0, 2000),
        connectorRoad: city.isRoad(468, 1512),
        connectorDry: city.waterAt(1120, 1390),
        crossZs: city.crossZs.filter((z: number) => z > 1480 && z < 2520),
        buildings: southBuildings.length
      };
    })
  );

  expect(southState.worldMaxZ).toBeGreaterThan(2520);
  expect(southState.district).toBe('South Lake State');
  expect(southState.roadHeight).toBeLessThan(0.1);
  expect(southState.pavementHeight).toBeGreaterThan(0.1);
  expect(southState.water).toBeNull();
  expect(southState.connectorRoad).toBe(true);
  expect(southState.connectorDry).toBeNull();
  expect(southState.crossZs.length).toBe(7);
  expect(southState.buildings).toBeGreaterThan(50);

  await test.step('the third city grid, pitches and checkpoints are live', async () => {
    const world = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const city = g.city;
      const newBuildings = city.buildings.filter((b: any) => b.minZ > 2900 && b.maxZ < 3600);
      return {
        crossZs: city.crossZs.filter((z: number) => z > 2560 && z < 3600).length,
        newBuildings: newBuildings.length,
        connector: city.isRoad(0, 2760),
        district: city.districtAt(0, 3080),
        checkpoints: city.checkpoints.map((post: any) => post.id),
        fields: city.footballFields.map((field: any) => field.id),
        sites: city.sites.map((site: any) => site.id),
        featureGlow: g.scene.getObjectByName('feature-night-lights')?.count ?? 0
      };
    });
    expect(world.crossZs).toBe(7);
    expect(world.newBuildings).toBeGreaterThan(50);
    expect(world.connector).toBe(true);
    expect(world.district).toContain('New Lake City');
    expect(world.checkpoints).toEqual(expect.arrayContaining([
      'kano-east', 'airport-road', 'lake-north', 'lake-south',
      'south-city', 'new-city', 'plateau', 'kaduna', 'katsina'
    ]));
    expect(world.fields).toEqual(expect.arrayContaining([
      'sabon-gari-pitch', 'malafa-pitch', 'lake-city-pitch', 'new-lake-city-pitch'
    ]));
    expect(world.sites).toEqual(expect.arrayContaining(['sabon-gari-bar', 'provision-store']));
    expect(world.featureGlow).toBeGreaterThan(50);
  });

  await test.step('the gated mansion sits clear of the road', async () => {
    const mansion = await page.evaluate(() => {
      const city: any = (window as any).__roam.game.city;
      const plotColliders = city.colliders.filter((c: any) =>
        c.minX >= 382 && c.maxX <= 454 && c.minZ >= -292 && c.maxZ <= -224
      );
      const isMansion = (b: any): boolean =>
        b.minX <= 401 && b.maxX >= 442 && b.minZ <= -272 && b.maxZ >= -244;
      const shell = city.buildings.find(isMansion);
      return {
        footprint: Boolean(shell),
        shellCentreX: shell ? (shell.minX + shell.maxX) / 2 : null,
        // The west portico projects 6.9 m past the shell; together they should
        // sit centred in the 388–448 plot instead of crowding the gate.
        visibleCentreX: shell ? ((shell.minX - 6.9) + shell.maxX) / 2 : null,
        shellInsideFence: Boolean(shell && shell.minX > 388 && shell.maxX < 448),
        bigShell: city.buildings.some((b: any) =>
          isMansion(b) && b.maxX - b.minX >= 40 && b.maxZ - b.minZ >= 26
        ),
        sideHouses: city.buildings.filter((b: any) =>
          !isMansion(b) &&
          b.maxX > 370 && b.minX < 472 && b.maxZ > -314 && b.minZ < -202
        ).length,
        fenceParts: plotColliders.length,
        eastFenceX: Math.max(...plotColliders.map((c: any) => c.maxX)),
        gateGapClear: !plotColliders.some((c: any) =>
          c.minX <= 388 && c.maxX >= 388 && c.minZ <= -261 && c.maxZ >= -255
        ),
        siteIds: city.sites.map((site: any) => site.id),
        onRoad: city.isRoad(418, -258)
      };
    });
    expect(mansion.footprint).toBe(true);
    expect(mansion.shellCentreX).toBeCloseTo(421.5, 1);
    expect(Math.abs(mansion.visibleCentreX - 418)).toBeLessThan(1);
    expect(mansion.shellInsideFence).toBe(true);
    expect(mansion.bigShell).toBe(true);
    expect(mansion.sideHouses).toBe(0);
    expect(mansion.fenceParts).toBeGreaterThan(8);
    expect(mansion.eastFenceX).toBeLessThan(460);
    expect(mansion.gateGapClear).toBe(true);
    expect(mansion.siteIds).toContain('lemo-mansion');
    expect(mansion.onRoad).toBe(false);
  });

  await test.step('roads stop at real bounds and curve into the south city', async () => {
    const roads = await page.evaluate(() => {
      const city: any = (window as any).__roam.game.city;
      const corridor: Array<[number, number]> = [
        [1000, 412], [1000, 620], [1000, 1000], [1000, 1380],
        [1000, 1420], [972, 1465], [920, 1482], [620, 1512], [468, 1512]
      ];
      return {
        phantomLakeBoulevard: city.isRoad(0, 1000),
        trimmedCross: city.isRoad(500, -180),
        realCross: city.isRoad(480, -180),
        thirdCityBoulevard: city.isRoad(0, 2700),
        corridor: corridor.map(([x, z]) => city.isRoad(x, z)),
        connectorSurface: city.roadSurfaceAt(920, 1482, 'x', 'ground').height,
        connectorFootHeight: city.groundHeightAt(920, 1482),
        bridgeSurface: city.roadSurfaceAt(1000, 1000, 'z', 'lake-high-bridge').height
      };
    });
    expect(roads.phantomLakeBoulevard).toBe(false);
    expect(roads.trimmedCross).toBe(false);
    expect(roads.realCross).toBe(true);
    expect(roads.thirdCityBoulevard).toBe(true);
    expect(roads.corridor.every(Boolean)).toBe(true);
    expect(roads.connectorSurface).toBeCloseTo(0, 2);
    expect(roads.connectorFootHeight).toBeCloseTo(0.08, 2);
    expect(roads.bridgeSurface).toBeGreaterThan(17);
  });

  await test.step('fast lanes use the high bridge and street-level crossings', async () => {
    const roads = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const list = g.traffic.list as any[];
      const desertHighway = list.filter((v) => v.frontier && v.fixed > 405 && v.fixed < 419);
      const desertFrontage = list.filter((v) => v.frontier && v.fixed > 350 && v.fixed < 370);
      const bridgeLanes = list.filter((v) => v.bridge && !v.highBridge);
      const highBridge = list.filter((v) => v.highBridge);
      // The high-bridge lane starts at the ramp foot, where height is still
      // near zero. Advance it onto the span before checking the deck surface.
      for (const v of highBridge) v.along = 900;
      g.traffic.update(1 / 60, null, null, 0, 0, [], false, null);
      return {
        desertHighway: desertHighway.map((v) => ({ fixed: v.fixed, cruise: v.cruise })),
        desertFrontage: desertFrontage.map((v) => ({ fixed: v.fixed, cruise: v.cruise })),
        bridgeLanes: bridgeLanes.map((v) => ({ layer: v.roadLayer, y: v.rig.group.position.y })),
        highBridge: highBridge.map((v) => ({ layer: v.roadLayer, y: v.rig.group.position.y }))
      };
    });
    expect(roads.desertHighway.length).toBeGreaterThanOrEqual(3);
    expect(roads.desertHighway.every((v) => v.cruise >= 24)).toBe(true);
    expect(roads.desertFrontage.every((v) => v.cruise >= 16)).toBe(true);
    expect(roads.bridgeLanes.length).toBeGreaterThanOrEqual(5);
    expect(roads.bridgeLanes.every((v) => v.layer === 'ground' && v.y < 1)).toBe(true);
    expect(roads.highBridge.length).toBeGreaterThanOrEqual(1);
    expect(roads.highBridge.every((v) => v.layer === 'lake-high-bridge' && v.y > 17)).toBe(true);
  });

  await test.step('online badge keeps its real DOM identity', async () => {
    const badge = await page.evaluate(() => {
      const el = document.getElementById('online-count');
      return { id: el?.id ?? '', classes: el?.className ?? '' };
    });
    expect(badge.id).toBe('online-count');
    expect(badge.classes).toContain('online-count');
  });

  await test.step('mission giver is marked A and the centre screen is clear', async () => {
    const missionUi = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      for (let i = 0; i < 3; i += 1) g.update(1 / 60);
      const panel = document.getElementById('objective') as HTMLElement | null;
      return {
        panelDisplay: panel?.style.display ?? '',
        panelTitle: document.getElementById('objective-title')?.textContent ?? '',
        giverLetter: g.giverMarker.userData.currentLetter ?? '',
        giverVisible: g.giverMarker.visible,
        mapLetter: g.mapSnapshot.nextGiverLetter ?? ''
      };
    });
    expect(missionUi.panelDisplay).toBe('none');
    expect(missionUi.panelTitle).toBe('');
    expect(missionUi.giverLetter).toBe('A');
    expect(missionUi.giverVisible).toBe(true);
    expect(missionUi.mapLetter).toBe('A');
  });

  await test.step('digital billboard and street glow are wired', async () => {
    let textureWidth = 0;
    const textureDeadline = Date.now() + 10_000;
    while (textureWidth !== 387 && Date.now() < textureDeadline) {
      textureWidth = await page.evaluate(
        () => (window as any).__roam.game.billboard.texture?.image?.width ?? 0
      );
      if (textureWidth !== 387) await page.waitForTimeout(100);
    }
    expect(textureWidth).toBe(387);
    const lights = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const night = g.scene.getObjectByName('city-night-lights');
      const streetGlow = g.scene.getObjectByName('street-night-lights');
      const before = g.billboard.screenMaterial.emissiveIntensity;
      g.billboard.setNightFactor(1);
      for (let i = 0; i < 120; i += 1) g.billboard.update(1 / 60);
      const nightIntensity = g.billboard.screenMaterial.emissiveIntensity;
      g.billboard.setNightFactor(0);
      for (let i = 0; i < 120; i += 1) g.billboard.update(1 / 60);
      const dayIntensity = g.billboard.screenMaterial.emissiveIntensity;
      return {
        panels: g.billboard.group.children.length,
        width: g.billboard.screenGeometry.parameters.width,
        height: g.billboard.screenGeometry.parameters.height,
        textureWidth: g.billboard.texture?.image?.width ?? 0,
        x: g.billboard.group.position.x,
        z: g.billboard.group.position.z,
        glowInstances: streetGlow?.count ?? 0,
        before,
        nightIntensity,
        dayIntensity
      };
    });
    expect(lights.panels).toBe(6);
    expect(lights.width).toBe(18);
    expect(lights.height).toBeCloseTo(24, 1);
    expect(lights.textureWidth).toBe(387);
    expect(lights.x).toBe(14);
    expect(lights.z).toBe(28);
    expect(lights.glowInstances).toBeGreaterThan(100);
    expect(lights.nightIntensity).toBeGreaterThan(1);
    expect(lights.dayIntensity).toBeLessThan(0.1);

    const streetLamps = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const t = g.traffic;
      const poolMaterial = t.streetLampPools?.material;
      const bulbMaterial = t.streetLampBulbs?.material;
      t.setNightMode(true);
      const nightBulb = bulbMaterial?.emissiveIntensity ?? 0;
      t.setNightMode(false);
      return {
        pools: t.streetLampPools?.count ?? 0,
        bulbs: t.streetLampBulbs?.count ?? 0,
        poolOpacity: poolMaterial?.opacity ?? 0,
        realLights: t.streetLampLights.length,
        nightBulb
      };
    });
    expect(streetLamps.pools).toBeGreaterThan(400);
    expect(streetLamps.bulbs).toBe(streetLamps.pools);
    expect(streetLamps.poolOpacity).toBeGreaterThan(0.3);
    expect(streetLamps.realLights).toBeGreaterThanOrEqual(5);
    expect(streetLamps.nightBulb).toBeGreaterThan(6);
  });

  await test.step('airport tower and terminal glow stay in one night batch', async () => {
    const glow = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const mesh: any = g.scene.getObjectByName('feature-night-lights');
      let tower = 0;
      let terminal = 0;
      if (mesh) {
        const m = mesh.instanceMatrix.array as Float32Array;
        for (let i = 0; i < mesh.count; i += 1) {
          const x = m[i * 16 + 12];
          const y = m[i * 16 + 13];
          const z = m[i * 16 + 14];
          if (Math.hypot(x - 975, z + 375) < 30 && y > 30) tower += 1;
          if (x > 850 && x < 1050 && z > -450 && z < -250) terminal += 1;
        }
      }
      return { batch: mesh?.count ?? 0, tower, terminal };
    });
    expect(glow.batch).toBeGreaterThan(280);
    expect(glow.tower).toBeGreaterThanOrEqual(7);
    expect(glow.terminal).toBeGreaterThanOrEqual(12);
  });

  await test.step('clear distance fog and roof floods make the airport readable', async () => {
    const lighting = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const savedClock = g.gameClockMs;
      const savedMinute = g.lightingMinute;
      const savedPosition = g.player.group.position.clone();
      const sample = (hour: number) => {
        g.gameClockMs = new Date().setHours(hour, 0, 0, 0);
        g.lightingMinute = -1;
        g.updateTimeOfDay();
        return {
          near: g.scene.fog.near,
          far: g.scene.fog.far,
          night: g.nightMode
        };
      };
      const night = sample(22);
      const floods = g.pointLights.filter((light: any) => light.userData.isAirportFlood);
      const nightIntensity = Math.max(...floods.map((light: any) => light.intensity));
      g.player.group.position.set(945, g.city.groundHeightAt(945, -300), -300);
      g.updatePointLightBudget();
      const visibleAtTerminal = floods.filter((light: any) => light.visible).length;
      const day = sample(12);
      const dayIntensity = Math.max(...floods.map((light: any) => light.intensity));
      g.gameClockMs = savedClock;
      g.lightingMinute = savedMinute;
      g.player.group.position.copy(savedPosition);
      g.updatePointLightBudget();
      g.updateTimeOfDay();
      return {
        night,
        day,
        names: floods.map((light: any) => light.name),
        nightIntensity,
        dayIntensity,
        visibleAtTerminal
      };
    });
    expect(lighting.night.night).toBe(true);
    expect(lighting.day.night).toBe(false);
    expect(lighting.night.near).toBeGreaterThan(200);
    expect(lighting.night.far).toBeGreaterThan(480);
    expect(lighting.day.far).toBeGreaterThan(lighting.night.far);
    expect(lighting.names).toEqual([
      'airport-terminal-flood-west',
      'airport-terminal-flood-east',
      'airport-hangar-flood',
      'airport-tower-flood'
    ]);
    expect(lighting.nightIntensity).toBeGreaterThan(3000);
    expect(lighting.dayIntensity).toBeLessThan(1000);
    expect(lighting.visibleAtTerminal).toBeGreaterThanOrEqual(2);
  });

  await test.step('slideshow billboard cycles the numbered app images', async () => {
    let loadedSlides = 0;
    const slidesDeadline = Date.now() + 10_000;
    while (loadedSlides < 3 && Date.now() < slidesDeadline) {
      loadedSlides = await page.evaluate(
        () => (window as any).__roam.game.slideshowBillboard.slides.filter(Boolean).length
      );
      if (loadedSlides < 3) await page.waitForTimeout(100);
    }
    expect(loadedSlides).toBe(3);
    const before = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      return {
        current: g.slideshowBillboard.current,
        canvasWidth: g.slideshowBillboard.texture.image.width,
        x: g.slideshowBillboard.group.position.x,
        z: g.slideshowBillboard.group.position.z
      };
    });
    expect(before.canvasWidth).toBe(387);
    expect(before.x).toBe(-14);
    expect(before.z).toBe(82);

    await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      for (let i = 0; i < 130; i += 1) g.slideshowBillboard.update(0.05);
    });
    const after = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      return { current: g.slideshowBillboard.current, phase: g.slideshowBillboard.phase };
    });
    expect(after.current).not.toBe(before.current);
  });

  await test.step('photo mode hides the HUD and frames the billboards', async () => {
    await page.click('#photo-toggle');
    const entered = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      return {
        active: document.body.classList.contains('photo-active'),
        hud: getComputedStyle(document.getElementById('hud')!).display,
        controls: getComputedStyle(document.getElementById('controls')!).display,
        bar: getComputedStyle(document.getElementById('photo-bar')!).display,
        preset: g.photoCtl.presetLabel,
        locked: document.getElementById('controls')!.classList.contains('is-locked')
      };
    });
    expect(entered.active).toBe(true);
    expect(entered.hud).toBe('none');
    expect(entered.controls).toBe('none');
    expect(entered.bar).toBe('flex');
    expect(['GANO', 'APP']).toContain(entered.preset);
    expect(entered.locked).toBe(true);

    const framed = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.photoCtl.setPreset(0);
      for (let i = 0; i < 90; i += 1) g.updatePhotoCamera(1 / 60);
      return { x: g.camera.position.x, y: g.camera.position.y, z: g.camera.position.z };
    });
    // Yaw 0 puts the camera on the +Z face of the Gano board at z=28.
    expect(framed.z).toBeGreaterThan(40);
    expect(framed.y).toBeGreaterThan(10);

    // Dispatch through the same DOM handlers without Playwright's actionability
    // wait: rAF is throttled in this headless tab, so pointer stability stalls.
    await page.evaluate(() => {
      const next = document.querySelector<HTMLButtonElement>('#photo-bar button[data-photo="next"]');
      next?.click();
    });
    expect(await page.locator('#photo-preset').textContent()).toBe('APP');

    const timeJump = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      document.querySelector<HTMLButtonElement>('#photo-time')?.click();
      return {
        hour: new Date(g.gameClockMs).getHours(),
        daylight: g.daylight,
        label: document.getElementById('photo-time')?.textContent ?? ''
      };
    });
    expect([13, 21]).toContain(timeJump.hour);
    if (timeJump.hour === 21) {
      expect(timeJump.daylight).toBeLessThan(0.3);
      expect(timeJump.label).toBe('DAY');
    } else {
      expect(timeJump.daylight).toBeGreaterThan(0.9);
      expect(timeJump.label).toBe('NIGHT');
    }

    const card = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const url: string | null = g.capturePhotoCard({ download: false });
      return {
        prefix: url?.slice(0, 22) ?? '',
        length: url?.length ?? 0,
        toast: document.getElementById('photo-toast')?.classList.contains('show') === true,
        captureButton: !!document.querySelector('#photo-bar button[data-photo="capture"]')
      };
    });
    expect(card.captureButton).toBe(true);
    expect(card.prefix).toBe('data:image/png;base64,');
    expect(card.length).toBeGreaterThan(10_000);
    expect(card.toast).toBe(true);

    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    });
    const exited = await page.evaluate(() => ({
      active: document.body.classList.contains('photo-active'),
      locked: document.getElementById('controls')!.classList.contains('is-locked')
    }));
    expect(exited.active).toBe(false);
    expect(exited.locked).toBe(false);
  });

  await test.step('map renderer owns both canvases', async () => {
    const map = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const before = g.maps.isWorldMapOpen;
      g.maps.setWorldMapOpen(true);
      const panel = document.getElementById('world-map');
      const canvas = document.getElementById('world-map-canvas') as HTMLCanvasElement | null;
      const open = panel?.classList.contains('open') === true;
      const sized = !!canvas && canvas.width > 0 && canvas.height > 0;
      const pins = g.maps.billboardPins.map((pin: any) => ({
        x: pin.x,
        z: pin.z,
        letter: pin.letter
      }));
      const legend = document.querySelectorAll('.map-key-billboard').length;
      const mansionPin = g.maps.mansionPin;
      const mansionLegend = document.querySelectorAll('.map-key-mansion').length;
      const transform = g.maps.worldMapTransform(canvas!.width, canvas!.height);
      const px = transform.left + (g.city.worldMaxX - mansionPin.x) * transform.scale;
      const py = transform.top + (g.city.worldMaxZ - mansionPin.z) * transform.scale;
      const sample = canvas!.getContext('2d')!.getImageData(
        Math.max(0, Math.floor(px) - 18),
        Math.max(0, Math.floor(py) - 18),
        36,
        36
      ).data;
      let goldPixels = 0;
      for (let i = 0; i < sample.length; i += 4) {
        if (sample[i] > 220 && sample[i + 1] > 180 && sample[i + 2] > 120 && sample[i] > sample[i + 2] + 30) {
          goldPixels += 1;
        }
      }
      g.maps.pinnedWaypoint = { x: mansionPin.x, z: mansionPin.z };
      g.maps.updateMapDestinationLabel();
      const mansionLabel = document.getElementById('map-destination')?.textContent ?? '';
      g.maps.clearPin();
      g.maps.setWorldMapOpen(false);
      return {
        before, open, sized, pins, legend,
        mansionPin: {
          x: mansionPin.x,
          z: mansionPin.z,
          letter: mansionPin.letter,
          label: mansionPin.label
        },
        mansionLegend,
        goldPixels,
        mansionLabel,
        after: g.maps.isWorldMapOpen
      };
    });
    expect(map.before).toBe(false);
    expect(map.open).toBe(true);
    expect(map.sized).toBe(true);
    expect(map.pins).toEqual([
      { x: 14, z: 28, letter: 'G' },
      { x: -14, z: 82, letter: 'S' }
    ]);
    expect(map.legend).toBe(2);
    expect(map.mansionPin).toEqual({
      x: 418,
      z: -258,
      letter: 'M',
      label: 'RIJIYAR LEMO MANSION'
    });
    expect(map.mansionLegend).toBe(1);
    expect(map.goldPixels).toBeGreaterThan(5);
    expect(map.mansionLabel).toBe('PINNED · RIJIYAR LEMO MANSION');
    expect(map.after).toBe(false);
  });

  await test.step('hustle board lists GTA-style contracts', async () => {
    const board = await page.evaluate(() => {
      const dialog = document.getElementById('dialog');
      const toggle = document.getElementById('contracts-toggle') as HTMLButtonElement | null;
      toggle?.click();
      const result = {
        toggle: !!toggle,
        opened: dialog?.classList.contains('open') === true,
        title: document.getElementById('dialog-title')?.textContent ?? '',
        body: document.getElementById('dialog-body')?.textContent ?? '',
        options: document.querySelectorAll('#dialog-actions .dialog-btn').length,
        closed: false
      };
      document.getElementById('dialog-close')?.click();
      result.closed = dialog?.classList.contains('open') !== true;
      return result;
    });
    expect(board.toggle).toBe(true);
    expect(board.opened).toBe(true);
    expect(board.title).toBe('HUSTLE BOARD');
    expect(board.body).toContain('FEATURED HEIST');
    expect(board.body).toContain('THE KANO DEPOT JOB');
    expect(board.body).toContain('THE PLATEAU RUN');
    expect(board.body).toContain('GETAWAY DRIVER');
    expect(board.body).toContain('TURF WAR');
    expect(board.body).toContain('NIGHT DISPATCH');
    expect(board.body).toContain('STREET KING');
    expect(board.body).toContain('BAY SPRINT');
    expect(board.body).toContain('HOT PURSUIT');
    expect(board.options).toBeGreaterThan(1);
    expect(board.closed).toBe(true);
  });

  const movement = await test.step('walk and run are distinct poses', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.paused = true;
      const p: any = g.player;
      const rig: any = p.rig;
      const key = (code: string, down: boolean) =>
        window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));

      const sim = (codes: string[]) => {
        g.input.reset();
        codes.forEach((code) => key(code, true));
        p.group.position.set(0, 0, 60);
        p.velocity.set(0, 0, 0);
        p.onGround = true;
        p.yaw = 0;
        p.group.rotation.y = 0;
        p.animator.phase = 0;
        p.animator.blend = 0;

        const start = p.group.position.clone();
        const knee: number[] = [];
        const elbow: number[] = [];
        const arm: number[] = [];
        const lean: number[] = [];
        for (let i = 0; i < 150; i += 1) {
          g.update(1 / 60);
          if (i > 70) {
            knee.push(rig.leftKnee.rotation.x);
            elbow.push(rig.leftElbow.rotation.x);
            arm.push(rig.leftArm.rotation.x);
            lean.push(rig.torso.rotation.x);
          }
        }
        codes.forEach((code) => key(code, false));
        const range = (values: number[]) => Math.max(...values) - Math.min(...values);
        return {
          dist: +start.distanceTo(p.group.position).toFixed(2),
          speed: +p.speed.toFixed(2),
          hz: +(p.animator.phase / (2 * Math.PI) / 2.5).toFixed(2),
          kneeMax: +Math.max(...knee).toFixed(2),
          elbowMin: +Math.min(...elbow).toFixed(2),
          armRange: +range(arm).toFixed(2),
          leanMax: +Math.max(...lean).toFixed(2)
        };
      };

      return { walk: sim(['KeyW']), run: sim(['KeyW', 'ShiftLeft']) };
    }));

  expect(movement.walk.speed).toBeGreaterThan(2.8);
  expect(movement.walk.speed).toBeLessThan(3.6);
  expect(movement.run.speed).toBeGreaterThan(6);
  expect(movement.run.dist).toBeGreaterThan(movement.walk.dist * 1.7);
  expect(movement.run.kneeMax).toBeGreaterThan(0.9);
  expect(movement.run.elbowMin).toBeLessThan(-1.1);
  expect(movement.run.armRange).toBeGreaterThan(1.5);
  expect(movement.run.leanMax).toBeGreaterThan(0.2);
  expect(movement.run.hz).toBeGreaterThan(2);

  const air = await test.step('skydiving limbs splay outward instead of crossing', async () =>
    page.evaluate(() => {
      const p: any = (window as any).__roam.game.player;
      const rig: any = p.rig;
      p.freefallPose(0);
      const freefall = {
        leftLegZ: rig.leftLeg.rotation.z,
        rightLegZ: rig.rightLeg.rotation.z,
        leftArmZ: rig.leftArm.rotation.z,
        rightArmZ: rig.rightArm.rotation.z
      };
      p.canopyPose(0);
      const canopy = {
        leftLegZ: rig.leftLeg.rotation.z,
        rightLegZ: rig.rightLeg.rotation.z,
        leftArmZ: rig.leftArm.rotation.z,
        rightArmZ: rig.rightArm.rotation.z
      };
      return { freefall, canopy };
    }));

  for (const pose of [air.freefall, air.canopy]) {
    expect(pose.leftLegZ).toBeGreaterThan(0);
    expect(pose.rightLegZ).toBeLessThan(0);
  }
  expect(air.freefall.leftArmZ).toBeGreaterThan(0);
  expect(air.freefall.rightArmZ).toBeLessThan(0);
  expect(air.canopy.leftArmZ).toBeLessThan(0);
  expect(air.canopy.rightArmZ).toBeGreaterThan(0);

  const shot = await test.step('firing consumes ammo', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const selected = g.weapons.select('pistol');
      g.player.setArmed(true);
      const before = g.weapons.magazine;
      g.fireWeapon(false);
      return { selected, before, after: g.weapons.magazine };
    }));
  expect(shot.selected).toBe(true);
  expect(shot.after).toBe(shot.before - 1);

  const drive = await test.step('enter a car and finish the entry sequence', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const p: any = g.player;
      const vehicle: any = g.drivableVehicles[0];
      p.group.position.set(vehicle.group.position.x, 0, vehicle.group.position.z);
      p.velocity.set(0, 0, 0);
      p.onGround = true;
      g.entryCooldown = 0;
      g.beginEnter(vehicle);
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      return { mode: g.mode, active: g.activeVehicle === vehicle };
    }));
  expect(drive.mode).toBe('drive');
  expect(drive.active).toBe(true);

  await test.step('nitro sits above the steering pad and lasts longer than a second', async () => {
    const nitro = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.paused = true;
      const nitroButton = document.getElementById('act-a1')!;
      const steerBox = document.getElementById('steer-pad')!.getBoundingClientRect();
      const nitroBox = nitroButton.getBoundingClientRect();
      const car = g.activeVehicle as any;
      car.nitro = car.nitroMax ?? 1;
      g.nitroCooldown = 0;
      g.nitroBoostInput = 0;
      g.input.touchGas = true;
      g.input.touchNitro = true;
      g.input.refreshHeldFlags();
      for (let i = 0; i < 60; i += 1) g.update(1 / 60);
      const afterBoost = car.nitro ?? 0;
      g.input.touchNitro = false;
      g.input.refreshHeldFlags();
      for (let i = 0; i < 120; i += 1) g.update(1 / 60);
      const afterRefill = car.nitro ?? 0;
      g.input.touchGas = false;
      g.input.refreshHeldFlags();
      return {
        label: nitroButton.getAttribute('aria-label') ?? '',
        reverseLabel: document.getElementById('act-a4')?.getAttribute('aria-label') ?? '',
        classes: nitroButton.className,
        centreOffset: Math.abs(
          (nitroBox.left + nitroBox.right) / 2 - (steerBox.left + steerBox.right) / 2
        ),
        aboveSteer: steerBox.top - nitroBox.bottom,
        afterBoost,
        afterRefill
      };
    });
    expect(nitro.label).toContain('Nitro');
    expect(nitro.reverseLabel).toContain('Reverse');
    expect(nitro.classes).toContain('nitro-above-steer');
    expect(nitro.centreOffset).toBeLessThan(40);
    expect(nitro.aboveSteer).toBeGreaterThan(-10);
    expect(nitro.aboveSteer).toBeLessThan(70);
    expect(nitro.afterBoost).toBeGreaterThan(0.45);
    expect(nitro.afterBoost).toBeLessThan(0.75);
    expect(nitro.afterRefill).toBeGreaterThan(nitro.afterBoost + 0.04);
  });

  await test.step('top utility icons clear the location card', async () => {
    const hud = await page.evaluate(() => {
      const rect = (id: string) => {
        const box = document.getElementById(id)!.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
      };
      const overlaps = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const location = rect('location');
      const photo = rect('photo-toggle');
      const contracts = rect('contracts-toggle');
      return {
        overlapsPhoto: overlaps(location, photo),
        overlapsContracts: overlaps(location, contracts),
        photoGap: photo.left - location.right,
        contractsGap: contracts.left - location.right
      };
    });
    expect(hud.overlapsPhoto).toBe(false);
    expect(hud.overlapsContracts).toBe(false);
    expect(hud.photoGap).toBeGreaterThan(0);
    expect(hud.contractsGap).toBeGreaterThan(hud.photoGap);
  });

  const race = await test.step('flat bay sprint stages at the gate and runs the lights on the ground road', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const raceDef = g.progression.contracts.find((def: any) => def.id === 'contract-flyover-run');
      const car = g.activeVehicle as any;
      const place = (x: number, layer = 'ground', yaw = Math.PI / 2) => {
        car.group.position.set(x, 0, 132.5);
        car.group.userData.roadLayer = layer;
        g.playerRoadLayer = layer;
        g.carYaw = yaw;
        g.carSpeed = 0;
      };
      const tick = () => g.update(1 / 60);

      // Legacy layer names still resolve to the same street-level surface.
      const surfaces = {
        westBank: g.city.roadSurfaceAt(-480, 132.5, 'x', 'ground'),
        legacyBridge: g.city.roadSurfaceAt(-326, 132.5, 'x', 'high-bridge'),
        legacyCauseway: g.city.roadSurfaceAt(-344, -488, 'x', 'causeway'),
        legacyLake: g.city.roadSurfaceAt(1000, 1000, 'z', 'lake-flyover')
      };

      g.startMission(raceDef);
      // Stay outside gate 1's radius so the lights are armed by the next
      // crossing, not by simply being placed on the grid.
      place(-492);
      tick();
      const staged = {
        hudVisible: document.getElementById('race-hud')!.hidden === false,
        countdown: document.getElementById('race-countdown')!.textContent,
        gate: document.getElementById('race-gate')!.textContent,
        status: g.progression.activeRaceStatus(),
        mapGates: g.mapSnapshot.raceCheckpoints.length
      };

      place(-480, 'ground', -Math.PI / 2);
      tick();
      const wrongWayStatus = g.progression.activeRaceStatus();

      place(-480);
      tick();
      const started = {
        status: g.progression.activeRaceStatus(),
        countdown: document.getElementById('race-countdown')!.textContent,
        layer: car.group.userData.roadLayer
      };

      for (let i = 0; i < 190; i += 1) tick();
      const lit = {
        status: g.progression.activeRaceStatus(),
        elapsed: g.progression.activeStats().elapsed
      };

      // A legacy layer on the car must not lift it back onto a removed deck.
      const roadY: number[] = [];
      for (const x of [-413, -326, -180, -136]) {
        place(x, 'high-bridge');
        tick();
        roadY.push(car.group.position.y);
      }
      const finished = {
        active: g.progression.active?.id ?? null,
        best: g.progression.bestTimeFor(raceDef.id),
        hudHidden: document.getElementById('race-hud')!.hidden,
        layer: car.group.userData.roadLayer,
        y: car.group.position.y
      };

      return { surfaces, staged, wrongWayStatus, started, lit, roadY, finished };
    }));

  expect(race.surfaces.westBank.layer).toBe('ground');
  expect(race.surfaces.westBank.height).toBeLessThan(1);
  expect(race.surfaces.legacyBridge.layer).toBe('ground');
  expect(race.surfaces.legacyBridge.height).toBeLessThan(1);
  expect(race.surfaces.legacyCauseway.layer).toBe('ground');
  expect(race.surfaces.legacyCauseway.height).toBeLessThan(1);
  expect(race.surfaces.legacyLake.layer).toBe('ground');
  expect(race.surfaces.legacyLake.height).toBeLessThan(1);

  expect(race.staged.hudVisible).toBe(true);
  expect(race.staged.countdown).toBe('START');
  expect(race.staged.gate).toBe('GATE 1/5');
  expect(race.staged.status).toBe('staging');
  expect(race.staged.mapGates).toBe(5);
  expect(race.wrongWayStatus).toBe('staging');
  expect(race.started.status).toBe('countdown');
  expect(race.started.layer).toBe('ground');
  expect(race.lit.status).toBe('running');
  // 190 frames cover the 3-second countdown plus a few frames of racing.
  expect(race.lit.elapsed).toBeGreaterThan(0);
  expect(race.lit.elapsed).toBeLessThan(0.3);
  expect(race.roadY.every((y: number) => y < 1)).toBe(true);
  expect(race.finished.active).toBe(null);
  expect(race.finished.best).toBeGreaterThan(0);
  expect(race.finished.hudHidden).toBe(true);
  expect(race.finished.layer).toBe('ground');
  expect(race.finished.y).toBeLessThan(1);

  const pursuit = await test.step(
    'hot pursuit scatters the street, raises heat and follows the flat west-bay gates',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const def = g.progression.contracts.find((candidate: any) => candidate.id === 'contract-hot-pursuit');
        const car = g.activeVehicle as any;
        const place = (x: number, z: number, layer: string, y: number, yaw: number) => {
          car.group.position.set(x, y, z);
          car.group.userData.roadLayer = layer;
          g.playerRoadLayer = layer;
          g.carYaw = yaw;
          g.carSpeed = 0;
        };
        const tick = () => g.update(1 / 60);

        let panics = 0;
        let stops = 0;
        const panicFn = g.pedestrians.panic;
        const stopFn = g.traffic.stopNear;
        g.pedestrians.panic = (...args: any[]) => {
          panics += 1;
          return panicFn.apply(g.pedestrians, args);
        };
        g.traffic.stopNear = (...args: any[]) => {
          stops += 1;
          return stopFn.apply(g.traffic, args);
        };

        g.startMission(def);
        document.getElementById('dialog-close')?.click();
        place(13.5, 128, 'ground', 0, Math.PI / 2);
        tick();
        const getaway = { objective: g.progression.activeObjective() };
        tick();
        const cues = { panics, stops };

        place(-136, 128, 'ground', 0, -Math.PI / 2);
        tick();
        const heat = {
          objective: g.progression.activeObjective(),
          wanted: g.wanted,
          policeLead: Math.hypot(
            g.police.lastKnownPosition.x + 136,
            g.police.lastKnownPosition.z - 128
          )
        };

        // Hold the four-star stage away from the spawn point so the player is
        // not busted while the test fast-forwards the timer.
        place(-344, 128, 'ground', 0, -Math.PI / 2);
        g.wantedDelay = 999;
        for (let i = 0; i < 500; i += 1) tick();
        const gates = {
          objective: g.progression.activeObjective(),
          marks: g.mapSnapshot.raceCheckpoints.length,
          layer: g.progression.activeCheckpoints()[0]?.layer ?? null,
          police: g.mapSnapshot.police.length
        };

        // The gate checks teleport the car repeatedly; clear dispatched officers
        // so a random spawn near the final checkpoint cannot cause a fake bust.
        g.police.reset();

        place(-180, 128, 'high-bridge', 0, -Math.PI / 2);
        tick();
        const legacyLayerClearsGate = g.progression.activeCheckpoints()[0]?.cleared === true;

        place(-180, 128, 'ground', 0, -Math.PI / 2);
        tick();
        const firstGate = g.progression.activeCheckpoints()[0]?.cleared === true;

        g.pedestrians.panic = panicFn;
        g.traffic.stopNear = stopFn;
        return { getaway, cues, heat, gates, legacyLayerClearsGate, firstGate };
      })
  );

  expect(pursuit.getaway.objective).toBe('Make the drop and scatter the street');
  expect(pursuit.cues.panics).toBe(1);
  expect(pursuit.cues.stops).toBe(1);
  expect(pursuit.heat.objective).toBe('Hold four stars for 8 seconds');
  expect(pursuit.heat.wanted).toBeGreaterThanOrEqual(4);
  expect(pursuit.heat.policeLead).toBeLessThan(2);
  expect(pursuit.gates.objective).toBe('Follow the west-bay gates out of the city');
  expect(pursuit.gates.marks).toBe(3);
  expect(pursuit.gates.layer).toBe(null);
  expect(pursuit.gates.police).toBeGreaterThan(0);
  expect(pursuit.legacyLayerClearsGate).toBe(true);
  expect(pursuit.firstGate).toBe(true);

  const wantedReaction = await test.step(
    'wanted heat scatters crowds and slows traffic without reusing mission cues',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const original = {
          wanted: g.wanted,
          wantedDelay: g.wantedDelay,
          escapeNotified: g.escapeNotified
        };
        const point = g.policeRespondPoint();
        const ped = g.pedestrians.list[0];
        ped.dead = false;
        ped.flee = 0;
        ped.hitTimer = 0;
        ped.pause = 0;
        ped.axis = 'z';
        ped.fixed = point.x + 2.5;
        ped.along = point.z + 1.5;
        ped.min = -400;
        ped.max = 400;
        ped.group.position.set(point.x + 2.5, g.city.groundHeightAt(point.x + 2.5, point.z + 1.5), point.z + 1.5);

        const car = g.traffic.list.find((v: any) => !v.rig.wrecked);
        car.rig.group.position.set(point.x + 4, car.rig.group.position.y, point.z + 2);
        car.axis = 'z';
        car.fixed = point.x + 4;
        car.along = point.z + 2;
        car.min = -500;
        car.max = 500;
        car.hesitation = 0;
        car.hesitationFactor = 1;
        const cruiseBefore = car.cruise;

        let panics = 0;
        let stops = 0;
        const panicFn = g.pedestrians.panic;
        const stopFn = g.traffic.stopNear;
        g.pedestrians.panic = (...args: any[]) => {
          panics += 1;
          return panicFn.apply(g.pedestrians, args);
        };
        g.traffic.stopNear = (...args: any[]) => {
          stops += 1;
          return stopFn.apply(g.traffic, args);
        };

        g.wanted = 0;
        g.wantedDelay = 0;
        g.addWanted(3);
        const result = {
          pedFlee: ped.flee,
          pedSpeed: ped.speed,
          pedLine: ped.line,
          hesitation: car.hesitation,
          factor: car.hesitationFactor,
          cruiseBefore,
          cruiseAfter: car.cruise,
          panics,
          stops
        };

        g.pedestrians.panic = panicFn;
        g.traffic.stopNear = stopFn;
        g.wanted = original.wanted;
        g.wantedDelay = original.wantedDelay;
        g.escapeNotified = original.escapeNotified;
        return result;
      })
  );

  expect(wantedReaction.pedFlee).toBeGreaterThan(4);
  expect(wantedReaction.pedSpeed).toBeGreaterThan(3.5);
  expect(wantedReaction.pedLine).toContain('scatter');
  expect(wantedReaction.hesitation).toBeGreaterThan(3);
  expect(wantedReaction.factor).toBeLessThan(0.5);
  expect(wantedReaction.cruiseAfter).toBe(wantedReaction.cruiseBefore);
  expect(wantedReaction.panics).toBe(0);
  expect(wantedReaction.stops).toBe(0);

  const storyFinale = await test.step(
    'story finale unlocks after the old chain and deducts cash when it fails',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const original = g.progression.snapshot();
        const originalMoney = g.money;
        const storyIds = [
          'market-run',
          'keke-boys',
          'school-delivery',
          'nepa-generator-run',
          'garage-job',
          'heat',
          'danfo-connection',
          'hospital-courier',
          'agege-trouble',
          'rail-connection',
          'garage-night-shift',
          'fagge-last-run'
        ];
        g.progression.restore({
          missions: { ...original.missions, completedIds: storyIds, activeId: null },
          occupationBonusKey: original.occupationBonusKey
        });
        const def = g.progression.nextMission();
        if (!def || def.id !== 'story-wambai-handoff') {
          g.progression.restore(original);
          g.money = originalMoney;
          return { error: 'finale not unlocked' };
        }
        g.money = 1000;
        g.startMission(def);
        document.getElementById('dialog-close')?.click();
        const before = g.money;
        g.failMission(def, 'TIME UP');
        const after = g.money;
        const dialogue = document.getElementById('dialog-body')?.textContent ?? '';
        document.getElementById('dialog-close')?.click();
        g.progression.restore(original);
        g.money = originalMoney;
        return {
          id: def.id,
          penalty: def.failPenaltyMoney ?? 0,
          spent: before - after,
          dialogue,
          ratingMultiplier: def.ratingMoneyMultiplier === true,
          restored: g.progression.snapshot().missions.activeId === original.missions.activeId
        };
      })
  );

  expect(storyFinale.error).toBeUndefined();
  expect(storyFinale.id).toBe('story-wambai-handoff');
  expect(storyFinale.ratingMultiplier).toBe(true);
  expect(storyFinale.penalty).toBe(250);
  expect(storyFinale.spent).toBe(250);
  expect(storyFinale.dialogue).toContain('CASH LOST');
  expect(storyFinale.dialogue).toContain('250');
  expect(storyFinale.restored).toBe(true);

  const heist = await test.step(
    'heist runs vault, cash, escape, chase and pays out',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const original = g.progression.snapshot();
        const originalMoney = g.money;
        const originalWanted = g.wanted;
        const originalWantedDelay = g.wantedDelay;
        const originalEscapeNotified = g.escapeNotified;
        const car: any = g.activeVehicle ?? g.drivableVehicles[0];
        const def: any = g.progression.heists.find(
          (candidate: any) => candidate.id === 'heist-depot-job'
        );
        if (!def) return { error: 'missing heist' };

        let panics = 0;
        let stops = 0;
        const panicFn = g.pedestrians.panic;
        const stopFn = g.traffic.stopNear;
        g.pedestrians.panic = (...args: any[]) => {
          panics += 1;
          return panicFn.apply(g.pedestrians, args);
        };
        g.traffic.stopNear = (...args: any[]) => {
          stops += 1;
          return stopFn.apply(g.traffic, args);
        };

        const tick = (dt = 1 / 60) => {
          g.police.reset();
          g.update(dt);
        };
        const placeFoot = (x: number, z: number) => {
          g.placePlayerOutdoors({ x, y: g.city.groundHeightAt(x, z), z }, 0);
        };
        const placeCar = (x: number, z: number, layer = 'ground', yaw = -Math.PI / 2) => {
          const y = g.city.roadSurfaceAt(x, z, 'x', 'ground').height;
          car.group.position.set(x, y, z);
          car.group.rotation.y = yaw;
          car.group.userData.roadLayer = layer;
          g.playerRoadLayer = layer;
          g.carYaw = yaw;
          g.carSpeed = 0;
          g.placePlayerInVehicle(car, 0);
        };

        g.progression.restore({
          missions: { ...original.missions, completedIds: [], activeId: null, respect: 300 },
          occupationBonusKey: original.occupationBonusKey
        });
        g.money = 1000;
        g.wanted = 0;
        g.wantedDelay = 999;
        g.escapeNotified = false;
        g.police.reset();
        const moneyBefore = g.money;

        g.startMission(def);
        document.getElementById('dialog-close')?.click();

        placeFoot(-15.25, 200);
        tick();
        const approach = {
          objective: g.progression.activeObjective(),
          stage: g.progression.activeStageType()
        };
        tick();
        const crack = {
          objective: g.progression.activeObjective(),
          wanted: g.wanted,
          panics,
          stops
        };

        placeFoot(0, 0);
        for (let i = 0; i < 10; i += 1) tick(0.25);
        const interrupted = g.progression.activeObjective();
        placeFoot(-15.25, 200);
        for (let i = 0; i < 25; i += 1) tick(0.25);
        const cashStage = {
          objective: g.progression.activeObjective(),
          prop: g.heistCashProp.visible,
          targetZ: g.progression.objectivePosition()?.z ?? null
        };

        placeFoot(-15.25, 208);
        tick();
        const escapeStage = {
          objective: g.progression.activeObjective(),
          gates: g.mapSnapshot.raceCheckpoints.length
        };
        for (const [x, z] of [
          [-64, 200],
          [-136, 128],
          [-180, 128],
          [-344, 128]
        ]) {
          placeCar(x, z);
          tick();
        }
        const gateDone = { objective: g.progression.activeObjective() };

        placeCar(13.5, 128);
        tick();
        const heatStart = {
          objective: g.progression.activeObjective(),
          wanted: g.wanted
        };
        for (let i = 0; i < 33; i += 1) tick(0.25);
        const shake = { objective: g.progression.activeObjective() };
        g.wanted = 0;
        for (let i = 0; i < 41; i += 1) tick(0.25);
        const deliver = { objective: g.progression.activeObjective() };

        placeCar(-13.5, -90);
        tick();
        const result = {
          approach,
          crack,
          interrupted,
          cashStage,
          escapeStage,
          gateDone,
          heatStart,
          shake,
          deliver,
          payout: g.money - moneyBefore,
          completed: g.progression.snapshot().missions.completedIds.includes(def.id),
          weapon: g.weapons.spec.id,
          respect: g.progression.snapshot().missions.respect,
          restored: false
        };

        g.pedestrians.panic = panicFn;
        g.traffic.stopNear = stopFn;
        g.progression.restore(original);
        g.money = originalMoney;
        g.wanted = originalWanted;
        g.wantedDelay = originalWantedDelay;
        g.escapeNotified = originalEscapeNotified;
        g.police.reset();
        result.restored = g.progression.snapshot().missions.activeId === original.missions.activeId;
        return result;
      })
  );

  expect(heist.error).toBeUndefined();
  expect(heist.approach.objective).toBe('Crack the vault door');
  expect(heist.approach.stage).toBe('wait');
  expect(heist.crack.objective).toBe('Crack the vault door');
  expect(heist.crack.wanted).toBeGreaterThanOrEqual(2);
  expect(heist.crack.panics).toBe(1);
  expect(heist.crack.stops).toBe(1);
  expect(heist.interrupted).toBe('Crack the vault door');
  expect(heist.cashStage.objective).toBe('Grab the cash bag');
  expect(heist.cashStage.prop).toBe(true);
  expect(heist.cashStage.targetZ).toBe(208);
  expect(heist.escapeStage.objective).toBe('Follow the side-street escape route');
  expect(heist.escapeStage.gates).toBe(4);
  expect(heist.gateDone.objective).toBe('Reach the getaway car');
  expect(heist.heatStart.objective).toBe('Hold four stars for 8 seconds');
  expect(heist.heatStart.wanted).toBeGreaterThanOrEqual(4);
  expect(heist.shake.objective).toBe('Lose the police');
  expect(heist.deliver.objective).toBe('Deliver the cash to the safehouse');
  expect(heist.completed).toBe(true);
  expect(heist.payout).toBeGreaterThan(25000);
  expect(heist.weapon).toBe('carbine');
  expect(heist.respect).toBeGreaterThanOrEqual(560);
  expect(heist.restored).toBe(true);

  const plateau = await test.step(
    'plateau heist opens the long pass with police that follow the terrain',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const original = g.progression.snapshot();
        const originalMoney = g.money;
        const originalWanted = g.wanted;
        const originalWantedDelay = g.wantedDelay;
        const originalEscapeNotified = g.escapeNotified;
        const originalWeapons = g.weapons.snapshot();
        const car: any = g.activeVehicle ?? g.drivableVehicles[0];
        const def: any = g.progression.heists.find(
          (candidate: any) => candidate.id === 'heist-plateau-run'
        );
        if (!def) return { error: 'missing plateau heist' };

        const tick = (dt = 1 / 60) => {
          g.police.reset();
          g.update(dt);
        };
        const placeFoot = (x: number, z: number) => {
          g.placePlayerOutdoors({ x, y: g.city.groundHeightAt(x, z), z }, 0);
        };
        const placeCar = (x: number, z: number) => {
          car.group.position.set(x, g.city.groundHeightAt(x, z), z);
          car.group.rotation.y = 0;
          car.group.userData.roadLayer = 'ground';
          g.playerRoadLayer = 'ground';
          g.carYaw = 0;
          g.carSpeed = 0;
          g.placePlayerInVehicle(car, 0);
        };

        // A cruiser dispatched onto the plateau must sit on the pass, not y=0.
        placeFoot(822, -750);
        g.police.reset();
        g.police.spawnCar(g.player.group.position.clone(), false);
        const policeCar = g.police.carGroup.position.clone();
        const police = {
          y: policeCar.y,
          ground: g.city.groundHeightAt(policeCar.x, policeCar.z)
        };
        g.police.reset();

        g.progression.restore({
          missions: { ...original.missions, completedIds: [], activeId: null, respect: 400 },
          occupationBonusKey: original.occupationBonusKey
        });
        g.money = 1000;
        g.wanted = 0;
        g.wantedDelay = 999;
        g.escapeNotified = false;
        g.police.reset();
        const moneyBefore = g.money;

        g.startMission(def);
        document.getElementById('dialog-close')?.click();

        placeFoot(-15.25, 200);
        tick();
        const approach = {
          objective: g.progression.activeObjective(),
          stage: g.progression.activeStageType()
        };
        tick();
        for (let i = 0; i < 25; i += 1) tick(0.25);
        const cashStage = {
          objective: g.progression.activeObjective(),
          prop: g.heistCashProp.visible
        };

        placeFoot(-15.25, 208);
        tick();
        const escapeStage = {
          objective: g.progression.activeObjective(),
          gates: g.mapSnapshot.raceCheckpoints.length
        };
        for (const [x, z] of [
          [64, 128],
          [372, -488],
          [468, -520],
          [822, -750],
          [1014, -1050],
          [1130, -1102]
        ]) {
          placeCar(x, z);
          tick();
        }
        const gateDone = { objective: g.progression.activeObjective() };

        placeCar(1180, -1210);
        tick();
        const heatStart = {
          objective: g.progression.activeObjective(),
          wanted: g.wanted
        };
        for (let i = 0; i < 33; i += 1) tick(0.25);
        const shake = { objective: g.progression.activeObjective() };
        g.wanted = 0;
        for (let i = 0; i < 41; i += 1) tick(0.25);
        const deliver = { objective: g.progression.activeObjective() };

        placeCar(1090, -1080);
        tick();
        const result = {
          police,
          approach,
          cashStage,
          escapeStage,
          gateDone,
          heatStart,
          shake,
          deliver,
          payout: g.money - moneyBefore,
          completed: g.progression.snapshot().missions.completedIds.includes(def.id),
          weapon: g.weapons.spec.id,
          respect: g.progression.snapshot().missions.respect,
          restored: false
        };

        g.progression.restore(original);
        g.money = originalMoney;
        g.wanted = originalWanted;
        g.wantedDelay = originalWantedDelay;
        g.escapeNotified = originalEscapeNotified;
        g.weapons.restore(originalWeapons);
        g.police.reset();
        result.restored = g.progression.snapshot().missions.activeId === original.missions.activeId;
        return result;
      })
  );

  expect(plateau.error).toBeUndefined();
  expect(plateau.police.y).toBeCloseTo(plateau.police.ground, 3);
  expect(plateau.police.y).toBeGreaterThan(0);
  expect(plateau.approach.objective).toBe('Crack the vault door');
  expect(plateau.approach.stage).toBe('wait');
  expect(plateau.cashStage.objective).toBe('Grab the cash bag');
  expect(plateau.cashStage.prop).toBe(true);
  expect(plateau.escapeStage.objective).toBe('Take the cash up the plateau pass');
  expect(plateau.escapeStage.gates).toBe(6);
  expect(plateau.gateDone.objective).toBe('Reach the getaway car');
  expect(plateau.heatStart.objective).toBe('Hold four stars for 8 seconds');
  expect(plateau.heatStart.wanted).toBeGreaterThanOrEqual(4);
  expect(plateau.shake.objective).toBe('Lose the police');
  expect(plateau.deliver.objective).toBe('Deliver the cash to the plateau safehouse');
  expect(plateau.completed).toBe(true);
  expect(plateau.payout).toBeGreaterThan(40000);
  expect(plateau.weapon).toBe('rifle');
  expect(plateau.respect).toBeGreaterThanOrEqual(780);
  expect(plateau.restored).toBe(true);

  const schedule = await test.step('pedestrian schedules follow the in-game clock', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const originalClock = g.gameClockMs;
      const originalMode = g.mode;
      const originalPlayerPos = g.player.group.position.clone();
      const originalPlayerYaw = g.player.group.rotation.y;
      const p = g.pedestrians.list[1];
      // Sample from a market district so the two hours select known, different
      // activities. Stay well clear of the shop entrance, which auto-opens.
      // Move the player directly so the active vehicle stays attached for the
      // later save/reload assertions.
      g.player.group.position.set(-14, g.city.groundHeightAt(-14, -40), -40);
      g.player.faceYaw(0);
      g.player.velocity.set(0, 0, 0);
      g.siteSeq = null;
      const player = g.player.group.position;
      g.mode = 'foot';
      p.dead = false;
      p.flee = 0;
      p.hitTimer = 0;
      p.pause = 0;
      p.speed = p.baseSpeed;
      p.axis = 'z';
      p.fixed = player.x + 2.2;
      p.along = player.z;
      p.min = -400;
      p.max = 400;
      p.group.position.set(player.x + 2.2, g.city.groundHeightAt(player.x + 2.2, player.z), player.z);
      p.visible = true;
      p.group.visible = true;

      const sample = (hour: number) => {
        const date = new Date(originalClock);
        date.setHours(hour, 0, 0, 0);
        g.gameClockMs = date.getTime();
        g.lightingMinute = -1;
        // A leftover dwell skips the speed recalculation, making two hours
        // look identical. Each sample starts from the same walking state.
        p.pause = 0;
        p.flee = 0;
        p.hitTimer = 0;
        p.speed = p.baseSpeed;
        g.update(1 / 60);
        return { speed: p.speed, line: p.line, visible: p.visible };
      };

      const day = sample(10);

      // Still at 10:00, a market walker reaching the lane end should dwell.
      const dweller = g.pedestrians.list[2];
      dweller.dead = false;
      dweller.flee = 0;
      dweller.hitTimer = 0;
      dweller.pause = 0;
      dweller.axis = 'z';
      dweller.fixed = player.x + 3;
      dweller.along = player.z;
      dweller.min = -400;
      dweller.max = player.z + 0.01;
      dweller.dir = 1;
      dweller.baseSpeed = 8;
      dweller.speed = 8;
      dweller.district = 'Kurmi Market';
      dweller.group.position.set(player.x + 3, g.city.groundHeightAt(player.x + 3, player.z), player.z);
      dweller.visible = true;
      dweller.group.visible = true;
      g.update(1 / 60);
      const endpointDwell = dweller.pause;

      const night = sample(3);
      g.gameClockMs = originalClock;
      g.lightingMinute = -1;
      g.player.group.position.copy(originalPlayerPos);
      g.player.faceYaw(originalPlayerYaw);
      g.player.velocity.set(0, 0, 0);
      g.mode = originalMode;
      g.update(1 / 60);
      return { day, night, endpointDwell, count: g.pedestrians.list.length };
    }));

  expect(schedule.day.visible).toBe(true);
  expect(schedule.night.visible).toBe(true);
  expect(schedule.day.line).not.toBe(schedule.night.line);
  expect(schedule.day.speed).toBeGreaterThan(schedule.night.speed);
  expect(schedule.endpointDwell).toBeGreaterThan(1.8);
  expect(schedule.count).toBeGreaterThanOrEqual(2);

  const density = await test.step('traffic density follows the in-game clock', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const originalClock = g.gameClockMs;
      // A door transition from an earlier step would freeze the simulation.
      g.siteSeq = null;
      const sample = (hour: number) => {
        const date = new Date(originalClock);
        date.setHours(hour, 0, 0, 0);
        g.gameClockMs = date.getTime();
        g.lightingMinute = -1;
        for (let i = 0; i < 12; i += 1) g.update(1 / 60);
        return {
          active: g.traffic.activeCount,
          roster: g.traffic.list.length,
          idle: g.traffic.list.filter((v: any) => v.scheduledIdle).length
        };
      };
      const rush = sample(18);
      const late = sample(3);
      g.gameClockMs = originalClock;
      g.lightingMinute = -1;
      g.update(1 / 60);
      return { rush, late };
    })
  );

  expect(density.rush.active).toBe(density.rush.roster);
  expect(density.late.active).toBeLessThan(density.rush.active);
  expect(density.late.idle).toBeGreaterThan(0);
  expect(density.late.active).toBeGreaterThanOrEqual(14);
  expect(density.late.roster).toBe(density.rush.roster);

  const stationPatrols = await test.step(
    'station patrols follow the clock and join nearby heat',
    async () =>
      page.evaluate(() => {
        const g: any = (window as any).__roam.game;
        const site = g.city.sites.find((candidate: any) => candidate.kind === 'police');
        const original = {
          clock: g.gameClockMs,
          wanted: g.wanted,
          wantedDelay: g.wantedDelay,
          escapeNotified: g.escapeNotified,
          playerPos: g.player.group.position.clone(),
          playerLayer: g.playerRoadLayer,
          carPos: g.activeVehicle ? g.activeVehicle.group.position.clone() : null,
          carLayer: g.activeVehicle?.group.userData.roadLayer ?? null
        };
        const setHour = (hour: number) => {
          const date = new Date(original.clock);
          date.setHours(hour, 0, 0, 0);
          g.gameClockMs = date.getTime();
          g.lightingMinute = -1;
        };
        const sample = (hour: number) => {
          setHour(hour);
          g.police.reset();
          g.update(1 / 60);
          const patrols = g.police.activeOfficers.filter((o: any) => o.state === 'patrol');
          return {
            count: patrols.length,
            maxStationDistance: patrols.length
              ? Math.max(
                  ...patrols.map((o: any) =>
                    Math.hypot(o.position.x - site.entranceX, o.position.z - site.entranceZ)
                  )
                )
              : Infinity,
            withWaypoint: patrols.every((o: any) => !!o.patrolWaypoint)
          };
        };

        const day = sample(10);
        const night = sample(3);

        setHour(10);
        g.police.reset();
        g.update(1 / 60);
        const before = g.police.patrolCount;

        g.player.group.position.set(site.entranceX, g.city.groundHeightAt(site.entranceX, site.entranceZ), site.entranceZ);
        if (g.activeVehicle) {
          g.activeVehicle.group.position.set(site.entranceX, 0, site.entranceZ);
          g.activeVehicle.group.userData.roadLayer = 'ground';
          g.playerRoadLayer = 'ground';
          g.carSpeed = 0;
        }
        g.wanted = 0;
        g.wantedDelay = 0;
        g.addWanted(3);
        g.update(1 / 60);
        const chasing = g.police.activeOfficers.filter(
          (o: any) => o.state === 'chase' || o.state === 'engage'
        ).length;
        const remainingPatrols = g.police.patrolCount;
        const lead = Math.hypot(
          g.police.lastKnownPosition.x - site.entranceX,
          g.police.lastKnownPosition.z - site.entranceZ
        );

        g.wanted = original.wanted;
        g.wantedDelay = original.wantedDelay;
        g.escapeNotified = original.escapeNotified;
        g.player.group.position.copy(original.playerPos);
        g.playerRoadLayer = original.playerLayer;
        if (g.activeVehicle && original.carPos) {
          g.activeVehicle.group.position.copy(original.carPos);
          g.activeVehicle.group.userData.roadLayer = original.carLayer;
        }
        g.gameClockMs = original.clock;
        g.lightingMinute = -1;
        g.police.reset();
        g.update(1 / 60);
        return { day, night, before, chasing, remainingPatrols, lead };
      })
  );

  expect(stationPatrols.day.count).toBe(2);
  expect(stationPatrols.day.withWaypoint).toBe(true);
  expect(stationPatrols.day.maxStationDistance).toBeLessThan(20);
  expect(stationPatrols.night.count).toBe(1);
  expect(stationPatrols.night.withWaypoint).toBe(true);
  expect(stationPatrols.before).toBe(2);
  expect(stationPatrols.chasing).toBeGreaterThanOrEqual(stationPatrols.before);
  // A crime on the station doorstep pulls the whole standing beat into chase.
  expect(stationPatrols.remainingPatrols).toBe(0);
  expect(stationPatrols.lead).toBeLessThan(2);

  const saved = await test.step('save is scoped to the profile', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.money = 4242;
      g.saveProgress();
      const key = `9ja-roam.progress.v1.user.${encodeURIComponent(g.user.id)}`;
      const raw = localStorage.getItem(key);
      return {
        key,
        userId: g.user.id,
        data: raw ? JSON.parse(raw) : null,
        progression: {
          active: g.progression.active?.id ?? null,
          bonusKey: g.progression.snapshot().occupationBonusKey
        }
      };
    }));
  expect(saved.key).toContain('9ja-roam.progress.v1.user.');
  expect(saved.data?.version).toBe(1);
  expect(saved.data?.money).toBe(4242);
  // The extracted progression system must keep the legacy save fields flat:
  // older saves and cloud validation both expect missions/occupationBonusKey
  // at the top level, not a nested progression object.
  expect(Array.isArray(saved.data?.missions?.completedIds)).toBe(true);
  expect('activeId' in (saved.data?.missions ?? {})).toBe(true);
  expect(saved.data?.occupationBonusKey).toBe(saved.progression.bonusKey);
  expect(saved.progression.bonusKey).toContain(saved.userId);

  await test.step('reload restores the profile', async () => {
    await page.reload({ waitUntil: 'commit' });
    await bootAndFreezeGame(page, 'profile reload');
    const restored = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      return { money: g.money, mode: g.mode };
    });
    expect(restored.money).toBe(4242);
    expect(restored.mode).toBe('drive');
  });

  const switched = await test.step('profile switches do not leak world state', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.paused = true;
      const profileA = g.user;
      (window as any).__smokeProfileA = profileA;

      // Dirty world state the save file does not own.
      g.pedestrians.list[0].dead = true;
      g.traffic.list[0].rig.wrecked = true;
      g.armourPickups[0].taken = true;
      g.armourPickups[0].group.visible = false;
      g.mode = 'drive';
      g.activeVehicle = g.drivableVehicles[0];
      g.saveProgress();

      g.setUser({
        id: 'smoke-profile-b',
        username: 'Profile B',
        isGuest: true,
        avatar: '',
        gender: 'female',
        occupation: 'Mechanic',
        joinedAt: '',
        stats: {}
      });

      const incoming = {
        dead: g.pedestrians.list[0].dead,
        wrecked: g.traffic.list[0].rig.wrecked,
        taken: g.armourPickups[0].taken,
        pickupVisible: g.armourPickups[0].group.visible,
        mode: g.mode,
        activeVehicle: g.activeVehicle === null
      };

      g.setUser((window as any).__smokeProfileA);
      return { incoming, restoredMoney: g.money };
    }));

  expect(switched.incoming.dead).toBe(false);
  expect(switched.incoming.wrecked).toBe(false);
  expect(switched.incoming.taken).toBe(false);
  expect(switched.incoming.pickupVisible).toBe(true);
  expect(switched.incoming.mode).toBe('foot');
  expect(switched.incoming.activeVehicle).toBe(true);
  expect(switched.restoredMoney).toBeGreaterThan(4000);

  await test.step('light theme keeps touch and pause labels readable', async () => {
    const contrast = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = root.dataset.theme;
      const g: any = (window as any).__roam.game;
      const wasPaused = g.paused;
      g.paused = true;
      g.input.setPaused(true);
      root.dataset.theme = 'light';
      const label = document.querySelector('#controls .tctrl-label') as HTMLElement | null;
      const help = document.querySelector('#controls-help .help-desc') as HTMLElement | null;
      const timer = document.querySelector('#race-timer') as HTMLElement | null;
      const result = {
        labelColor: label ? getComputedStyle(label).color : '',
        labelShadow: label ? getComputedStyle(label).textShadow : '',
        helpColor: help ? getComputedStyle(help).color : '',
        raceColor: timer ? getComputedStyle(timer).color : '',
        raceShadow: timer ? getComputedStyle(timer).textShadow : ''
      };
      if (previous === undefined) delete root.dataset.theme;
      else root.dataset.theme = previous;
      g.input.setPaused(wasPaused);
      g.paused = wasPaused;
      return result;
    });
    expect(contrast.labelColor).toMatch(/rgb\(16, 23, 19\)/);
    expect(contrast.labelShadow).toBe('none');
    expect(contrast.helpColor).toMatch(/rgb\(16, 23, 19\)/);
    expect(contrast.raceColor).toMatch(/rgb\(16, 23, 19\)/);
    expect(contrast.raceShadow).toBe('none');
  });

  const office = await test.step('company office interior opens and closes cleanly', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const site = g.city.sites.find((candidate: any) => candidate.id === 'riverbend-offices');
      if (!site) return { error: 'missing site' };
      const p: any = g.player;
      g.paused = true;
      g.mode = 'foot';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.entryCooldown = 0;
      g.autoEntryLock = 0;
      p.group.position.set(
        site.entranceX,
        g.city.groundHeightAt(site.entranceX, site.entranceZ),
        site.entranceZ
      );
      p.velocity.set(0, 0, 0);
      p.onGround = true;
      g.beginSiteEnter(site);
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const interior = g.activeInterior;
      const pos = p.group.position.clone();
      const entered = {
        inside: g.inside,
        siteId: interior?.site.id ?? null,
        label: interior?.site.label ?? '',
        withinRoom:
          Math.abs(pos.x - interior.center.x) <= interior.roomW / 2 + 1 &&
          Math.abs(pos.z - interior.center.z) <= interior.roomD / 2 + 1,
        spawnY: pos.y
      };
      g.beginSiteExit();
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const outside = p.group.position.clone();
      return {
        entered,
        outside: !g.inside,
        exitDistance: Math.hypot(outside.x - site.entranceX, outside.z - site.entranceZ)
      };
    }));

  expect(office.error).toBeUndefined();
  expect(office.entered.inside).toBe(true);
  expect(office.entered.siteId).toBe('riverbend-offices');
  expect(office.entered.label).toContain('RIVERBEND');
  expect(office.entered.withinRoom).toBe(true);
  expect(office.entered.spawnY).toBeCloseTo(0.02, 2);
  expect(office.outside).toBe(true);
  expect(office.exitDistance).toBeLessThan(4);

  const mansionEntry = await test.step('Rijiyar Lemo mansion has stairs and opens from its gate-side door', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const site = g.city.sites.find((candidate: any) => candidate.id === 'lemo-mansion');
      if (!site) return { error: 'missing site' };
      const p: any = g.player;
      g.paused = true;
      g.mode = 'foot';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.entryCooldown = 0;
      g.autoEntryLock = 0;
      p.group.position.set(
        site.entranceX,
        g.city.groundHeightAt(site.entranceX, site.entranceZ),
        site.entranceZ
      );
      p.velocity.set(0, 0, 0);
      p.onGround = true;
      g.beginSiteEnter(site);
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const interior = g.activeInterior;
      const pos = p.group.position.clone();
      const baseX = interior.center.x;
      const stairZ = -interior.roomD / 2 + 3.2;
      const stairStartX = baseX - interior.roomW / 2 + 8;
      const entered = {
        inside: g.inside,
        siteId: interior?.site.id ?? null,
        label: interior?.site.label ?? '',
        appendedLast: g.city.sites[g.city.sites.length - 1].id === site.id,
        buildShell: site.buildShell,
        exteriorDoor: g.interiors.doors.has('out:lemo-mansion'),
        withinRoom:
          Math.abs(pos.x - interior.center.x) <= interior.roomW / 2 + 1 &&
          Math.abs(pos.z - interior.center.z) <= interior.roomD / 2 + 1,
        spawnY: pos.y
      };
      const features = {
        roomW: interior.roomW,
        roomD: interior.roomD,
        ceilingY: interior.ceilingY,
        lightStrips: interior.group.getObjectByName('mansion-light-strips')?.count ?? 0,
        downlights: interior.group.getObjectByName('mansion-downlights')?.count ?? 0,
        pendants: interior.group.getObjectByName('mansion-pendants')?.count ?? 0,
        furnitureColliders: interior.colliders.length,
        floorAtFoyer: interior.floorHeightAt(baseX - interior.roomW / 2 + 4, 0, 0.02),
        floorUnderSlab: interior.floorHeightAt(baseX + 6, 0, 0.02),
        floorAtStairMid: interior.floorHeightAt(stairStartX + 9, stairZ, 1.8),
        floorAtStairTop: interior.floorHeightAt(stairStartX + 18, stairZ, 3.62),
        pointIds: interior.points.map((point: any) => point.id)
      };

      // Walk the actual ramp: the floor resolver should lift the player from
      // the foyer level to the upper landing without a teleport.
      const cameraYaw = g.cameraCtl.yaw;
      p.group.position.set(stairStartX + 0.6, 0.02, stairZ);
      p.velocity.set(0, 0, 0);
      p.onGround = true;
      g.cameraCtl.yaw = 0;
      g.input.state.moveX = 1;
      g.input.state.moveY = 0;
      g.input.state.sprintHeld = true;
      for (let i = 0; i < 240; i += 1) g.update(1 / 60);
      const climb = {
        y: p.group.position.y,
        floor: interior.floorHeightAt(p.group.position.x, p.group.position.z, p.group.position.y)
      };
      g.input.state.moveX = 0;
      g.input.state.sprintHeld = false;
      g.cameraCtl.yaw = cameraYaw;

      // A loot point directly below an upstairs position must not be used.
      p.group.position.set(baseX + 24, 3.64, interior.roomD / 2 - 3.8);
      g.currentInteriorPoint = g.findInteriorPoint();
      const upstairsPoint = g.currentInteriorPoint?.id ?? null;

      // A version:1 save keeps the upstairs floor on restore.
      p.group.position.set(baseX + 6, 3.64, stairZ);
      g.saveProgress();
      const key = `9ja-roam.progress.v1.user.${encodeURIComponent(g.user.id)}`;
      const data = JSON.parse(localStorage.getItem(key) ?? 'null');
      const restored = data ? g.restoreWorldState(data.resume, data.vehicleStates) : false;
      const restoredY = p.group.position.y;
      const restoredInside = g.inside;

      g.beginSiteExit();
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const outside = p.group.position.clone();
      return {
        entered,
        features,
        climb,
        upstairsPoint,
        restored: { ok: restored, inside: restoredInside, y: restoredY },
        outside: !g.inside,
        exitDistance: Math.hypot(outside.x - site.entranceX, outside.z - site.entranceZ)
      };
    }));

  expect(mansionEntry.error).toBeUndefined();
  expect(mansionEntry.entered.inside).toBe(true);
  expect(mansionEntry.entered.siteId).toBe('lemo-mansion');
  expect(mansionEntry.entered.label).toContain('LEMO');
  expect(mansionEntry.entered.appendedLast).toBe(true);
  expect(mansionEntry.entered.buildShell).toBe(false);
  expect(mansionEntry.entered.exteriorDoor).toBe(true);
  expect(mansionEntry.entered.withinRoom).toBe(true);
  expect(mansionEntry.entered.spawnY).toBeCloseTo(0.02, 2);
  expect(mansionEntry.features.roomW).toBeGreaterThanOrEqual(56);
  expect(mansionEntry.features.roomD).toBeGreaterThanOrEqual(30);
  expect(mansionEntry.features.ceilingY).toBeGreaterThan(6);
  expect(mansionEntry.features.lightStrips).toBe(8);
  expect(mansionEntry.features.downlights).toBeGreaterThan(20);
  expect(mansionEntry.features.pendants).toBe(5);
  expect(mansionEntry.features.furnitureColliders).toBeGreaterThan(20);
  expect(mansionEntry.features.floorAtFoyer).toBeCloseTo(0.02, 2);
  expect(mansionEntry.features.floorUnderSlab).toBeCloseTo(0.02, 2);
  expect(mansionEntry.features.floorAtStairMid).toBeGreaterThan(1.5);
  expect(mansionEntry.features.floorAtStairMid).toBeLessThan(2.1);
  expect(mansionEntry.features.floorAtStairTop).toBeCloseTo(3.62, 2);
  expect(mansionEntry.features.pointIds).toContain('lemo-mansion-gallery');
  expect(mansionEntry.features.pointIds).toContain('lemo-mansion-loot');
  expect(mansionEntry.features.pointIds).toContain('lemo-mansion-parlour');
  expect(mansionEntry.features.pointIds).toContain('lemo-mansion-kitchen');
  expect(mansionEntry.features.pointIds).toContain('lemo-mansion-master');
  expect(mansionEntry.climb.y).toBeGreaterThan(3.4);
  expect(mansionEntry.climb.floor).toBeCloseTo(3.62, 2);
  expect(mansionEntry.upstairsPoint).not.toBe('lemo-mansion-loot');
  expect(mansionEntry.restored.ok).toBe(true);
  expect(mansionEntry.restored.inside).toBe(true);
  expect(mansionEntry.restored.y).toBeCloseTo(3.62, 2);
  expect(mansionEntry.outside).toBe(true);
  expect(mansionEntry.exitDistance).toBeLessThan(4);

  const serviceInteriors = await test.step('hotel and hospital interiors are furnished and serviceable', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const result: Record<string, any> = {};
      for (const id of ['hotel', 'hospital']) {
        const site = g.city.sites.find((candidate: any) => candidate.id === id);
        if (!site) {
          result[id] = { error: 'missing site' };
          continue;
        }
        const p: any = g.player;
        g.paused = true;
        g.mode = 'foot';
        g.inside = false;
        g.activeInterior = null;
        g.activeVehicle = null;
        g.siteSeq = null;
        g.entryCooldown = 0;
        g.autoEntryLock = 0;
        p.group.position.set(
          site.entranceX,
          g.city.groundHeightAt(site.entranceX, site.entranceZ),
          site.entranceZ
        );
        p.velocity.set(0, 0, 0);
        p.onGround = true;
        g.beginSiteEnter(site);
        for (let i = 0; i < 90; i += 1) g.update(1 / 60);
        const interior = g.activeInterior;
        const pos = p.group.position.clone();
        result[id] = {
          inside: g.inside,
          siteId: interior?.site.id ?? null,
          service: interior?.points.find((point: any) => point.kind === 'service')?.service ?? null,
          actorNames: interior?.actors.map((actor: any) => actor.name) ?? [],
          colliders: interior?.colliders.length ?? 0,
          withinRoom:
            Math.abs(pos.x - interior.center.x) <= interior.roomW / 2 + 1 &&
            Math.abs(pos.z - interior.center.z) <= interior.roomD / 2 + 1
        };
        g.beginSiteExit();
        for (let i = 0; i < 90; i += 1) g.update(1 / 60);
        result[id].outside = !g.inside;
      }
      return result;
    }));

  for (const id of ['hotel', 'hospital']) {
    const interior = serviceInteriors[id];
    expect(interior.error).toBeUndefined();
    expect(interior.inside).toBe(true);
    expect(interior.siteId).toBe(id);
    expect(interior.service).toBe('heal');
    expect(interior.withinRoom).toBe(true);
    expect(interior.outside).toBe(true);
  }
  expect(serviceInteriors.hotel.actorNames).toContain('Guest Nneka');
  expect(serviceInteriors.hotel.colliders).toBeGreaterThanOrEqual(14);
  expect(serviceInteriors.hospital.actorNames).toContain('Doctor Nwosu');
  expect(serviceInteriors.hospital.colliders).toBeGreaterThanOrEqual(28);

  const airport = await test.step('airport terminal interior opens from the terminal facade', async () =>
    page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const site = g.city.sites.find((candidate: any) => candidate.id === 'airport-terminal');
      if (!site) return { error: 'missing site' };
      const p: any = g.player;
      g.paused = true;
      g.mode = 'foot';
      g.gameClockMs = new Date().setHours(22, 0, 0, 0);
      g.lightingMinute = -1;
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.entryCooldown = 0;
      g.autoEntryLock = 0;
      p.group.position.set(
        site.entranceX,
        g.city.groundHeightAt(site.entranceX, site.entranceZ),
        site.entranceZ
      );
      p.velocity.set(0, 0, 0);
      p.onGround = true;
      g.beginSiteEnter(site);
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const interior = g.activeInterior;
      const pos = p.group.position.clone();
      const strips: any = interior?.group.getObjectByName('airport-terminal-light-strips');
      const hallLight: any = interior?.group.getObjectByName('airport-terminal-hall-light');
      const report = {
        nightModeAtTerminal: g.nightMode,
        terminalStrips: strips?.count ?? 0,
        terminalHallLight: hallLight?.intensity ?? 0,
        appendedAfterTerminal: g.city.sites.findIndex((candidate: any) => candidate.id === 'sabon-gari-bar') >
          g.city.sites.findIndex((candidate: any) => candidate.id === site.id),
        buildShell: site.buildShell,
        exteriorDoor: g.interiors.doors.has('out:airport-terminal'),
        entrancePastFacade:
          site.entranceZ > site.z + site.depth / 2 + 1 &&
          site.entranceZ < site.z + site.depth / 2 + 6,
        inside: g.inside,
        siteId: interior?.site.id ?? null,
        servicePoints: interior?.points.filter((point: any) => point.kind === 'service').length ?? -1,
        actorNames: interior?.actors.map((actor: any) => actor.name) ?? [],
        colliders: interior?.colliders.length ?? 0,
        withinRoom:
          Math.abs(pos.x - interior.center.x) <= interior.roomW / 2 + 1 &&
          Math.abs(pos.z - interior.center.z) <= interior.roomD / 2 + 1
      };
      g.beginSiteExit();
      for (let i = 0; i < 90; i += 1) g.update(1 / 60);
      const out = p.group.position.clone();
      report.outside = !g.inside;
      report.exitZDelta = out.z - site.entranceZ;
      g.gameClockMs = new Date().setHours(12, 0, 0, 0);
      g.lightingMinute = -1;
      g.update(1 / 60);
      return report;
    }));

  expect(airport.error).toBeUndefined();
  expect(airport.appendedAfterTerminal).toBe(true);
  expect(airport.buildShell).toBe(false);
  expect(airport.exteriorDoor).toBe(false);
  expect(airport.entrancePastFacade).toBe(true);
  expect(airport.inside).toBe(true);
  expect(airport.siteId).toBe('airport-terminal');
  expect(airport.servicePoints).toBe(0);
  expect(airport.actorNames).toEqual(
    expect.arrayContaining([
      'Security Bola', 'Traveller Zainab', 'Porter Musa',
      'Captain Nnaemeka', 'First Officer Ada'
    ])
  );
  expect(airport.colliders).toBeGreaterThanOrEqual(23);
  expect(airport.withinRoom).toBe(true);
  expect(airport.outside).toBe(true);
  expect(airport.exitZDelta).toBeGreaterThan(1.2);
  expect(airport.nightModeAtTerminal).toBe(true);
  expect(airport.terminalStrips).toBeGreaterThanOrEqual(16);
  expect(airport.terminalHallLight).toBeGreaterThan(0);

  await test.step('walkers and cars climb the real Lake Chad span', async () => {
    const bridge = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      g.paused = true;
      g.mode = 'foot';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.dialogueOpen = false;
      const car: any = g.drivableVehicles[0];
      g.playerRoadLayer = 'ground';
      car.group.position.set(1000, 0, 650);
      car.group.userData.roadLayer = 'ground';
      g.carYaw = 0;
      g.carSpeed = 12;
      g.commitLakeBridgeEntry(car);
      const committed = {
        layer: car.group.userData.roadLayer,
        playerLayer: g.playerRoadLayer
      };
      const surface = g.city.roadSurfaceAt(1000, 1000, 'z', committed.layer);
      g.player.group.position.set(1000, surface.height, 1000);
      g.player.jumpOffset = 0;
      g.player.onGround = true;
      g.swimming = false;
      g.input.reset();
      for (let i = 0; i < 45; i += 1) g.update(1 / 60);
      const walker = {
        y: g.player.group.position.y,
        swimming: g.swimming,
        deck: surface.height,
        waterAtDeck: g.city.waterAt(1000, 1000, 'z', surface.height, 'lake-high-bridge'),
        waterBelow: g.city.waterAt(1000, 1000, 'z', 0, 'ground')
      };
      g.playerRoadLayer = 'ground';
      car.group.userData.roadLayer = 'ground';
      g.carSpeed = 0;
      return { committed, walker };
    });
    expect(bridge.committed.layer).toBe('lake-high-bridge');
    expect(bridge.committed.playerLayer).toBe('lake-high-bridge');
    expect(bridge.walker.deck).toBeGreaterThan(17);
    expect(bridge.walker.y).toBeGreaterThan(17);
    expect(bridge.walker.swimming).toBe(false);
    expect(bridge.walker.waterAtDeck).toBeNull();
    expect(bridge.walker.waterBelow).not.toBeNull();
  });

  await test.step('military checkpoints offer a talk option', async () => {
    const post = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const checkpoint: any = g.city.checkpoints.find((candidate: any) => candidate.id === 'lake-north') ??
        g.city.checkpoints[0];
      g.paused = true;
      g.mode = 'foot';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.dialogueOpen = false;
      g.entryCooldown = 0;
      g.input.reset();
      g.player.group.position.set(
        checkpoint.x,
        g.city.groundHeightAt(checkpoint.x, checkpoint.z),
        checkpoint.z
      );
      g.player.velocity.set(0, 0, 0);
      g.player.onGround = true;
      g.update(1 / 60);
      const kind = g.currentInteraction?.kind ?? null;
      const label = g.currentInteraction?.label ?? '';
      g.useInteraction();
      const first = {
        title: document.getElementById('dialog-title')?.textContent ?? '',
        body: document.getElementById('dialog-body')?.textContent ?? '',
        actions: document.querySelectorAll('#dialog-actions .dialog-btn').length
      };
      (document.querySelector('#dialog-actions .dialog-btn') as HTMLButtonElement | null)?.click();
      const second = {
        title: document.getElementById('dialog-title')?.textContent ?? '',
        body: document.getElementById('dialog-body')?.textContent ?? ''
      };
      document.getElementById('dialog-close')?.click();
      return {
        id: checkpoint.id,
        kind,
        label,
        first,
        second,
        closed: document.getElementById('dialog')?.classList.contains('open') !== true
      };
    });
    expect(post.id).toBe('lake-north');
    expect(post.kind).toBe('checkpoint');
    expect(post.label).toContain('LAKE NORTH CHECKPOINT');
    expect(post.first.title).toBe('LAKE NORTH CHECKPOINT');
    expect(post.first.body).toContain('Stationary');
    expect(post.first.actions).toBe(2);
    expect(post.second.body).toContain('Clear');
    expect(post.closed).toBe(true);
  });

  const passenger = await test.step('boarding an airliner keeps its crew and survives a reload', async () => {
    const passenger = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const jet: any = g.drivableVehicles.find(
        (vehicle: any) => vehicle.kind === 'plane' && vehicle.access?.passengerLabel === 'CABIN PASSENGER'
      );
      if (!jet) return { error: 'missing airliner' };
      g.paused = true;
      g.mode = 'foot';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = null;
      g.siteSeq = null;
      g.dialogueOpen = false;
      g.entryCooldown = 0;
      g.player.onGround = true;
      g.player.group.position.set(jet.group.position.x, jet.group.position.y, jet.group.position.z);
      g.input.reset();
      const passengers: any[] = jet.group.userData.passengers ?? [];
      const occupied = passengers.length;
      g.beginBoardPassenger(jet);
      for (let i = 0; i < 30; i += 1) g.update(1 / 60);
      // Access seats are stored in already-scaled world offsets, while
      // localToWorld applies the rig's 4.3x group scale again. Convert back to
      // model-local space so this checks the real cabin seat, not a doubled one.
      const seat = jet.access.seats[g.passengerSeatIndex].clone().divideScalar(jet.group.scale.x);
      jet.group.updateMatrixWorld(true);
      jet.group.localToWorld(seat);
      const camera = g.cameraCtl.target;
      const cameraTargetError = +Math.hypot(
        camera.x - seat.x,
        camera.y - (seat.y + 1.15),
        camera.z - seat.z
      ).toFixed(3);
      g.saveProgress();
      const raw = localStorage.getItem(`9ja-roam.progress.v1.user.${encodeURIComponent(g.user.id)}`);
      const resume = raw ? JSON.parse(raw).resume : null;
      return {
        error: '',
        id: jet.group.userData.saveId,
        mode: g.mode,
        activeVehicleNull: g.activeVehicle === null,
        passengerVehicle: g.passengerVehicle === jet,
        seatIndex: g.passengerSeatIndex,
        occupied,
        crewCount: passengers.length,
        crewVisible: passengers.filter((person) => person.visible).length,
        driverVisible: jet.driver?.visible === true,
        seatDistance: +g.player.group.position.distanceTo(seat).toFixed(3),
        cameraTargetError,
        savedMode: resume?.mode ?? null,
        savedSeat: resume?.passengerSeat ?? null
      };
    });
    expect(passenger.error).toBe('');
    expect(passenger.mode).toBe('passenger');
    expect(passenger.activeVehicleNull).toBe(true);
    expect(passenger.passengerVehicle).toBe(true);
    expect(passenger.seatIndex).toBe(passenger.occupied);
    expect(passenger.crewCount).toBeGreaterThan(0);
    expect(passenger.crewVisible).toBe(passenger.crewCount);
    expect(passenger.driverVisible).toBe(true);
    expect(passenger.seatDistance).toBeLessThan(0.2);
    expect(passenger.cameraTargetError).toBeLessThan(0.2);
    expect(passenger.savedMode).toBe('passenger');
    expect(passenger.savedSeat).toBe(passenger.occupied);

    await page.reload({ waitUntil: 'commit' });
    await bootAndFreezeGame(page, 'passenger restore');

    const exit = await page.evaluate((saveId: string) => {
      const g: any = (window as any).__roam.game;
      const jet: any = g.drivableVehicles.find(
        (vehicle: any) => vehicle.group.userData.saveId === saveId
      );
      if (!jet) return { error: 'missing saved airliner' };
      for (let i = 0; i < 5; i += 1) g.update(1 / 60);
      const passengers: any[] = jet.group.userData.passengers ?? [];
      const seat = jet.access.seats[g.passengerSeatIndex].clone().divideScalar(jet.group.scale.x);
      jet.group.updateMatrixWorld(true);
      jet.group.localToWorld(seat);
      const camera = g.cameraCtl.target;
      const cameraTargetError = +Math.hypot(
        camera.x - seat.x,
        camera.y - (seat.y + 1.15),
        camera.z - seat.z
      ).toFixed(3);
      const restored = {
        resumeRestored: g.resumeRestored,
        mode: g.mode,
        passengerVehicle: g.passengerVehicle === jet,
        activeVehicleNull: g.activeVehicle === null,
        seatIndex: g.passengerSeatIndex,
        crewCount: passengers.length,
        crewVisible: passengers.filter((person) => person.visible).length,
        driverVisible: jet.driver?.visible === true,
        cameraTargetError
      };
      g.beginPassengerExit();
      for (let i = 0; i < 130; i += 1) g.update(1 / 60);
      return {
        error: '',
        restored,
        exitMode: g.mode,
        passengerCleared: g.passengerVehicle === null,
        crewStillVisible: passengers.filter((person) => person.visible).length,
        driverStillVisible: jet.driver?.visible === true
      };
    }, passenger.id);
    expect(exit.error).toBe('');
    expect(exit.restored.resumeRestored).toBe(true);
    expect(exit.restored.mode).toBe('passenger');
    expect(exit.restored.passengerVehicle).toBe(true);
    expect(exit.restored.activeVehicleNull).toBe(true);
    expect(exit.restored.seatIndex).toBe(passenger.savedSeat);
    expect(exit.restored.crewCount).toBe(passenger.crewCount);
    expect(exit.restored.crewVisible).toBe(passenger.crewCount);
    expect(exit.restored.driverVisible).toBe(true);
    expect(exit.restored.cameraTargetError).toBeLessThan(0.2);
    expect(exit.exitMode).toBe('foot');
    expect(exit.passengerCleared).toBe(true);
    expect(exit.crewStillVisible).toBe(passenger.crewCount);
    expect(exit.driverStillVisible).toBe(true);
  });

  await test.step('the airliner retracts its wheels before liftoff and drops them on landing', async () => {
    const gear = await page.evaluate(() => {
      const g: any = (window as any).__roam.game;
      const jet: any = g.drivableVehicles.find(
        (v: any) => v.kind === 'plane' && v.access?.label === 'JET'
      );
      if (!jet) return { error: 'missing airliner' };
      g.paused = true;
      g.mode = 'drive';
      g.inside = false;
      g.activeInterior = null;
      g.activeVehicle = jet;
      g.passengerVehicle = null;
      g.dialogueOpen = false;
      g.input.reset();
      // High enough to stay clear of apron geometry, and with the throttle
      // held so the takeoff-roll trigger is exercised instead of a stall sink.
      jet.altitude = 120;
      jet.verticalSpeed = 0;
      g.carSpeed = 44;
      (g.input as any).touchGas = true;
      for (let i = 0; i < 150; i += 1) g.update(1 / 60);
      (g.input as any).touchGas = false;
      const hinges = jet.landingGear ?? [];
      const airborne = {
        retract: jet.gearRetract ?? 0,
        rotations: hinges.map((h: any) =>
          h.userData.gearAxis === 'z' ? h.rotation.z : h.rotation.x
        ),
        hidden: hinges.every((h: any) => !h.visible),
        hint: document.getElementById('hint')?.textContent ?? ''
      };
      jet.altitude = 0;
      jet.verticalSpeed = -1;
      g.carSpeed = 0;
      for (let i = 0; i < 180; i += 1) g.update(1 / 60);
      g.mode = 'foot';
      g.activeVehicle = null;
      return {
        error: '',
        hinges: hinges.length,
        downAtStart: airborne.retract,
        airborne,
        landed: {
          retract: jet.gearRetract ?? 0,
          visible: hinges.every((h: any) => h.visible)
        }
      };
    });
    expect(gear.error).toBe('');
    expect(gear.hinges).toBe(3);
    expect(gear.airborne.retract).toBeGreaterThan(0.95);
    expect(gear.airborne.hidden).toBe(true);
    expect(gear.airborne.rotations.every((angle: number) => Math.abs(angle) > 1.2)).toBe(true);
    expect(gear.airborne.hint).toContain('GEAR UP');
    expect(gear.landed.retract).toBeLessThan(0.05);
    expect(gear.landed.visible).toBe(true);
  });

  expect(errors, errors.join('\n')).toEqual([]);
});
