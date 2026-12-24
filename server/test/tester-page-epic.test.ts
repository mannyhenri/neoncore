/**
 * A TESTER GETS A WHOLE EPIC: THE PAGE MUST STAY EASY (2.2.3).
 *
 * REQUESTED: "we won't be building the next version for testers … until an epic has been finished …
 * That also means that we need to organize the instructions and questions plus feedback better for
 * the tester as there will be many features to test."
 *
 * SCOPE — 10 things, each checked on the page as a browser runs it:
 *   E1  the features of an epic are ONE block: its name, what it is for, its features in the order given — above everything else
 *   E2  the block opens the version ONCE (one link for all its features); its rows do not repeat the link
 *   E3  the block says how far they are ("1 of 4 tested") and each row says which one it is ("2 of 4")
 *   E4  only the first feature still to test is open
 *   E5  sending answers moves the count on and offers "Next: <the next one still to test>"; the click closes this one and opens that one
 *   E6  after the last one there is no "Next": it says they are through
 *   E7  "Sign off the N I tested" signs every answered feature with none of their reports open — and only those
 *   E8  an epic they signed off completely folds into one line
 *   E9  features in no epic keep their groups, below; an epic still being built is named under "Coming next", with nothing to click
 *   E10 feedback is kept per feature: the form asks what it is about and sends that feature; their own reports name the
 *       feature; the list can be narrowed to one feature
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { testerPage } from '../src/lib/tester/page.ts';

const LINK = 'https://epic.example/?nc_key=K&nc_tester=tok-1';
const round = (goalId: string, feature: string, o: { answered?: boolean; signedOff?: boolean; openItems?: number; epic?: string } = {}) => ({
  goalId, feature, version: 'v1', deliveryKey: o.epic ? `preview:p-${o.epic}` : `preview:p-${goalId}`, kind: 'preview', writing: false, link: LINK, previewId: o.epic ? `p-${o.epic}` : `p-${goalId}`, ownPreviewId: o.epic ? `p-${o.epic}` : `p-${goalId}`,
  intro: `${feature} is new.`, steps: [`Open ${feature}`], questions: [{ id: 'q1', text: `Did ${feature} work?`, kind: 'yes_no' }],
  answered: !!o.answered, answers: o.answered ? { q1: { value: 'yes', note: '' } } : {}, signedOff: !!o.signedOff, openItems: o.openItems ?? 0,
  epicId: o.epic ?? '', epicName: o.epic ? `Epic ${o.epic}` : '', epicOutcome: o.epic ? `What ${o.epic} is for` : '',
});
const item = (id: string, feature: string) => ({ id, title: `Report ${id}`, note: `Report ${id}`, status: 'received', statusWords: 'Received', finished: false, createdAt: `2026-12-2${id}T10:00:00Z`, messages: [], feature });

interface Call { method: string; path: string; body: Record<string, unknown> | null }
async function open(t: { after: (f: () => void) => void }, rounds: unknown[], extra: { coming?: unknown[]; items?: unknown[]; issues?: unknown[] } = {}) {
  const calls: Call[] = [];
  const data: Record<string, unknown> = { '/rounds': { rounds, earlier: [], coming: extra.coming ?? [] }, '/previews': { previews: [] }, '/items': { items: extra.items ?? [] }, '/issues': { issues: extra.issues ?? [] } };
  const dom = new JSDOM(testerPage({ projectName: 'Studio', testerName: 'Rae', appUrl: '', token: 'tok-1' }), {
    url: 'https://t.example/api/t/K/p/tok-1', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { fetch: unknown }).fetch = (url: string, init?: { method?: string; body?: string }) => {
        const p = String(url).replace('/api/t/K/p/tok-1', '');
        calls.push({ method: init?.method ?? 'GET', path: p, body: init?.body ? JSON.parse(init.body) : null });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init?.method === 'POST' ? { ok: true } : data[p] ?? {}) });
      };
      (w as unknown as { Element: { prototype: { scrollIntoView: () => void } } }).Element.prototype.scrollIntoView = () => {};
    },
  });
  t.after(() => dom.window.close());
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await settle();
  const doc = dom.window.document;
  const $ = (s: string) => doc.querySelector(s) as HTMLElement | null;
  const row = (g: string) => doc.querySelector(`[data-row="g:${g}"]`) as HTMLElement;
  const isOpen = (g: string) => row(g).querySelector('button')!.getAttribute('aria-expanded') === 'true';
  const seq = () => [...$('#rounds')!.children].map((c) => (c.matches('section') ? `[${c.getAttribute('data-epic')}]` : c.matches('h3') ? `# ${c.textContent}` : c.matches('details') ? `> ${c.querySelector('summary')!.textContent}` : c.matches('p') ? `. ${c.textContent}` : c.querySelector('strong')!.textContent));
  const answer = async (g: string) => {
    (row(g).querySelector('input[value="yes"]') as HTMLInputElement).checked = true;
    [...row(g).querySelectorAll('button')].find((b) => /my answers/.test(b.textContent!))!.click();
    await settle();
  };
  return { doc, calls, $, row, isOpen, seq, answer, settle, posts: () => calls.filter((c) => c.method === 'POST') };
}
const FOUR = () => [round('a', 'Cart', { epic: 'E', answered: true }), round('b', 'Pay', { epic: 'E' }), round('c', 'Receipt', { epic: 'E' }), round('d', 'Refund', { epic: 'E' })];

test('E1 E2 E3 E4 E9 · an epic is one block above the rest: one link, a count, numbered rows, the first open one open', async (t) => {
  const p = await open(t, [round('x', 'Loose', {}), ...FOUR()], { coming: [{ name: 'Search', ready: 2, total: 5 }] });
  assert.deepEqual(p.seq(), ['[E]', '# New for you', 'Loose', '# Coming next', 'Search']);                            // E1, E9
  const block = p.$('[data-epic="E"]')!;
  const head = block.querySelector('.epichead')!;
  assert.match(head.textContent!, /Epic E/); assert.match(head.textContent!, /What E is for/);
  assert.deepEqual([...block.querySelectorAll('[data-row]')].map((r) => r.querySelector('strong')!.textContent), ['Cart', 'Pay', 'Receipt', 'Refund']);
  assert.deepEqual([...block.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), head.contains(a)]), [['Open it to test', LINK, true]]); // E2
  assert.equal(head.querySelector('[data-progress]')!.textContent, '1 of 4 tested');                                 // E3
  assert.deepEqual([...block.querySelectorAll('[data-row] [data-nth]')].map((x) => x.textContent), ['1 of 4', '2 of 4', '3 of 4', '4 of 4']);
  assert.deepEqual(['a', 'b', 'c', 'd', 'x'].map(p.isOpen), [false, true, false, false, false]);                     // E4
  // E9 — coming: named, how far, nothing to click.
  const coming = [...p.$('#rounds')!.children].at(-1)!;
  assert.match(coming.textContent!, /2 of 5/);
  assert.equal(coming.querySelectorAll('a, button, textarea').length, 0);
  assert.match(p.row('x').textContent!, /Open it to test/, 'a feature in no epic keeps its own link');
});

test('E5 E6 · sending answers moves on: the count, then "Next", until they are through', async (t) => {
  const p = await open(t, FOUR());
  const progress = () => p.$('[data-progress]')!.textContent;
  const next = (g: string) => p.row(g).querySelector('[data-next]') as HTMLElement | null;
  assert.equal(next('b'), null);
  await p.answer('b');
  assert.equal(p.posts().at(-1)!.path, '/rounds/b/answers');
  assert.equal(progress(), '2 of 4 tested');
  assert.match(p.row('b').querySelector('.pill')!.textContent!, /You answered this/);
  assert.equal(next('b')!.textContent, 'Next: Receipt');
  next('b')!.click();
  assert.deepEqual(['b', 'c', 'd'].map(p.isOpen), [false, true, false]);
  // Out of order: the next one is the next still to test, wrapping round.
  p.row('d').querySelector('button')!.click();
  await p.answer('d');
  assert.equal(progress(), '3 of 4 tested');
  assert.equal(next('d')!.textContent, 'Next: Receipt');
  await p.answer('c');
  assert.equal(progress(), '4 of 4 tested');
  assert.equal(p.row('c').querySelector('button[data-next]'), null, 'nothing is next');
  assert.match(p.row('c').textContent!, /That was the last one/);
});

test('E7 · "Sign off the N I tested": every answered feature with no report of theirs open, and only those', async (t) => {
  const p = await open(t, [round('a', 'Cart', { epic: 'E', answered: true }), round('b', 'Pay', { epic: 'E', answered: true, openItems: 1 }), round('c', 'Receipt', { epic: 'E' }),
    round('d', 'Refund', { epic: 'E', answered: true }), round('s', 'Login', { epic: 'E', answered: true, signedOff: true })]);
  const all = p.$('[data-signall]') as HTMLButtonElement;
  assert.equal(all.textContent, 'Sign off the 2 I tested');
  assert.match(p.$('.epichead')!.textContent!, /1 signed off/);
  all.click();
  await p.settle();
  assert.deepEqual(p.posts().filter((c) => /signoff$/.test(c.path)).map((c) => [c.path, c.body!.deliveryKey]), [['/rounds/a/signoff', 'preview:p-E'], ['/rounds/d/signoff', 'preview:p-E']]);
  // Nothing to sign: no button.
  const q = await open(t, [round('a', 'Cart', { epic: 'E' }), round('b', 'Pay', { epic: 'E', answered: true, openItems: 2 })]);
  assert.equal((q.$('[data-signall]') as HTMLElement).hidden, true);
});

test('E8 · an epic signed off completely folds into one line', async (t) => {
  const p = await open(t, [round('a', 'Cart', { epic: 'E', answered: true, signedOff: true }), round('b', 'Pay', { epic: 'E', answered: true, signedOff: true }), round('c', 'Search', { epic: 'F' })]);
  assert.deepEqual(p.seq(), ['[F]', '> Epic E: signed off (2)']);
  const fold = p.$('details[data-epic-done="E"]') as HTMLDetailsElement;
  assert.equal(fold.open, false);
  assert.deepEqual([...fold.querySelectorAll('[data-row] strong')].map((s) => s.textContent), ['Cart', 'Pay']);
  assert.ok(fold.querySelector('[data-signoff="a"] button'), 'each can still be reopened');
});

test('E10 · feedback per feature: the form asks what it is about, reports name their feature, the list narrows to one', async (t) => {
  const p = await open(t, [...FOUR(), round('x', 'Loose', {})], { items: [item('1', 'Pay'), item('2', 'Pay'), item('3', 'Cart'), item('4', '')] });
  const about = p.$('#about') as unknown as HTMLSelectElement;
  assert.equal(about.hidden, false);
  assert.deepEqual([...about.options].map((o) => [o.value, o.textContent]), [['', 'The whole app'], ['a', 'Cart'], ['b', 'Pay'], ['c', 'Receipt'], ['d', 'Refund'], ['x', 'Loose']]);
  assert.deepEqual([...about.querySelectorAll('optgroup')].map((g) => [g.label, g.children.length]), [['Epic E', 4]]);
  (p.$('#note') as unknown as HTMLTextAreaElement).value = 'The total is wrong';
  about.value = 'b';
  p.$('#send')!.click();
  await p.settle();
  const sent = p.posts().find((c) => c.path === '/feedback')!;
  assert.deepEqual([sent.body!.note, sent.body!.feature], ['The total is wrong', 'b']);
  // Their own reports name the feature.
  const card = (id: string) => p.doc.querySelector(`#feed [data-id="${id}"]`) as HTMLElement;
  assert.match(card('1').textContent!, /Yours · .* · Pay/);
  // The list narrows to one feature — and back.
  const chips = () => [...p.doc.querySelectorAll('#feedfilter button')] as HTMLButtonElement[];
  assert.deepEqual(chips().map((b) => b.textContent), ['All (4)', 'Cart (1)', 'Pay (2)', 'General (1)']);
  const ids = () => [...p.doc.querySelectorAll('#feed [data-id]')].filter((c) => !c.closest('[hidden]')).map((c) => c.getAttribute('data-id')).sort();
  chips()[2].click();
  assert.deepEqual(ids(), ['1', '2']);
  assert.equal(chips()[2].getAttribute('aria-pressed'), 'true');
  chips()[3].click();
  assert.deepEqual(ids(), ['4']);
  chips()[0].click();
  assert.deepEqual(ids(), ['1', '2', '3', '4']);
  // One feature only: no filter to show.
  const q = await open(t, FOUR(), { items: [item('1', 'Pay')] });
  assert.equal(q.$('#feedfilter')!.hidden, true);
});
