import { describe, it, expect } from 'vitest';
import { createClient, ApiError, type MeaningEstimate, type MeaningState, type AtlasAsk } from '@neoncore/client';

/**
 * CodeAtlas meaning in the shared client (docs/codeatlas-meaning/plan.md T9): the calls the Atlas's
 * Explain dialog, inspector, Ask box and Concepts tab use. SET-BASED: one row per method — the
 * request it sends (method, path, body) — so a method left out, or a wrong path or body, fails here.
 * The run body is exactly {estimateId}: the locked AC-1 browser test reads it.
 */

type Seen = { method: string; url: string; body: unknown };
function recorder(status = 200, reply: unknown = { id: 'x' }) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    seen.push({ method: (init?.method ?? 'GET').toUpperCase(), url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  };
  return { seen, client: createClient({ baseUrl: 'http://box:4040', fetchImpl }) };
}
type C = ReturnType<typeof createClient>;

const ROWS: { name: string; call: (c: C) => Promise<unknown>; method: string; url: string; body: unknown }[] = [
  { name: 'estimateMeaning', call: (c) => c.estimateMeaning('a 1'), method: 'POST', url: '/api/atlas/a%201/meaning/estimate', body: {} },
  { name: 'cancelMeaningEstimate', call: (c) => c.cancelMeaningEstimate('a1', 'e 1'), method: 'POST', url: '/api/atlas/a1/meaning/estimate/e%201/cancel', body: {} },
  { name: 'runMeaning', call: (c) => c.runMeaning('a1', 'e1'), method: 'POST', url: '/api/atlas/a1/meaning/run', body: { estimateId: 'e1' } },
  { name: 'runMeaning wait', call: (c) => c.runMeaning('a1', 'e1', { wait: true }), method: 'POST', url: '/api/atlas/a1/meaning/run?wait=1', body: { estimateId: 'e1' } },
  { name: 'getMeaningRun', call: (c) => c.getMeaningRun('a1', 'r 1'), method: 'GET', url: '/api/atlas/a1/meaning/runs/r%201', body: undefined },
  { name: 'getMeaning', call: (c) => c.getMeaning('a 1'), method: 'GET', url: '/api/atlas/a%201/meaning', body: undefined },
  { name: 'askAtlas', call: (c) => c.askAtlas('a1', 'Where is foo?'), method: 'POST', url: '/api/atlas/a1/ask', body: { question: 'Where is foo?' } },
  { name: 'askAtlas wait', call: (c) => c.askAtlas('a1', 'Q', { wait: true }), method: 'POST', url: '/api/atlas/a1/ask?wait=1', body: { question: 'Q' } },
  { name: 'getAtlasAsk', call: (c) => c.getAtlasAsk('a1', 'q 1'), method: 'GET', url: '/api/atlas/a1/ask/q%201', body: undefined },
];

describe('client: CodeAtlas meaning', () => {
  it('covers every meaning method of the client', () => {
    const methods = [...new Set(ROWS.map((r) => r.name.split(' ')[0]))].sort();
    expect(methods).toEqual(['askAtlas', 'cancelMeaningEstimate', 'estimateMeaning', 'getAtlasAsk', 'getMeaning', 'getMeaningRun', 'runMeaning']);
    const { client } = recorder();
    for (const m of methods) expect(typeof (client as unknown as Record<string, unknown>)[m], m).toBe('function');
  });

  for (const row of ROWS) {
    it(`${row.name} sends ${row.method} ${row.url}`, async () => {
      const { seen, client } = recorder();
      await row.call(client);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual({ method: row.method, url: `http://box:4040${row.url}`, body: row.body });
    });
  }

  it('answers come back typed; a refusal is an ApiError with the server reason', async () => {
    const estimate: MeaningEstimate = { id: 'e1', mapId: 'a1', items: { functions: 4, files: 3, folders: 3, repository: 1 }, pending: [{ level: 'repository', id: '.' }], estimatedTokens: 900, estimatedMinutes: 4.5, tokenCap: 1_000_000 };
    expect((await recorder(201, estimate).client.estimateMeaning('a1')).items.functions).toBe(4);
    const state: MeaningState = { mapId: 'a1', summaries: [{ level: 'file', id: 'a.ts', purpose: 'p', inputsOutputs: 'io', sideEffects: 'se', surprises: 's', stale: true }], concepts: [{ name: 'Invoice', meaning: 'm', links: ['a.ts'] }], stale: 1, staleItems: [{ level: 'file', id: 'a.ts' }] };
    expect((await recorder(200, state).client.getMeaning('a1')).stale).toBe(1);
    const ask: AtlasAsk = { id: 'q1', mapId: 'a1', question: 'Q', status: 'answered', evidence: 'insufficient', text: null, citations: [], dropped: ['x'], summariesMissing: false };
    expect((await recorder(200, ask).client.askAtlas('a1', 'Q')).evidence).toBe('insufficient');
    const refused = recorder(409, { error: 'that estimate was cancelled' });
    await expect(refused.client.runMeaning('a1', 'e1')).rejects.toBeInstanceOf(ApiError);
    await expect(refused.client.runMeaning('a1', 'e1')).rejects.toThrow(/cancelled/);
  });
});
