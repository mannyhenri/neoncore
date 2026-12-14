/**
 * How alike two screenshots are — the approved mockup and the built page (NeonCore 2.0 plan, §5).
 * In Chromium (the browser this runner already drives): both drawn on a canvas at the same width,
 * the overlap compared pixel by pixel with a tolerance (anti-aliasing, font hinting), a height the
 * other lacks counted as different. Writes the differences as a picture: the page dimmed, what
 * differs in red.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const WIDTH = 1280;
const MAX_HEIGHT = 4000;
const TOLERANCE = 48;   // the sum of |Δr|+|Δg|+|Δb| a pixel may differ by and still count as the same

export async function compareImages({ a, b, outDir, name = 'diff.png' }) {
  let da, db;
  try { da = readFileSync(a).toString('base64'); db = readFileSync(b).toString('base64'); }
  catch (err) { return { status: 'blocked', error: `cannot read a screenshot: ${err.message}` }; }
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    const out = await page.evaluate(async ({ da, db, WIDTH, MAX_HEIGHT, TOLERANCE }) => {
      const load = (b64) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('not an image')); i.src = `data:image/png;base64,${b64}`; });
      const [ia, ib] = await Promise.all([load(da), load(db)]);
      const scaled = (img) => Math.min(MAX_HEIGHT, Math.round(img.naturalHeight * (WIDTH / img.naturalWidth)));
      const ha = scaled(ia), hb = scaled(ib), h = Math.max(ha, hb), overlap = Math.min(ha, hb);
      const draw = (img, ih) => { const c = document.createElement('canvas'); c.width = WIDTH; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, WIDTH, h); x.drawImage(img, 0, 0, WIDTH, ih); return x.getImageData(0, 0, WIDTH, h); };
      const pa = draw(ia, ha), pb = draw(ib, hb);
      const diff = document.createElement('canvas'); diff.width = WIDTH; diff.height = h;
      const dx = diff.getContext('2d'); const dd = dx.createImageData(WIDTH, h);
      let same = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < WIDTH; x++) {
        const i = (y * WIDTH + x) * 4;
        const d = Math.abs(pa.data[i] - pb.data[i]) + Math.abs(pa.data[i + 1] - pb.data[i + 1]) + Math.abs(pa.data[i + 2] - pb.data[i + 2]);
        const alike = y < overlap && d <= TOLERANCE;
        if (alike) same++;
        const g = Math.round((pa.data[i] + pa.data[i + 1] + pa.data[i + 2]) / 3);
        if (alike) { dd.data[i] = dd.data[i + 1] = dd.data[i + 2] = 200 + Math.round(g * 55 / 255); }
        else { dd.data[i] = 230; dd.data[i + 1] = 40; dd.data[i + 2] = 40; }
        dd.data[i + 3] = 255;
      }
      dx.putImageData(dd, 0, 0);
      return { similarity: same / (WIDTH * h), png: diff.toDataURL('image/png').split(',')[1] };
    }, { da, db, WIDTH, MAX_HEIGHT, TOLERANCE });
    const diff = join(outDir, name);
    writeFileSync(diff, Buffer.from(out.png, 'base64'));
    return { status: 'passed', similarity: Math.round(out.similarity * 1000) / 1000, diff };
  } catch (err) {
    return { status: 'failed', error: err.message };
  } finally {
    await browser.close().catch(() => {});
  }
}
