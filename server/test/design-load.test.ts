import './helpers/isolated-db.js';
/**
 * LOADING A DESIGN MADE ELSEWHERE — "we should be able to load an html into any of the design
 * items in case it was designed out of the neoncore process."
 *
 * Set-based: LOAD_TARGETS (read from the source) is every item of the Design stage a page can be
 * loaded into; each one is loaded over HTTP, read back, served sandboxed, and found in `design/`.
 * REFUSED is every body that must not be stored, tried against every target.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import { createFeature } from '../src/routes/goals.ts';
import { setMockupSender, requestMockup, submitMockup, approveMockup, currentMockup, mockupGate } from '../src/lib/mockups.js';
import { LOAD_TARGETS, MAX_LOADED_CHARS, type LoadTarget } from '../src/lib/design-pages.js';
import { designAssets, designFiles, ASSETS_DIR } from '../src/lib/design-assets.js';
import { deleteProjectCascade } from '../src/lib/project-delete.js';
import designAssetsRouter from '../src/routes/design-assets.js';
import mockupsRouter from '../src/routes/mockups.js';

installStubIO();
setMockupSender(() => ({ ok: true, queued: false }));
const app = express();
app.use(express.json({ limit: '25mb' }));
app.use('/api/design-assets', designAssetsRouter);
app.use('/api/mockups', mockupsRouter);
let server!: Server;
const base = await new Promise<string>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
});
after(() => server.close());

const ISO = '2026-12-21T00:00:00.000Z';
let n = 0;
function project(): { pid: string; gid: string } {
  const pid = `dl-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at) VALUES (?,NULL,?,'','','#fff',?,?)`).run(pid, 'Grid', ISO, ISO);
  return { pid, gid: createFeature({ projectId: pid, name: 'Crew board', description: '' }) };
}
const page = (title: string) => `<!doctype html><html><head><style>h1{color:teal}</style></head><body><h1>${title}</h1><script>alert(1)</script><p onclick="x()">made elsewhere</p></body></html>`;
const post = (url: string, body: unknown) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Load `html` into one item of the Design stage, the way the dashboard does. */
function load(target: LoadTarget, p: { pid: string; gid: string }, body: Record<string, unknown>) {
  return target === 'feature' ? post(`/api/mockups/feature/${p.gid}/load`, body) : post(`/api/design-assets/${p.pid}/load`, { target, ...body });
}
/** Where the loaded page is served from, and where it lands in the repo folder. */
function where(target: LoadTarget, p: { pid: string; gid: string }): { url: string; file: string } {
  const a = designAssets(p.pid);
  if (target === 'feature') return { url: `/api/mockups/${currentMockup(p.gid)!.id}/html`, file: `${ASSETS_DIR}/mockups/crew-board.html` };
  if (target === 'architecture') return { url: `/api/projects-architecture-not-mounted`, file: `${ASSETS_DIR}/architecture.html` };
  const pg = a.pages.find((x) => x.part === target)!;
  return { url: `/api/design-assets/pages/${pg.id}/html`, file: `${ASSETS_DIR}/${target}/${pg.slug}.html` };
}

test('the targets are the items of the Design stage: the app, the design system, the architecture, and one feature\'s screen', () => {
  assert.deepEqual([...LOAD_TARGETS].sort(), ['app', 'architecture', 'feature', 'system']);
});

for (const target of LOAD_TARGETS) {
  test(`a page made elsewhere loads into "${target}": stored without its scripts, listed, served sandboxed, and in design/`, async () => {
    const p = project();
    const res = await load(target, p, { name: 'Gridlight Manager.html', html: page(`Loaded ${target}`) });
    assert.equal(res.status, 200, await res.clone().text());
    const out = await res.json() as { notes: string[] };
    assert.ok(out.notes.some((x) => /script/i.test(x)), 'the person is told scripts were removed');

    const { url, file } = where(target, p);
    const f = designFiles(p.pid).find((x) => x.path === file);
    assert.ok(f, `${file} is in the folder: ${designFiles(p.pid).map((x) => x.path).join(', ')}`);
    assert.ok(f.content.includes(`<h1>Loaded ${target}</h1>`));
    assert.equal(/<script|onclick/i.test(f.content), false, 'no script and no handler is kept');
    assert.ok(f.content.includes('h1{color:teal}'), 'its own styles are kept');

    if (target !== 'architecture') {
      const served = await fetch(`${base}${url}`);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get('content-security-policy'), 'sandbox');
      assert.ok((await served.text()).includes(`<h1>Loaded ${target}</h1>`));
    }
    const a = designAssets(p.pid);
    if (target === 'feature') {
      const m = a.features[0].mockup!;
      assert.equal(m.status, 'ready', 'a loaded screen waits for review like a drawn one');
      assert.equal(m.agentId, '', 'no cartridge drew it');
      assert.match(m.notes, /Gridlight Manager\.html/);
      assert.equal(a.drawn, 1);
      assert.equal(approveMockup(m.id).status, 'approved', 'and is approved the same way');
    } else if (target === 'architecture') {
      assert.equal(a.architecture.page, true);
    } else {
      assert.deepEqual(a.pages.map((x) => [x.part, x.name]), [[target, 'Gridlight Manager']]);
      const index = designFiles(p.pid).find((x) => x.path === `${ASSETS_DIR}/index.html`)!.content;
      const readme = designFiles(p.pid).find((x) => x.path === `${ASSETS_DIR}/README.md`)!.content;
      for (const doc of [index, readme]) assert.ok(doc.includes(`${target}/${a.pages[0].slug}.html`) && doc.includes('Gridlight Manager'), 'the index and the README link it');
    }
  });
}

