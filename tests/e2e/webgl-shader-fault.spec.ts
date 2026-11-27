import { expect, test } from '@playwright/test';
import { collectConsoleErrors } from './console-errors';

/**
 * Proves the release gate still catches a genuine shader failure. The invalid
 * GLSL is compiled by an isolated Three.js renderer on a dedicated fixture
 * page; it never runs in the game and shares no page with the smoke test.
 */
test('release console collector detects a real Three.js shader link failure', async ({ page }) => {
  // Exactly the collector used by the smoke release gate.
  const { errors } = collectConsoleErrors(page);

  const response = await page.goto('/tests/e2e/fixtures/shader-fault.html', { waitUntil: 'load' });
  expect(response?.ok(), 'the isolated shader fixture must be served by Vite').toBe(true);
  await page.waitForFunction(() => Boolean((window as any).__shaderFaultResult), null, {
    timeout: 30_000
  });

  const result = await page.evaluate(() => (window as any).__shaderFaultResult as {
    threeRevision: string;
    webglVersion: string;
    compileStatus: boolean;
    infoLog: string;
    rendered: boolean;
    error: string;
  });

  expect(result.error).toBe('');
  expect(result.rendered).toBe(true);
  expect(result.compileStatus).toBe(false);
  expect(result.infoLog.trim().length).toBeGreaterThan(0);
  expect(result.infoLog).toMatch(/ERROR|not_a_real_glsl_identifier/);

  // The same error list the smoke gate asserts on must contain the genuine
  // Three.js program error with its non-empty compiler log.
  expect(errors.length).toBeGreaterThan(0);
  expect(errors.some((entry) => /THREE\.WebGLProgram: Shader Error/.test(entry))).toBe(true);
  expect(errors.some((entry) => /not_a_real_glsl_identifier/.test(entry))).toBe(true);

  await test.info().attach('shader-fault-result', {
    body: JSON.stringify({ result, errors }, null, 2),
    contentType: 'application/json'
  });

  await page.close();
});
