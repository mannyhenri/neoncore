/**
 * Browser test for Change impact (AC-7). Chromium with WebGL. The dashboard is served by its own
 * Vite dev server on a port of its own; the test answers every /api call itself (ui.ts) with data
 * the real server produced, so the live NeonCore server is never used.
 *
 *   npx playwright test -c acceptance/codeatlas-impact/playwright.config.ts ac-7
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
