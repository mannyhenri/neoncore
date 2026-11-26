/**
 * The per-run token cap setting (docs/codeatlas-meaning/plan.md T9): `atlas_meaning_token_cap` in
 * NeonCore settings. PUT /api/settings accepts a whole number ≥ 0 or blank (back to the default of
 * 1,000,000) and refuses everything else, writing nothing; the run reads the stored value.
 *   accepted  '0' · '250000' · ' 42 ' · '' (default)
 *   refused   '-1' · '1.5' · 'abc' · '1e6' · '0x10' · '99999999999999999999' (not a safe integer)
 */
import './helpers/isolated-db.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { default: settings } = await import('../src/routes/settings.ts');
const { tokenCap, DEFAULT_TOKEN_CAP } = await import('../src/lib/atlas/meaning-settings.ts');
const app = express();
app.use(express.json());
app.use('/api/settings', settings);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));
const put = async (v: string) => { const r = await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ atlas_meaning_token_cap: v }) }); return { status: r.status, json: await r.json() }; };

test('the token cap: whole numbers ≥ 0 or blank are stored and read back; anything else is refused', async () => {
  assert.equal(DEFAULT_TOKEN_CAP, 1_000_000);
  assert.equal(tokenCap(), DEFAULT_TOKEN_CAP, 'unset → the default');
  for (const [v, want] of [['0', 0], ['250000', 250_000], [' 42 ', 42], ['', DEFAULT_TOKEN_CAP]] as const) {
    const r = await put(v);
    assert.equal(r.status, 200, `${JSON.stringify(v)}: ${JSON.stringify(r.json)}`);
    assert.equal(tokenCap(), want, JSON.stringify(v));
  }
  await put('777');
  for (const v of ['-1', '1.5', 'abc', '1e6', '0x10', '99999999999999999999']) {
    const r = await put(v);
    assert.equal(r.status, 400, `${v} accepted`);
    assert.match(r.json.error, /atlas_meaning_token_cap/);
    assert.equal(tokenCap(), 777, `${v} changed the stored cap`);
  }
});
