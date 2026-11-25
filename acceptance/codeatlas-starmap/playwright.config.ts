/**
 * Browser tests for the starmap (AC-1, AC-4, AC-5, AC-6, AC-7, AC-9). Chromium with WebGL, on this
 * Mac. The dashboard is served by its own Vite dev server on a port of its own; the tests answer
 * every /api call themselves (ui.ts), so the live NeonCore server is never used.
 *
 *   npx playwright test -c acceptance/codeatlas-starmap/playwright.config.ts ac-1
 */
import { defineConfig } from '@playwright/test';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PORT = 4199;

export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: /ac-\d+-.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=metal', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: `npm run dev -w dashboard -- --port ${PORT} --strictPort --host 127.0.0.1`,
    cwd: ROOT,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
