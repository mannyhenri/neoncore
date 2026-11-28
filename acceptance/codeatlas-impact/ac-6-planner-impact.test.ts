/**
 * AC-6 — when a feature's "CE: Phase 2 — Plan" stage is launched, the run it starts carries a
 * "## Change impact" section: the impact of what the feature's brief names (src/c.ts and `a()`),
 * computed from the map of the stage's repo — affected symbols, the risk band, the retest files —
 * with every repo id quoted as data, and a pointer to neoncore_atlas_impact. A brief that names
 * nothing in the map gets "No impact found" and its stage launches anyway. The Work Standard's
 * SCOPE step offers the tool, in docs/WORK-STANDARD.md and in the standard injected into prompts.
 *
 *   node --import tsx --test acceptance/codeatlas-impact/ac-6-planner-impact.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { exitWhenDone, makeRepo } from './helpers.ts';

exitWhenDone();

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const { installStubIO } = await import('../../server/test/helpers/stub-io.ts');
const io = installStubIO();
const express = (await import('express')).default;
const db = (await import('../../server/src/db.ts')).default;
const goalPilots = (await import('../../server/src/routes/goal-pilots.ts')).default;
const goals = (await import('../../server/src/routes/goals.ts')).default;
const atlas = (await import('../../server/src/routes/atlas.ts')).default;
const { stagesOf } = await import('../../server/src/lib/goal-pilot.ts');
const { stopGoalPilotRunner, sweepPilots } = await import('../../server/src/lib/goal-pilot-runner.ts');

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use('/api/goal-pilots', goalPilots);
app.use('/api/goals', goals);
app.use('/api/atlas', atlas);
const server = await new Promise<import('node:http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => { stopGoalPilotRunner(); server.close(); });

async function post(url: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const t = await res.text();
  return { status: res.status, json: t ? JSON.parse(t) : null };
}

let n = 0;
function cartridge(repo: string): string {
  const id = `impact-cartridge-${++n}`;
  db.prepare(`INSERT INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type)
              VALUES (?, ?, 'box', ?, ?, 'idle', ?, ?, 'claude')`).run(id, `box/${path.basename(repo)}`, repo, path.basename(repo), new Date().toISOString(), `sess-${id}`);
  io.connect(id);
  return id;
}
const lastPrompt = (agentId: string) => {
  const hits = io.emissions.filter((e) => e.event === 'command_send' && e.room === `agent:${agentId}`);
  return hits.length ? String((hits[hits.length - 1].payload as { text: string }).text) : '';
};
const requestIdIn = (p: string) => (p.match(/\[NeonCore goal pilot · (?:scope|pipeline) request ([0-9a-f-]+)\]/) || [])[1] ?? '';

/** A feature with this brief, planned as ONE stage — CE: Phase 2 — Plan — started on `repo`. Returns the run's context. */
async function launchPlan(repo: string, label: string, inScope: string): Promise<string> {
  cartridge(repo);
  const planner = cartridge(`${repo}-planner`);
  const created = await post('/api/goal-pilots', {
    intake: { goal: `Impact acceptance ${label}`, context: 'Acceptance fixture.', workType: 'feature', done: 'It works.', involvement: 'balanced' },
    plannerAgentId: planner,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const pilotId = created.json.pilot.id as string;
  const brief = {
    slug: `impact-${label}`, summary: 'A change to the fixture.', successMetric: 'The change is planned.', inScope,
    invariants: 'Nothing else changes.', outOfScope: 'Everything else.', rabbitHoles: 'None.', assumptions: 'None.',
    acceptanceCriteria: 'When planned, the system shall be planned.',
  };
  const criteria = [{ text: 'When planned, the system shall be planned.', expect: 'A plan exists.', verify: 'checklist' }];
  let r = await post(`/api/goal-pilots/requests/${requestIdIn(lastPrompt(planner))}/submit`, { result: { status: 'complete', size: 'small', brief, criteria } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await post(`/api/goal-pilots/requests/${requestIdIn(lastPrompt(planner))}/submit`, {
    result: { message: 'Plan it.', stages: [{ template: 'CE: Phase 2 — Plan', title: 'Plan', why: 'Plan first.', focus: 'Plan the change.', optional: false }], alternatives: [] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await post(`/api/goal-pilots/${pilotId}/accept-plan`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await post(`/api/goal-pilots/${pilotId}/start`, { repos: [{ repoPath: repo, agentType: 'claude' }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));

  // The impact needs a map: the stage may take a moment to launch. Wait for its run (bounded).
  const end = Date.now() + 240_000;
  let runId = '';
  while (Date.now() < end) {
    const plan = stagesOf(pilotId).find((s) => s.template === 'CE: Phase 2 — Plan');
    if (plan?.runId) { runId = plan.runId; break; }
    if (plan && ['failed', 'cancelled'].includes(plan.status)) assert.fail(`the Plan stage ${plan.status}: ${plan.resultSummary || plan.waitReason}`);
    sweepPilots();
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(runId, `${label}: the Plan stage never launched: ${JSON.stringify(stagesOf(pilotId).map((s) => [s.template, s.status, s.waitReason]))}`);
  return String((db.prepare('SELECT initial_context FROM workflows WHERE id = ?').get(runId) as { initial_context: string }).initial_context ?? '');
}

/** The "## Change impact" section of a context: from its heading to the next "## " heading. */
function impactSection(ctx: string): string {
  const at = ctx.search(/^## Change impact/m);
  assert.ok(at >= 0, `no "## Change impact" section in the Plan stage's context:\n${ctx.slice(0, 1500)}`);
  const rest = ctx.slice(at + 3);
  const next = rest.search(/^## /m);
  return ctx.slice(at, next >= 0 ? at + 3 + next : undefined);
}
const REPO_DATA = /<repo-data\b[^>]*>([\s\S]*?)<\/repo-data>/g;
const insideRepoData = (s: string) => [...s.matchAll(REPO_DATA)].map((m) => m[1]).join('\n');
const outsideRepoData = (s: string) => s.replace(REPO_DATA, '');

test('AC-6: the Plan stage receives the impact of what the brief names; nothing named → "No impact found"', async () => {
  // Named: the file src/c.ts and the function `a()`.
  const repo = makeRepo();
  const ctx = await launchPlan(repo, 'named', 'Change how src/c.ts doubles its input, and make `a()` add two instead of one.');
  const section = impactSection(ctx);
  assert.match(section, /neoncore_atlas_impact/, 'the section points the planner at the tool');
  const data = insideRepoData(section);
  for (const id of ['src/b.ts#b', 'src/a.ts#a', 'src/main.ts#main']) assert.ok(data.includes(id), `affected ${id} is not in the impact report (inside <repo-data>)`);
  assert.ok(data.includes('test/a.test.ts'), 'the retest file test/a.test.ts is not in the report');
  assert.ok(!data.includes('src/d.ts#d') && !data.includes('src/e.ts#e'), 'd() and e() are not affected by c.ts or a()');
  assert.match(section, /\b(Low|Medium|High)\b/, 'the risk band is in the report');
  // Quoted as data: what came from the repo appears only inside <repo-data>.
  const outside = outsideRepoData(section);
  for (const id of ['src/b.ts#b', 'src/main.ts#main', 'test/a.test.ts', 'test/hist.test.ts']) {
    assert.ok(!outside.includes(id), `${id} appears outside <repo-data> in the impact section`);
  }

  // Nothing named: ordinary words ("a", "main", "data") are not names.
  const repo2 = makeRepo();
  const ctx2 = await launchPlan(repo2, 'unnamed', 'Add a small export of the main data to a new report page.');
  const section2 = impactSection(ctx2);
  assert.match(section2, /no impact found/i);
  assert.equal(insideRepoData(section2).includes('src/main.ts#main'), false, 'the word "main" is not the symbol main()');
});

test('AC-6: the Work Standard\'s SCOPE step offers neoncore_atlas_impact', async () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'WORK-STANDARD.md'), 'utf8');
  const start = doc.search(/^### 1\. SCOPE/m);
  const end = doc.search(/^### 2\./m);
  assert.ok(start >= 0 && end > start, 'docs/WORK-STANDARD.md has its SCOPE step');
  assert.match(doc.slice(start, end), /neoncore_atlas_impact/, 'docs/WORK-STANDARD.md SCOPE does not name the impact tool');

  const { WORK_STANDARD_SHORT } = await import('../../server/src/lib/work-standard.ts');
  const scopeLine = WORK_STANDARD_SHORT.split('\n').find((l: string) => /^\s*1\.\s*SCOPE/.test(l));
  assert.ok(scopeLine, 'the injected standard has its SCOPE line');
  assert.match(WORK_STANDARD_SHORT.slice(WORK_STANDARD_SHORT.indexOf(scopeLine!), WORK_STANDARD_SHORT.search(/^\s*2\.\s*REPRODUCE/m)), /neoncore_atlas_impact/,
    'the standard injected into dispatched prompts does not offer the impact tool in SCOPE');
});