/** Every body that is not a page to keep. */
const REFUSED: { why: string; body: Record<string, unknown>; says: RegExp }[] = [
  { why: 'no html', body: { name: 'x.html' }, says: /html/i },
  { why: 'empty html', body: { name: 'x.html', html: '   ' }, says: /html/i },
  { why: 'not a string', body: { name: 'x.html', html: { a: 1 } }, says: /html/i },
  { why: 'plain text', body: { name: 'x.html', html: 'just words, no tags' }, says: /not an HTML page/i },
  { why: 'only a script', body: { name: 'x.html', html: '<script>document.write("hi")</script>' }, says: /nothing left|not an HTML page/i },
  { why: 'too large', body: { name: 'x.html', html: `<p>${'a'.repeat(MAX_LOADED_CHARS)}</p>` }, says: /characters/i },
];
for (const target of LOAD_TARGETS) {
  test(`"${target}" refuses what is not a page, says why, and keeps what it had`, async () => {
    const p = project();
    assert.equal((await load(target, p, { name: 'Kept.html', html: page('Kept') })).status, 200);
    const before = JSON.stringify(designFiles(p.pid));
    for (const r of REFUSED) {
      const res = await load(target, p, r.body);
      assert.equal(res.status, 400, `${r.why}: ${res.status}`);
      assert.match((await res.json() as { error: string }).error, r.says, r.why);
    }
    assert.equal(JSON.stringify(designFiles(p.pid)), before, 'nothing changed');
  });
}

test('the app and the design system hold several loaded pages, each under its own name; one can be removed', async () => {
  const p = project();
  for (const target of ['app', 'system'] as const) {
    for (const name of ['Manager.html', 'Manager.html', 'Crew view.htm']) assert.equal((await load(target, p, { name, html: page(name) })).status, 200);
  }
  const a = designAssets(p.pid);
  assert.equal(a.pages.length, 6);
  for (const target of ['app', 'system'] as const) {
    const mine = a.pages.filter((x) => x.part === target);
    assert.deepEqual(mine.map((x) => x.name), ['Manager', 'Manager', 'Crew view']);
    assert.equal(new Set(mine.map((x) => x.slug)).size, 3, 'two pages with one name do not share a file');
  }
  const gone = a.pages[0];
  const del = await fetch(`${base}/api/design-assets/${p.pid}/pages/${gone.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await del.json() as { assets: ReturnType<typeof designAssets> }).assets.pages.length, 5);
  assert.equal((await fetch(`${base}/api/design-assets/pages/${gone.id}/html`)).status, 404);
  assert.equal(designFiles(p.pid).some((f) => f.path === `${ASSETS_DIR}/${gone.part}/${gone.slug}.html`), false);
  const other = project();
  assert.equal((await fetch(`${base}/api/design-assets/${other.pid}/pages/${a.pages[1].id}`, { method: 'DELETE' })).status, 404, 'a page is removed through its own project only');
  assert.equal(designAssets(p.pid).pages.length, 5);
});

test('loading into a feature replaces what was there (drawing, drawn or approved), and the build waits for the review', async () => {
  const p = project();
  const { mockup } = requestMockup(p.gid, 'agent-1');
  assert.equal((await load('feature', p, { name: 'a.html', html: page('Over a drawing in progress') })).status, 200);
  assert.equal(currentMockup(p.gid)!.status, 'ready');
  assert.throws(() => submitMockup(mockup.id, { html: page('late') }), /not waiting/, 'the cartridge that was drawing cannot overwrite it');
  approveMockup(currentMockup(p.gid)!.id);
  assert.equal((await load('feature', p, { name: 'b.html', html: page('Over an approved one') })).status, 200);
  const cur = currentMockup(p.gid)!;
  assert.equal(cur.status, 'ready');
  assert.ok(cur.html.includes('Over an approved one'));
  assert.match(mockupGate(p.gid, 'medium', true), /waiting for your review/);
  assert.equal((await post('/api/mockups/feature/nope/load', { name: 'a.html', html: page('x') })).status, 404);
});

test('an unknown target or project is refused; deleting the project takes its loaded pages', async () => {
  const p = project();
  assert.equal((await post(`/api/design-assets/${p.pid}/load`, { target: 'nope', name: 'a.html', html: page('x') })).status, 400);
  assert.equal((await post(`/api/design-assets/${p.pid}/load`, { target: 'feature', name: 'a.html', html: page('x') })).status, 400, 'a feature is loaded through the feature');
  assert.equal((await post('/api/design-assets/nope/load', { target: 'app', name: 'a.html', html: page('x') })).status, 404);
  await load('app', p, { name: 'a.html', html: page('x') });
  deleteProjectCascade(p.pid);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM design_pages WHERE project_id = ?').get(p.pid) as { c: number }).c, 0);
});
