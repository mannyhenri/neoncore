/**
 * A LINK IS HANDED OUT ONLY ONCE ITS ADDRESS IS ONLINE.
 *
 * cloudflared prints a quick tunnel's address the moment it is created ("it may take some time to be
 * reachable") — and on 2026-12-16 the addresses it printed did not exist for minutes. NeonCore marked
 * the preview live and gave testers the link at once: "This site can't be reached". And each server
 * restart left its tunnels running with nobody owning them.
 *
 *   waitReachable × 4   online at once · online after a while · never (gives up) · its tunnel died
 *   orphanTunnels × 5   ours and orphaned → reaped; ours with a live parent, a named tunnel,
 *                       someone else's quick tunnel, another program → left alone
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitReachable, orphanTunnels } from '../src/lib/tester/tunnel.ts';

test('address: 4 ways a new address can go — a link waits for the one that is online', async () => {
  const seen: string[] = [];
  assert.equal(await waitReachable('https://a-b.trycloudflare.com', { probe: async (h) => { seen.push(h); return true; }, everyMs: 1 }), true);
  assert.deepEqual(seen, ['a-b.trycloudflare.com'], 'it asks about the hostname');

  let n = 0;
  assert.equal(await waitReachable('https://late.trycloudflare.com', { probe: async () => ++n >= 4, everyMs: 1, timeoutMs: 5000 }), true);
  assert.equal(n, 4, 'it keeps asking until the address exists');

  const t0 = Date.now();
  assert.equal(await waitReachable('https://never.trycloudflare.com', { probe: async () => false, everyMs: 5, timeoutMs: 60 }), false);
  assert.ok(Date.now() - t0 < 2000, 'it gives up');

  let asked = 0;
  assert.equal(await waitReachable('https://dead.trycloudflare.com', { probe: async () => { asked++; return false; }, everyMs: 1, timeoutMs: 5000, alive: () => asked < 2 }), false);
  assert.ok(asked <= 2, 'it stops when its tunnel is gone');
  assert.equal(await waitReachable('not a url', { probe: async () => true }), false);
});

test('orphans: 5 processes — only a tunnel NeonCore started and nobody owns is reaped', () => {
  const PS = [
    '  101     1 cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4101',          // ours, orphaned
    '  102   900 cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4041',          // ours, owned by a running server
    '  103     1 cloudflared tunnel --no-autoupdate run --url http://127.0.0.1:4041 mine', // a named tunnel
    '  104     1 cloudflared tunnel --url http://localhost:3000',                           // someone's own quick tunnel
    '  105     1 node server.js --url http://127.0.0.1:4101',                               // another program
  ].join('\n');
  assert.deepEqual(orphanTunnels(PS), [101]);
});

test('a stopped preview takes its tunnel with it: a child that leads no process group is still killed', async () => {
  const { spawn } = await import('node:child_process');
  const { killTreeForTests } = await import('../src/lib/tester/previews.ts');
  const kinds = [{ name: 'a tunnel (in the server\'s group)', detached: false }, { name: 'the app (its own group)', detached: true }];
  for (const k of kinds) {
    const child = spawn('sleep', ['30'], { detached: k.detached, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 100));
    killTreeForTests(child);
    const gone = await new Promise<boolean>((resolve) => { const t = setTimeout(() => resolve(false), 2500); child.once('exit', () => { clearTimeout(t); resolve(true); }); });
    assert.equal(gone, true, k.name);
  }
});
