/**
 * THE SIGN-OFF ON THE TESTER'S PAGE — "the sign off which can clear up the tester's screen of all
 * the previous questions and feedback as we go through them" (2026-12-21).
 *
 * SCOPE — 7 things, each checked on the page as a browser runs it:
 *   P1 a round that is not answered yet has no sign-off
 *   P2 an answered round offers it, and the click sends the round's delivery key
 *   P3 a round held by the tester's own open reports says how many, and cannot be signed off
 *   P4 signed-off rounds leave the list for one "Signed off (n)" line, after "You tested"
 *   P5 a signed-off round can be reopened: the click sends undo
 *   P6 everything signed off: the list says there is nothing left to test
 *   P7 settled reports fold into "Finished (n)"; open ones stay; all settled says so
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { testerPage } from '../src/lib/tester/page.ts';

const round = (goalId: string, feature: string, answered: boolean, signedOff = false, openItems = 0) => ({
  goalId, feature, version: 'v1', deliveryKey: `preview:p-${goalId}`, kind: 'preview', writing: false, link: 'https://app.example/', previewId: 'p-app', ownPreviewId: `p-${goalId}`,
  intro: '', steps: ['Open it'], questions: [{ id: 'q1', text: 'Did it work?', kind: 'yes_no' }], answered, answers: answered ? { q1: { value: 'yes', note: '' } } : {}, signedOff, openItems,
});
const item = (id: string, status: string, finished: boolean) => ({ id, title: `Report ${id}`, note: `Report ${id}`, status, statusWords: status, finished, createdAt: `2026-12-2${id}T10:00:00Z`, messages: [] });
const issue = (groupId: string, open: boolean) => ({ groupId, title: `Issue ${groupId}`, note: '', statusWords: open ? 'Open' : 'Closed', open, at: '2026-12-19T10:00:00Z', feature: '', testers: 1, mine: '' });

interface Call { method: string; path: string; body: Record<string, unknown> | null }
async function open(t: { after: (f: () => void) => void }, rounds: unknown[], items: unknown[] = [], issues: unknown[] = []) {
  const calls: Call[] = [];
  const data: Record<string, unknown> = { '/rounds': { rounds, earlier: [] }, '/previews': { previews: [] }, '/items': { items }, '/issues': { issues } };
  const dom = new JSDOM(testerPage({ projectName: 'Studio', testerName: 'Rae', appUrl: '', token: 'tok-1' }), {
    url: 'https://t.example/api/t/K/p/tok-1', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { fetch: unknown }).fetch = (url: string, init?: { method?: string; body?: string }) => {
        const p = String(url).replace('/api/t/K/p/tok-1', '');
        calls.push({ method: init?.method ?? 'GET', path: p, body: init?.body ? JSON.parse(init.body) : null });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init?.method === 'POST' ? { ok: true } : data[p] ?? {}) });
      };
    },
  });
  t.after(() => dom.window.close());
  await new Promise((r) => setTimeout(r, 30));
  const doc = dom.window.document;
  const seq = () => [...doc.querySelector('#rounds')!.children].map((c) => (c.matches('h3') ? `# ${c.textContent}` : c.matches('details') ? `> ${c.querySelector('summary')!.textContent}` : c.matches('p') ? `. ${c.textContent}` : c.querySelector('strong')!.textContent));
  const so = (g: string) => doc.querySelector(`[data-signoff="${g}"]`) as HTMLElement | null;
  return { doc, calls, seq, so, posts: () => calls.filter((c) => c.method === 'POST') };
}

test('P1 · a round that is not answered yet has no sign-off', async (t) => {
  const p = await open(t, [round('g1', 'Export', false)]);
  assert.deepEqual(p.seq(), ['# New for you', 'Export']);
  assert.equal(p.so('g1'), null);
});

test('P2 · an answered round offers it, and the click sends the round\'s delivery key', async (t) => {
  const p = await open(t, [round('g1', 'Export', true)]);
  const b = p.so('g1')!.querySelector('button')!;
  assert.equal(b.textContent, 'Sign off: it works for me');
  assert.equal(b.disabled, false);
  b.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(p.posts().map((c) => [c.path, c.body]), [['/rounds/g1/signoff', { deliveryKey: 'preview:p-g1' }]]);
  assert.ok(p.calls.filter((c) => c.path === '/rounds').length >= 2, 'the list is read again');
});

test('P3 · a round held by the tester\'s own open reports says how many, and cannot be signed off', async (t) => {
  const p = await open(t, [round('g1', 'Export', true, false, 2), round('g2', 'Albums', true, false, 1)]);
  assert.equal(p.so('g1')!.querySelector('button')!.disabled, true);
  assert.match(p.so('g1')!.textContent!, /2 reports of yours about this are still open/);
  assert.match(p.so('g2')!.textContent!, /1 report of yours about this is still open/);
  p.so('g1')!.querySelector('button')!.click();
  assert.deepEqual(p.posts(), []);
});

test('P4 · signed-off rounds leave the list for one "Signed off (n)" line, after "You tested"', async (t) => {
  const p = await open(t, [round('g1', 'Export', false), round('g2', 'Albums', true), round('g3', 'Login', true, true), round('g4', 'Search', true, true)]);
  assert.deepEqual(p.seq(), ['# New for you', 'Export', '# You tested', 'Albums', '> Signed off (2)']);
  const fold = p.doc.querySelector('[data-signed-off]') as HTMLDetailsElement;
  assert.equal(fold.open, false);
  assert.deepEqual([...fold.querySelectorAll('.card strong')].map((s) => s.textContent), ['Login', 'Search']);
  assert.deepEqual([...fold.querySelectorAll('.pill')].map((s) => s.textContent), ['Signed off', 'Signed off']);
});

test('P5 · a signed-off round can be reopened: the click sends undo', async (t) => {
  const p = await open(t, [round('g3', 'Login', true, true, 1)]);
  const b = p.so('g3')!.querySelector('button')!;
  assert.equal(b.textContent, 'Reopen');
  assert.equal(b.disabled, false, 'an open report never blocks reopening');
  b.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(p.posts().map((c) => [c.path, c.body]), [['/rounds/g3/signoff', { deliveryKey: 'preview:p-g3', undo: true }]]);
});

test('P6 · everything signed off: the list says there is nothing left to test', async (t) => {
  const p = await open(t, [round('g3', 'Login', true, true)]);
  assert.deepEqual(p.seq(), ['. Nothing left to test. You signed off everything you were given.', '> Signed off (1)']);
});

test('P7 · settled reports fold into "Finished (n)"; open ones stay; all settled says so', async (t) => {
  const p = await open(t, [], [item('1', 'fixed', true), item('2', 'with_team', false), item('3', 'answered', true)], [issue('i1', true), issue('i2', false)]);
  const feed = p.doc.querySelector('#feed')!;
  assert.deepEqual([...feed.children].map((c) => (c.matches('details') ? `> ${c.querySelector('summary')!.textContent}` : c.getAttribute('data-id'))), ['2', 'i1', '> Finished (3)']);
  assert.deepEqual([...feed.querySelectorAll('details .card')].map((c) => c.getAttribute('data-id')).sort(), ['1', '3', 'i2']);
  const q = await open(t, [], [item('1', 'fixed', true)]);
  assert.deepEqual([...q.doc.querySelector('#feed')!.children].map((c) => (c.matches('details') ? `> ${c.querySelector('summary')!.textContent}` : c.textContent)), ['Nothing is open. Everything reported so far is settled.', '> Finished (1)']);
});
