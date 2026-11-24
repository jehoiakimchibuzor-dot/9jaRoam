import { defineConfig } from '@playwright/test';

/**
 * One deterministic browser path through the game. rAF is throttled in a
 * headless tab, so the test steps the game loop manually via the ?diag hook.
 */
export default defineConfig({
  testDir: './tests/e2e',
  // The single smoke path now covers two full mission flows plus the original
  // regression suite; give the software-rendered browser enough headroom.
  timeout: 480_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    browserName: 'chromium',
    viewport: { width: 1280, height: 720 },
    launchOptions: {
      args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader']
    }
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5173',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 120_000
  }
});
