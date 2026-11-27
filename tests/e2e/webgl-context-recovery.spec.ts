import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors } from './console-errors';
import {
  attachWebglDiagnostics,
  installWebglDiagnostics,
  type WebglDiagnostics
} from './webgl-diagnostics';

/**
 * Isolated proof that a real WebGL context interruption is handled by the
 * game's own pause reason and that Three.js's restoration is respected.
 * A separate Playwright test gets its own page/context, so the deliberate
 * loss cannot leak into the release smoke path.
 */

async function waitForGame(page: Page, timeout = 180_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(() => Boolean((window as any).__roam?.game?.running))) return;
    } catch {
      /* the page is still constructing */
    }
    await page.waitForTimeout(150);
  }
  throw new Error('Timed out waiting for the game loop');
}

test('recovers a real WebGL context loss without disturbing other pause reasons', async ({ page }) => {
  const { errors } = collectConsoleErrors(page);
  const diagnostics: WebglDiagnostics = { events: [], final: null };
  await installWebglDiagnostics(page, diagnostics);

  await page.addInitScript(() => {
    // A restored guest skips onboarding so the game boots from the URL alone.
    if (!sessionStorage.getItem('__context_seeded')) {
      localStorage.setItem('9ja_roam_onboard_seen', 'true');
      localStorage.setItem('9ja_roam_persona_seen', 'true');
      localStorage.setItem('9ja_roam_session_v1', JSON.stringify({
        id: 'context-guest',
        username: 'Context Roamer',
        isGuest: true,
        avatar: 'street-rebel',
        gender: 'male',
        occupation: 'Hustler',
        joinedAt: '',
        stats: { cash: 150, bank: 2000, missionsCompleted: 0, playTimeMinutes: 0 }
      }));
      sessionStorage.setItem('__context_seeded', '1');
    }
  });

  await page.goto('/?diag=smoke', { waitUntil: 'commit' });
  await waitForGame(page);

  // An unrelated pause must survive the whole interruption.
  await page.evaluate(() => {
    (window as any).__roam.game.paused = true;
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__roam.game.activePauseReasons as string[]), {
      timeout: 30_000
    })
    .toContain('manual');

  const supported = await page.evaluate(() => {
    const game = (window as any).__roam.game;
    const gl = game.renderer.getContext();
    const extension = gl.getExtension('WEBGL_lose_context');
    game.__gl = gl;
    game.__glExtension = extension;
    game.__glEvents = [];
    const canvas = game.renderer.domElement as HTMLCanvasElement;
    canvas.addEventListener('webglcontextlost', () => game.__glEvents.push('lost'));
    canvas.addEventListener('webglcontextrestored', () => game.__glEvents.push('restored'));
    return Boolean(extension);
  });
  test.skip(!supported, 'WEBGL_lose_context is unavailable in this browser');

  await page.evaluate(() => {
    const game = (window as any).__roam.game;
    game.__glExtension.loseContext();
  });
  await expect
    .poll(() => page.evaluate(() => ((window as any).__roam.game.__glEvents as string[]).includes('lost')), {
      timeout: 30_000
    })
    .toBe(true);

  // A second loss while already lost must remain idempotent.
  await page.evaluate(() => {
    const game = (window as any).__roam.game;
    game.__glExtension.loseContext();
  });

  const lost = await page.evaluate(() => {
    const game = (window as any).__roam.game;
    const reasons = game.activePauseReasons as string[];
    const overlay = document.getElementById('graphics-recovery');
    return {
      reasons,
      reasonCount: reasons.filter((reason) => reason === 'webgl-context-lost').length,
      overlayOpen: Boolean(overlay?.classList.contains('open')),
      overlayHidden: overlay?.getAttribute('aria-hidden'),
      overlayText: overlay?.textContent || '',
      contextLost: game.__gl.isContextLost(),
      elapsed: game.elapsed as number,
      running: game.running as boolean
    };
  });
  expect(lost.reasons).toContain('webgl-context-lost');
  expect(lost.reasons).toContain('manual');
  expect(lost.reasonCount).toBe(1);
  expect(lost.overlayOpen).toBe(true);
  expect(lost.overlayHidden).toBe('false');
  expect(lost.overlayText).toContain('Graphics interrupted');
  expect(lost.contextLost).toBe(true);
  expect(lost.running).toBe(true);

  // The simulation, mission timers, NPCs and traffic must not advance.
  await page.waitForTimeout(500);
  const afterWait = await page.evaluate(() => (window as any).__roam.game.elapsed as number);
  expect(afterWait).toBe(lost.elapsed);

  // Restore on the original extension object: re-fetching it after loss can
  // return null even though the held object is still valid.
  await page.evaluate(() => {
    (window as any).__roam.game.__glExtension.restoreContext();
  });
  await expect
    .poll(() => page.evaluate(() => ((window as any).__roam.game.__glEvents as string[]).includes('restored')), {
      timeout: 30_000
    })
    .toBe(true);
  await expect
    .poll(
      () => page.evaluate(() => (window as any).__roam.game.activePauseReasons as string[]),
      { timeout: 30_000 }
    )
    .not.toContain('webgl-context-lost');

  const restored = await page.evaluate(() => {
    const game = (window as any).__roam.game;
    // Force a real frame through the restored renderer, then inspect GL health.
    game.renderer.render(game.scene, game.camera);
    const overlay = document.getElementById('graphics-recovery');
    return {
      reasons: game.activePauseReasons as string[],
      overlayOpen: Boolean(overlay?.classList.contains('open')),
      overlayHidden: overlay?.getAttribute('aria-hidden'),
      contextLost: game.__gl.isContextLost(),
      programs: game.renderer.info.programs?.length ?? 0,
      calls: game.renderer.info.render?.calls ?? 0,
      glError: game.__gl.getError() as number
    };
  });
  expect(restored.reasons).toContain('manual');
  expect(restored.reasons).not.toContain('webgl-context-lost');
  expect(restored.overlayOpen).toBe(false);
  expect(restored.overlayHidden).toBe('true');
  expect(restored.contextLost).toBe(false);
  expect(restored.programs).toBeGreaterThan(0);
  expect(restored.calls).toBeGreaterThan(0);
  expect(restored.glError).toBe(0);

  // Clearing the unrelated reason resumes normal gameplay, proving the
  // graphics pause never owned the manual pause state.
  await page.evaluate(() => {
    (window as any).__roam.game.paused = false;
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__roam.game.activePauseReasons as string[]), {
      timeout: 30_000
    })
    .toEqual([]);

  // The same diagnostic capture used by the release smoke path must see the
  // real lifecycle events, not just the test's private listeners.
  expect(diagnostics.events.some((event) => event.kind === 'contextlost')).toBe(true);
  expect(diagnostics.events.some((event) => event.kind === 'contextrestored')).toBe(true);
  await attachWebglDiagnostics(page, diagnostics, errors);

  expect(errors).toEqual([]);
});
