/**
 * LIVE CHECK — can this Mac run phones for testers? Boots a real iPhone simulator and/or Android
 * emulator with the app you give it, takes a frame, taps, takes another, types, and shuts it down.
 * Frames are saved so you can look at them. Uses a throwaway database: it never touches NeonCore's.
 *
 *   npx tsx scripts/check-phones.ts --ios path/to/App.app [--device "iPhone 16 Pro"] \
 *                                   --android path/to/app.apk --avd Pixel_9 [--tap 0.5,0.45] [--out dir]
 *
 * A web app instead: --url opens it in the phone's browser (Safari / Chrome). Give the address as
 * this Mac sees it (http://localhost:…); the Android emulator is sent to 10.0.2.2, which is this Mac.
 *   npx tsx scripts/check-phones.ts --url http://localhost:8188/studio --ios-web --android-web --avd Pixel_9
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NEONCORE_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-check-phones-')), 'check.db');
const { realSimDriver } = await import('../src/lib/tester/sims.js');
const { DEFAULT_BUILD_SETTINGS } = await import('../src/lib/tester/build-settings.js');

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
const out = arg('out') || fs.mkdtempSync(path.join(os.tmpdir(), 'nc-phones-'));
const [tx, ty] = (arg('tap') || '0.5,0.45').split(',').map(Number);
fs.mkdirSync(out, { recursive: true });

const tools = await realSimDriver.tools();
console.log('tools:', JSON.stringify(tools));
let failed = false;

async function check(platform: 'ios' | 'android', appPath: string, url = '') {
  const settings = JSON.parse(JSON.stringify(DEFAULT_BUILD_SETTINGS));
  settings.sims.iosDevice = arg('device') || settings.sims.iosDevice;
  settings.sims.androidAvd = arg('avd');
  const t0 = Date.now();
  const dev = await realSimDriver.start(platform, { sessionId: `check${Date.now()}`, appPath: appPath ? path.resolve(appPath) : '', url: url || undefined, settings, port: 5570 }, (s) => process.stdout.write(`  ${platform}: ${s}`));
  console.log(`  ${platform}: live in ${((Date.now() - t0) / 1000).toFixed(0)}s — ${dev.name}, ${dev.width}x${dev.height} @${dev.scale}x`);
  try {
    await new Promise((r) => setTimeout(r, url ? 8000 : 2500));   // let the app (or the page) draw
    const f1 = Date.now(); const a = await realSimDriver.frame(platform, dev, 400);
    console.log(`  ${platform}: frame ${a.length} bytes in ${Date.now() - f1} ms`);
    fs.writeFileSync(path.join(out, `${platform}-1-launched.jpg`), a);
    try {
      await realSimDriver.input(platform, dev, { type: 'tap', x: tx, y: ty });
      await realSimDriver.input(platform, dev, { type: 'text', text: 'hi there' });
      await new Promise((r) => setTimeout(r, 1200));
      const b = await realSimDriver.frame(platform, dev, 400);
      fs.writeFileSync(path.join(out, `${platform}-2-after-tap.jpg`), b);
      console.log(`  ${platform}: tapped (${tx},${ty}) and typed; the screen ${a.equals(b) ? 'did NOT change' : 'changed'}`);
    } catch (err) { console.log(`  ${platform}: input — ${err instanceof Error ? err.message : err}`); }
  } finally {
    await realSimDriver.stop(platform, dev);
    console.log(`  ${platform}: stopped and removed`);
  }
}

const web = arg('url');
// Safari tries localhost over IPv6 first; NeonCore's own phone addresses use 127.0.0.1 (lib/tester/sims.ts phoneUrl).
const phoneSees = (platform: 'ios' | 'android') => web.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/, platform === 'android' ? '//10.0.2.2' : '//127.0.0.1');
for (const [platform, app] of [['ios', arg('ios')], ['android', arg('android')]] as const) {
  const asWeb = !!web && process.argv.includes(`--${platform}-web`);
  if (!app && !asWeb) continue;
  try { await check(platform, asWeb ? '' : app, asWeb ? phoneSees(platform) : ''); } catch (err) { failed = true; console.log(`  ${platform}: FAILED — ${err instanceof Error ? err.message : err}`); }
}
console.log(`frames in ${out}`);
process.exit(failed ? 1 : 0);
