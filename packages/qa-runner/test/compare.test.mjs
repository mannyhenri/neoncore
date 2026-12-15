/**
 * THE MOCKUP AND THE BUILT PAGE, COMPARED (NeonCore 2.0 plan, §5: "have QA compare the result against
 * it") — not two pictures for a person to squint at: how alike they are, and where they differ.
 * In the browser the runner already drives (Playwright, canvas pixels) — no image library.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, compareImages } from '../src/index.mjs';
import { tmp } from './helpers.mjs';

async function shot(dir, name, body) {
  const html = join(dir, `${name}.html`);
  writeFileSync(html, `<!doctype html><html><body style="margin:0;font:16px sans-serif">${body}</body></html>`);
  const r = await render({ htmlFile: html, outDir: dir, name: `${name}.png` });
  assert.equal(r.status, 'passed', r.error);
  return r.screenshot;
}

test('the same page: alike; a different page: not; the differences drawn', async () => {
  const dir = tmp();
  const a = await shot(dir, 'a', '<h1 style="background:#123;color:#fff;padding:40px">Invoices</h1><button>Export CSV</button>');
  const same = await shot(dir, 'same', '<h1 style="background:#123;color:#fff;padding:40px">Invoices</h1><button>Export CSV</button>');
  const other = await shot(dir, 'other', '<div style="background:#f60;height:800px">Something else entirely</div>');

  const alike = await compareImages({ a, b: same, outDir: dir });
  assert.equal(alike.status, 'passed', alike.error);
  assert.equal(alike.similarity, 1);

  const apart = await compareImages({ a, b: other, outDir: dir, name: 'diff-other.png' });
  assert.equal(apart.status, 'passed', apart.error);
  assert.ok(apart.similarity < 0.5, `similarity ${apart.similarity}`);
  assert.ok(existsSync(apart.diff), 'the differences, as a picture');
});

test('a picture it cannot read: blocked, with why', async () => {
  const r = await compareImages({ a: '/no/such.png', b: '/no/such.png', outDir: tmp() });
  assert.equal(r.status, 'blocked');
  assert.match(r.error, /cannot read/);
});
