/**
 * Builds a REAL starmap payload for the browser tests: maps a repo through the real server route
 * (server/src/routes/atlas.ts) in a throwaway NeonCore world and writes { map, payload } as JSON.
 *
 *   node --import tsx acceptance/codeatlas-starmap/make-payload.ts <mode> <out.json>
 *     fixture    the CodeAtlas 1 TypeScript practice repo
 *     search     the practice repo plus files and symbols whose names contain "hot"
 *     synthetic  5,000 files in 200 folders
 */
import '../codeatlas-map/setup-env.ts';
import fs from 'node:fs';
import path from 'node:path';
import { commitAll, generateFixtures, git, tmp } from '../codeatlas-map/helpers.ts';

const [mode, out] = process.argv.slice(2);
if (!mode || !out) throw new Error('usage: make-payload.ts <fixture|search|synthetic> <out.json>');

function repoFor(m: string): string {
  if (m === 'fixture' || m === 'search') {
    const { ts } = generateFixtures(tmp('fixtures'));
    if (m === 'search') {
      const add = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(ts, rel)), { recursive: true }); fs.writeFileSync(path.join(ts, rel), text); };
      add('src/hotel.ts', 'export class HotelRoom {\n  rate(): number { return 1; }\n}\nexport function checkIn(): number { return 2; }\n');
      add('src/util/shotgun.ts', 'export function reload(): number { return 3; }\n');
      add('src/thermal.ts', 'export function hotSpotCount(): number { return 4; }\nexport function coldStart(): number { return 5; }\n');
      commitAll(ts, 'add search files');
    }
    return ts;
  }
  if (m === 'synthetic') {
    const repo = tmp('synthetic');
    for (let d = 0; d < 200; d++) {
      const dir = `m${String(d).padStart(3, '0')}`;
      fs.mkdirSync(path.join(repo, dir), { recursive: true });
      for (let f = 0; f < 25; f++) {
        const name = `f${String(f).padStart(2, '0')}`;
        const lines = [f > 0 ? `import { ${dir}_f${String(f - 1).padStart(2, '0')} } from './f${String(f - 1).padStart(2, '0')}';` : ''];
        lines.push(`export function ${dir}_${name}(n: number): number {`);
        for (let i = 0; i < (d * 25 + f) % 40; i++) lines.push(`  if (n > ${i}) n -= ${i + 1};`);
        lines.push(f > 0 ? `  return ${dir}_f${String(f - 1).padStart(2, '0')}(n);` : '  return n;', '}', '');
        fs.writeFileSync(path.join(repo, dir, `${name}.ts`), lines.join('\n'));
      }
    }
    git(repo, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'synthetic'], { GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' });
    return repo;
  }
  throw new Error(`unknown mode ${m}`);
}

const { installStubIO } = await import('../../server/test/helpers/stub-io.ts');
installStubIO();
const express = (await import('express')).default;
const router = (await import('../../server/src/routes/atlas.ts')).default;
const app = express();
app.use(express.json({ limit: '50mb' }));
app.use('/api/atlas', router);
const server = await new Promise<import('node:http').Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

try {
  const repo = repoFor(mode);
  const made = await fetch(`${base}/api/atlas?wait=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: repo }) });
  const map = await made.json();
  if (map.status !== 'ready') throw new Error(`mapping failed: ${JSON.stringify(map)}`);
  const res = await fetch(`${base}/api/atlas/${map.id}/starmap`);
  if (res.status !== 200) throw new Error(`GET /api/atlas/${map.id}/starmap → ${res.status} ${await res.text()}`);
  const payload = await res.json();
  fs.writeFileSync(out, JSON.stringify({ map, payload, repo }));
} finally {
  server.close();
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
}
