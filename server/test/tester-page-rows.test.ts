/**
 * THE TESTER'S PAGE STAYS EASY TO BROWSE (2026-12-19).
 *
 * REQUESTED: "would it be possible to have a permanent link for each tester, and they can jump at
 * any point and have a list of features they can test or simply play with the app at the stage it
 * is. Also the organization of test … on the tester screen gets quickly too busy, we need to
 * organize this better so it's easier to browse through."
 *
 * SCOPE — 7 things, each checked on the page as a browser runs it:
 *   R1 "Use the app": the standing app is one card above the list, with its link — and is not a row in the list
 *   R2 no standing app: that card is not shown
 *   R3 the list is grouped, in this order: New for you · You tested · Earlier · Also running
 *   R4 one short row per feature: only the first "New for you" row is open; a click opens and closes a row
 *   R5 a row opens to its steps, its questions and its own feedback box
 *   R6 the box under a feature sends the feature, and no build (the server works that out)
 *   R7 "Earlier" rows have nothing to open or click
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { testerPage } from '../src/lib/tester/page.ts';

const L = (h: string) => `https://${h}.example/?nc_key=K&nc_tester=tok-1`;
const round = (goalId: string, feature: string, answered: boolean) => ({
  goalId, feature, version: 'ccc3333', deliveryKey: `preview:p-${goalId}`, kind: 'preview', writing: false, link: L('app'), previewId: 'p-app', ownPreviewId: `p-${goalId}`,
  intro: `${feature} is new.`, steps: [`Open ${feature}`], questions: [{ id: 'q1', text: `Did ${feature} work?`, kind: 'yes_no' }], answered, answers: answered ? { q1: { value: 'yes', note: '' } } : {},
});
const STANDING = { id: 'p-app', feature: 'The app today', changes: '', builtAt: '2026-12-19T12:00:00Z', link: L('app'), phones: ['ios'], standing: true };
const HAND = { id: 'p-hand', feature: 'A branch by hand', changes: 'Try the new menu', builtAt: '2026-12-19T10:00:00Z', link: L('hand'), phones: [], standing: false };
const ROUNDS = { rounds: [round('g4', 'Export', false), round('g3', 'Sharing', false), round('g2', 'Albums', true)], earlier: [{ goalId: 'g1', feature: 'Login', answered: true }, { goalId: 'g0', feature: 'Signup', answered: false }] };

interface Call { method: string; path: string; body: Record<string, unknown> | null }
async function open(previews: unknown[]) {
  const calls: Call[] = [];
  const data: Record<string, unknown> = { '/rounds': ROUNDS, '/previews': { previews } };
  const dom = new JSDOM(testerPage({ projectName: 'Studio', testerName: 'Rae', appUrl: '', token: 'tok-1' }), {
    url: 'https://t.example/api/t/K/p/tok-1', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { fetch: unknown }).fetch = (url: string, init?: { method?: string; body?: string }) => {
        const p = String(url).replace('/api/t/K/p/tok-1', '');
        calls.push({ method: init?.method ?? 'GET', path: p, body: init?.body ? JSON.parse(init.body) : null });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init?.method === 'POST' ? { id: 'new' } : data[p] ?? {}) });
      };
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  const doc = dom.window.document;
  return { dom, doc, calls, $: (s: string) => doc.querySelector(s) as HTMLElement | null };
}
const shown = (e: Element | null) => !!e && !e.closest('[hidden]');
const title = (c: Element) => c.querySelector('strong')!.textContent;

test('the tester page, organised: the 7 things', async (t) => {
  const { dom, doc, calls, $ } = await open([STANDING, HAND]);
  t.after(() => dom.window.close()); // the page refreshes its list on a timer; left open, the test file never ends
  const rows = () => [...doc.querySelectorAll('#rounds > .card')] as HTMLElement[];
  const row = (name: string) => rows().find((c) => title(c) === name)!;

  await t.test('R1 · "Use the app": one card above the list, with its link; not a row in the list', () => {
    const app = $('#app')!;
    assert.ok(shown(app));
    assert.match(app.textContent!, /Use the app/);
    assert.deepEqual([...app.querySelectorAll('a')].map((a) => a.getAttribute('href')), [L('app')]);
    assert.ok([...app.querySelectorAll('button')].some((b) => b.textContent === 'Try on an iPhone'));
    assert.ok(app.compareDocumentPosition($('#rounds')!) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, 'above the list');
    assert.ok(!$('#rounds')!.contains(app));
    assert.ok(!rows().some((c) => title(c) === 'The app today'), 'not listed again as something to test');
  });

  await t.test('R3 · grouped: New for you · You tested · Earlier · Also running', () => {
    const seq = [...$('#rounds')!.children].map((c) => (c.matches('h3') ? `# ${c.textContent}` : title(c)));
    assert.deepEqual(seq, ['# New for you', 'Export', 'Sharing', '# You tested', 'Albums', '# Earlier', 'Login', 'Signup', '# Also running', 'A branch by hand']);
  });

  await t.test('R4 · one short row per feature: only the first new one is open; a click opens and closes', () => {
    const body = (c: HTMLElement) => c.querySelector('ol.steps, a');
    assert.deepEqual(['Export', 'Sharing', 'Albums', 'A branch by hand'].map((n) => shown(body(row(n)))), [true, false, false, false]);
    const head = row('Sharing').querySelector('button')!;
    assert.equal(head.getAttribute('aria-expanded'), 'false');
    assert.ok(head.contains(row('Sharing').querySelector('strong')), 'the name is what you click');
    head.click();
    assert.equal(head.getAttribute('aria-expanded'), 'true');
    assert.equal(shown(body(row('Sharing'))), true);
    assert.equal(shown(body(row('Export'))), true, 'opening one does not close another');
    head.click();
    assert.equal(shown(body(row('Sharing'))), false);
    assert.match(row('Albums').textContent!, /You answered this/);
  });

  await t.test('R5 · a row opens to its steps, its questions and its own feedback box', () => {
    for (const [name, g] of [['Export', 'g4'], ['Sharing', 'g3'], ['Albums', 'g2']]) {
      const c = row(name);
      assert.match(c.textContent!, new RegExp(`Open ${name}`));
      assert.match(c.textContent!, new RegExp(`Did ${name} work\\?`));
      assert.equal(c.querySelectorAll(`[data-feedback="${g}"] textarea`).length, 1, `${name}: its own feedback box`);
      assert.deepEqual([...c.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]), [['Open it to test', L('app')]]);
    }
  });

  await t.test('R6 · the box under a feature sends the feature, and no build', async () => {
    const box = row('Export').querySelector('[data-feedback="g4"]')!;
    const send = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Send feedback')!;
    send.click();
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'nothing is sent empty');
    (box.querySelector('textarea') as unknown as HTMLTextAreaElement).value = 'The export has no title';
    send.click();
    await new Promise((r) => setTimeout(r, 30));
    const sent = calls.filter((c) => c.method === 'POST' && c.path === '/feedback');
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].body!.note, sent[0].body!.feature, 'build' in sent[0].body!], ['The export has no title', 'g4', false]);
    assert.equal((box.querySelector('textarea') as unknown as HTMLTextAreaElement).value, '');
    assert.match(box.textContent!, /sent/i);
    assert.equal($('#form')!.hidden, false, 'the general form is left alone');
  });

  await t.test('R7 · "Earlier" rows have nothing to open or click', () => {
    for (const n of ['Login', 'Signup']) assert.equal(row(n).querySelectorAll('a, button, textarea').length, 0, n);
    assert.match(row('Login').textContent!, /You answered this/);
    assert.match(row('Signup').textContent!, /not running any more/i);
  });

  await t.test('R2 · no standing app: no "Use the app" card', async () => {
    const p = await open([HAND]);
    assert.equal(shown(p.$('#app')), false);
    assert.equal(p.$('#app')!.textContent, '', 'and nothing in it');
    assert.equal(p.doc.querySelectorAll('#rounds > .card').length, 6, 'the list itself is unchanged');
    p.dom.window.close();
  });
});
