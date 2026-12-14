/**
 * An app QA started is not left running when the server stops (SIGINT/SIGTERM → process.exit):
 * it was started detached, in its own process group, and nothing stopped it on the way out.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const free = () => new Promise<number>((r) => { const s = net.createServer().listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
const answers = async (port: number) => { try { await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(800) }); return true; } catch { return false; } };

test('the server exits: the app QA started stops with it', async () => {
  const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/qa-app-then-exit.ts');
  // A free port can be taken by another test file running alongside before the app listens on it: try another.
  let port = 0; let r: ReturnType<typeof spawnSync<string>> | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    port = await free();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-exit-'));
    r = spawnSync(process.execPath, ['--import', 'tsx', fixture, String(port), dir], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_ENV: 'test' } });
    if (!/EADDRINUSE/.test(`${r.stdout}${r.stderr}`)) break;
  }
  r = r!;
  assert.match(r.stdout, /APP-UP/, r.stderr.slice(-500));
  let up = true;
  for (let i = 0; i < 30 && up; i++) { up = await answers(port); if (up) await new Promise((res) => setTimeout(res, 100)); }
  if (up) spawnSync('pkill', ['-f', `listen(${port})`]);
  assert.equal(up, false, 'the app is still answering after the server exited');
});
