/**
 * AC-5 — a cartridge's MCP server (server/src/mcp-server.ts, spoken to over stdio exactly as a
 * cartridge does) lists neoncore_atlas_impact. Called for a repo that has NO map, it maps it and
 * answers what the impact route answers for that map; after a new commit makes the map older than
 * HEAD, the next call refreshes the same map first — the answer says when, and from which commit —
 * and the new caller of c() is in the blast radius.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-5-mcp-tool.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { A, B, C, MAIN, call, distances, essence, exitWhenDone, git, impactOf, makeRepo, startImpactServer, type ImpactResult } from './helpers.ts';
import { commitAll } from '../codeatlas-map/helpers.ts';

exitWhenDone();

const ROOT = path.resolve(import.meta.dirname, '..', '..');

async function mcpClient(base: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', path.join(ROOT, 'server', 'src', 'mcp-server.ts')],
    cwd: ROOT,
    env: { ...(process.env as Record<string, string>), NEONCORE_URL: base, NEONCORE_FLEET_TOKEN: 'acceptance-token', NEONCORE_AGENT_TYPE: 'claude' },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'acceptance-cartridge', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function viaTool(client: Client, args: Record<string, unknown>): Promise<ImpactResult> {
  const res = await client.callTool({ name: 'neoncore_atlas_impact', arguments: args }, undefined, { timeout: 240_000 });
  const content = res.content as { type: string; text?: string }[];
  assert.ok(!res.isError, `the tool reported an error: ${JSON.stringify(content)}`);
  const texts = content.filter((c) => c.type === 'text');
  assert.equal(texts.length, 1, 'one text content holding the result');
  return JSON.parse(texts[0].text!);
}

test('AC-5: a cartridge calls neoncore_atlas_impact; no map → mapped first; map older than HEAD → refreshed first', async () => {
  const { base, close } = await startImpactServer();
  const client = await mcpClient(base);
  try {
    const tools = await client.listTools();
    assert.ok(tools.tools.some((t) => t.name === 'neoncore_atlas_impact'), `listed tools: ${tools.tools.map((t) => t.name).join(', ')}`);

    // A repo NeonCore has never mapped.
    const repo = makeRepo();
    assert.deepEqual((await call(base, 'GET', '/api/atlas')).json, [], 'no map exists yet');
    const first = await viaTool(client, { repoPath: repo, symbol: C });
    const maps = (await call(base, 'GET', '/api/atlas')).json as { id: string; status: string; source: { path?: string } }[];
    assert.equal(maps.length, 1, 'the tool mapped the repo, once');
    assert.equal(fs.realpathSync(maps[0].source.path!), fs.realpathSync(repo));
    assert.equal(maps[0].status, 'ready');
    assert.equal(first.map.id, maps[0].id);
    assert.equal(first.map.commit, git(repo, ['rev-parse', 'HEAD']));
    assert.ok(!Number.isNaN(Date.parse(first.map.madeAt)), `madeAt is a date: ${first.map.madeAt}`);
    assert.deepEqual(distances(first), { [A]: 2, [B]: 1, [MAIN]: 3 });

    // The same answer as the impact routes give for that map.
    const route = await impactOf(base, first.map.id, { symbol: C });
    assert.deepEqual(essence(first), essence(route), 'the MCP tool and POST /api/atlas/:id/impact disagree');
    const byRepo = await call(base, 'POST', '/api/atlas/impact', { repoPath: repo, symbol: C });
    assert.equal(byRepo.status, 200, JSON.stringify(byRepo.json));
    assert.deepEqual(essence(byRepo.json), essence(first), 'the MCP tool and POST /api/atlas/impact disagree');

    // A new commit: the map is now older than HEAD.
    fs.writeFileSync(path.join(repo, 'src/f.ts'), "import { c } from './c';\n\nexport function f(): number {\n  return c(2);\n}\n");
    const head = commitAll(repo, 'f calls c');
    const after = await viaTool(client, { repoPath: repo, symbol: C });
    assert.equal(after.map.id, first.map.id, 'the same map, refreshed — not a second map');
    assert.equal(after.map.commit, head, 'answered from a map of the new HEAD');
    assert.ok(Date.parse(after.map.madeAt) > Date.parse(first.map.madeAt), `refreshed first: madeAt ${first.map.madeAt} → ${after.map.madeAt}`);
    assert.deepEqual(distances(after), { [A]: 2, [B]: 1, [MAIN]: 3, 'src/f.ts#f': 1 });
    assert.equal(((await call(base, 'GET', '/api/atlas')).json as unknown[]).length, 1);

    // By map id, too.
    const byId = await viaTool(client, { mapId: first.map.id, symbol: C });
    assert.deepEqual(essence(byId), essence(after));
  } finally {
    await client.close();
    await close();
  }
});
