/**
 * A PREVIEW NEVER REPLACES THE FLEET TOKEN (lib/auth.ts writeTokenFile).
 *
 * REPORTED (live): sending Neoncore's epics to testers started three previews — copies of NeonCore,
 * each a whole server — and each wrote its own token into ~/.neoncore/token. Every local agent was
 * then refused (401) by the live server until the file was put back.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('in a preview (NEONCORE_PREVIEW=1) the token file is left alone; outside one it is written', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-token-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const { writeTokenFile, TOKEN_FILE } = await import(`../src/lib/auth.ts?home=${Date.now()}`);
    assert.ok(TOKEN_FILE.startsWith(home), 'the test must not touch the real token file');
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, 'live-token\n');

    process.env.NEONCORE_PREVIEW = '1';
    assert.equal(writeTokenFile('preview-token'), false);
    assert.equal(fs.readFileSync(TOKEN_FILE, 'utf8').trim(), 'live-token', 'a preview replaced the live token');

    delete process.env.NEONCORE_PREVIEW;
    assert.equal(writeTokenFile('live-token-2'), true);
    assert.equal(fs.readFileSync(TOKEN_FILE, 'utf8').trim(), 'live-token-2');
  } finally {
    delete process.env.NEONCORE_PREVIEW;
    process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
