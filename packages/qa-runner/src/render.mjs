/**
 * render — a screenshot of a local HTML page (a feature's approved mockup, lib/mockups.ts), drawn
 * OFFLINE: scripts off and every request refused, so a page written by an agent can show itself and
 * do nothing else.
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export async function render({ htmlFile, outDir, name = 'mockup.png' }) {
  let html;
  try { html = readFileSync(htmlFile, 'utf8'); } catch (err) { return { status: 'blocked', error: `cannot read ${htmlFile}: ${err.message}` }; }
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, javaScriptEnabled: false });
    await context.route('**/*', (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    const screenshot = join(outDir, name);
    await page.screenshot({ path: screenshot, fullPage: true, timeout: 10_000 });
    return { status: 'passed', screenshot };
  } catch (err) {
    return { status: 'failed', error: err.message };
  } finally {
    await browser.close().catch(() => {});
  }
}
