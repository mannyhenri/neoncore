/**
 * "WHY ARE YOU ALWAYS OPENING NEW TERMINALS RANDOMLY?" — `➜ ~ bash "/var/folders/…/neoncore-launch-….sh"`.
 * The server's test suite calls openInTerminal; it set NEONCORE_TERMINAL=log to stay headless, but
 * nothing read it — every full test run opened a real iTerm2 / Terminal.app window on the person's
 * screen (and the test flaked when the window was slow).
 *
 *   NEONCORE_TERMINAL=log → no window: the launch script runs in the background, its output to a log
 *   NODE_ENV=test         → no window, and nothing is run: the script is written, that is all
 *   otherwise             → a real terminal, as before
 *
 * Checked with a fake osascript / pgrep / gnome-terminal… first on PATH: any call is recorded.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInTerminal } from '../src/lib/open-directory.ts';

const WINDOW_OPENERS = ['osascript', 'pgrep', 'gnome-terminal', 'xfce4-terminal', 'konsole', 'xterm', 'cmd.exe'];

async function launch(mode: { NODE_ENV?: string; NEONCORE_TERMINAL?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'term-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const calls = path.join(dir, 'calls.log');
  for (const name of WINDOW_OPENERS) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\nexit 0\n`, { mode: 0o755 });
  }
  const ran = path.join(dir, 'ran');
  const prev = { ...process.env };
  process.env.PATH = `${bin}:${prev.PATH}`;
  for (const k of ['NODE_ENV', 'NEONCORE_TERMINAL'] as const) { if (mode[k] === undefined) delete process.env[k]; else process.env[k] = mode[k]; }
  try {
    const err = openInTerminal(dir, [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(ran)}, "yes")`], "sess-t", {});
    assert.equal(err, null);
    const deadline = Date.now() + 5000;
    while (mode.NEONCORE_TERMINAL === 'log' && Date.now() < deadline && !fs.existsSync(ran)) await new Promise((r) => setTimeout(r, 50));
    if (mode.NEONCORE_TERMINAL !== 'log') await new Promise((r) => setTimeout(r, 300));
    return { windows: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '', ran: fs.existsSync(ran) };
  } finally {
    process.env = prev;
  }
}

test('NEONCORE_TERMINAL=log: no window, and the launch still runs', async () => {
  const r = await launch({ NEONCORE_TERMINAL: 'log', NODE_ENV: 'test' });
  assert.equal(r.windows, '', 'nothing that opens a window was called');
  assert.equal(r.ran, true, 'the command ran, headless');
});

test('under the test suite: no window, and nothing is run', async () => {
  const r = await launch({ NODE_ENV: 'test' });
  assert.equal(r.windows, '');
  assert.equal(r.ran, false);
});
