/**
 * THE TESTER'S PAGE, AS THE OWNER ASKED FOR IT (2026-12-16).
 *
 * REQUESTED: "can we make it look more like neoncore designs? … what is the ready to try section?
 * The build selection shouldn't be there users have no idea what builds they're on … When we send
 * the form it should close the form and thank the user. The feedback form should be renamed
 * "Feedback/Bug Form" … instructions and questionnaire on the left, Feedback/bug form on the right.
 * And we should see all feedback/bugs below from all testers so they have the ability to click me
 * too or didn't experience this".
 *
 * SCOPE — 7 things, each checked on the page as a browser runs it:
 *   1 the look        Night Glass: its page, panel, accent colours and its type; no light theme
 *   2 "Ready to try"  gone — a live preview is a card under "What to test", once
 *   3 the build       no "Which build?" — the page sends none (the server works it out)
 *   4 the name        "Feedback/Bug Form"
 *   5 the layout      two columns: what to test + questions left; the form right, and the list below
 *                     the form in that same column (2026-12-17: "please put all the feedback and bugs
 *                     below the right form. And make the component larger to 80-90% of the screen
 *                     space") — the page takes 88% of a desktop screen, all of a phone's
 *   6 after Send      the form closes and thanks them; "Send another" brings it back, empty
 *   7 everyone's      one list of all feedback: theirs, and the others' with "Me too" and
 *                     "Didn't experience this" — one click each
 *
 * 2026-12-19 ("the tester screen gets quickly too busy"): what is under "What to test" became one
 * row per feature, in groups, each with a feedback box of its own (test/tester-page-rows.test.ts).
 * All 7 still hold as written; 3 is about THE FORM — it still names no build and no feature.
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { testerPage } from '../src/lib/tester/page.ts';

const HTML = testerPage({ projectName: 'Gridlight Work', testerName: 'Rae', appUrl: '', token: 'tok-1' });
const L1 = 'https://one.example/?nc_key=K&nc_tester=tok-1';
const L2 = 'https://two.example/?nc_key=K&nc_tester=tok-1';
const DATA: Record<string, unknown> = {
  '/rounds': { rounds: [{ goalId: 'g1', feature: 'Skill instructions', version: 'abc1234', deliveryKey: 'preview:p1', kind: 'preview', writing: false, link: L1, previewId: 'p1', ownPreviewId: 'p1', intro: 'Skills now reach the agent.', steps: ['Open Skills', 'Add one'], questions: [{ id: 'q1', text: 'Did the skill show up?', kind: 'yes_no' }], answered: false, answers: {} }] },
  '/previews': { previews: [{ id: 'p1', feature: 'Skill instructions', changes: '', builtAt: '2026-12-16T10:00:00Z', link: L1, phones: [] }, { id: 'p2', feature: 'A branch by hand', changes: 'Try the new menu', builtAt: '2026-12-16T11:00:00Z', link: L2, phones: [] }] },
  '/installs': { installs: [], phones: [], builds: [{ version: '2.1.4', feature: 'Skill instructions', featureId: 'g1', platforms: ['Mac'] }] },
  '/items': { items: [{ id: 'f-mine', title: 'My own note', note: 'My own note', url: '', createdAt: '2026-12-16T12:00:00Z', status: 'received', statusWords: 'Received', ownerNote: '', tryIt: '', checkVersion: '', messages: [] }] },
  '/issues': { issues: [
    { groupId: 'grp-1', title: 'Skills: the list is empty', note: 'I added a skill and the list stayed empty', feature: 'Skill instructions', testers: 2, statusWords: 'Received', mine: '', at: '2026-12-16T13:00:00Z', open: true },
    { groupId: 'f:fb-2', title: 'The save button is hard to find', note: 'The save button is hard to find', feature: '', testers: 1, statusWords: 'Received', mine: '', at: '2026-12-16T11:30:00Z', open: true },
    { groupId: 'grp-3', title: 'Old crash', note: 'It crashed on open', feature: '', testers: 1, statusWords: 'Fixed', mine: '', at: '2026-12-15T09:00:00Z', open: false },
  ] },
};

interface Call { method: string; path: string; body: Record<string, unknown> | null }
async function open() {
  const calls: Call[] = [];
  const dom = new JSDOM(HTML, {
    url: 'https://t.example/api/t/K/p/tok-1', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { fetch: unknown }).fetch = (url: string, init?: { method?: string; body?: string }) => {
        const p = String(url).replace('/api/t/K/p/tok-1', '');
        calls.push({ method: init?.method ?? 'GET', path: p, body: init?.body ? JSON.parse(init.body) : null });
        const json = init?.method === 'POST' ? { id: 'new', testers: 3, worksFor: 0 } : DATA[p] ?? {};
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(json) });
      };
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  const doc = dom.window.document;
  const $ = (sel: string) => doc.querySelector(sel) as HTMLElement | null;
  const button = (within: Element, words: string) => [...within.querySelectorAll('button')].find((b) => b.textContent === words) as HTMLButtonElement | undefined;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { dom, doc, $, calls, button, settle };
}

test('tester page: the 7 things asked for', async (t) => {
  const { dom, doc, $, calls, button, settle } = await open();
  const text = () => doc.body.textContent ?? '';

  await t.test('1 · Night Glass: its colours and type, and no light theme', () => {
    for (const token of ['#04060C', 'rgba(14,20,36,.62)', 'rgba(120,150,255,.14)', '#050913', '#E8EEFF', '#5AAEFF', '#FF8A3D', '#4ADE80', 'Space Grotesk', 'Inter']) assert.ok(HTML.includes(token), token);
    for (const old of ['#f7f7f5', 'prefers-color-scheme']) assert.ok(!HTML.includes(old), old);
  });

  await t.test('2 · no "Ready to try": a preview is a card under "What to test", once', () => {
    assert.doesNotMatch(text(), /Ready to try/);
    const links = [...$('#rounds')!.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
    assert.deepEqual(links, [['Open it to test', L1], ['Open it to test', L2]]);
    assert.match($('#rounds')!.textContent!, /A branch by hand/);
  });

  await t.test('3 · no build selection', () => {
    assert.doesNotMatch(text(), /Which build/);
    // 2.2.3: the one select there is asks which FEATURE the feedback is about — never which build.
    assert.equal(doc.querySelectorAll('select:not(#about)').length, 0);
    assert.doesNotMatch($('#about')!.textContent!, /build|version/i);
  });

  await t.test('4 · it is called "Feedback/Bug Form"', () => {
    assert.ok([...doc.querySelectorAll('h2')].some((h) => h.textContent === 'Feedback/Bug Form'));
    assert.doesNotMatch(text(), /Send feedback here/);
  });

  await t.test('5 · two columns — what to test left; the form right, with the list below it — on 80–90% of a desktop screen', () => {
    const cols = $('.cols')!;
    assert.equal(cols.children.length, 2);
    const [left, right] = [...cols.children];
    assert.ok(left.contains($('#rounds')), 'left: what to test and its questions');
    assert.match(left.textContent!, /Did the skill show up\?/);
    // THE RIGHT COLUMN, top to bottom: the form (and the thanks that replaces it), then all feedback and bugs.
    // Set-based: every part of the page that is a form or a list of feedback must be in it, in this order.
    const FOLLOWING = dom.window.Node.DOCUMENT_POSITION_FOLLOWING;
    const order = ['#form', '#thanks', '#feed'];
    for (const sel of order) assert.ok(right.contains($(sel)), `right column holds ${sel}`);
    for (let i = 1; i < order.length; i++) assert.ok($(order[i - 1])!.compareDocumentPosition($(order[i])!) & FOLLOWING, `${order[i]} comes after ${order[i - 1]}`);
    const heads = [...right.querySelectorAll('h2')].map((h) => h.textContent);
    assert.deepEqual(heads, ['Feedback/Bug Form', 'All feedback and bugs'], 'the right column: the form, then the list');
    assert.deepEqual([...doc.querySelectorAll('h2')].filter((h) => h.textContent === 'All feedback and bugs').length, 1, 'one list, not two');
    assert.ok(!left.contains($('#feed')), 'the list is not under what to test');
    assert.equal(doc.querySelectorAll('main > .cols ~ *').length, 0, 'nothing is left below the two columns');
    assert.equal(right.querySelectorAll('#feed .card').length, 4, 'every item of feedback is drawn in the right column');

    // THE WIDTH. Every rule that sizes the page's one container (main), and the columns in it.
    const css = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>'));
    const mainRules = [...css.matchAll(/(?:^|[}{\n])\s*main\{([^}]*)\}/g)].map((m) => m[1]);
    assert.ok(mainRules.length >= 1, 'main is sized');
    for (const r of mainRules) assert.doesNotMatch(r, /max-width:\s*\d+px/, 'no fixed cap that leaves a desktop screen ~60% used');
    const vw = mainRules.map((r) => /width:[^;]*?(\d+)vw/.exec(r)).find(Boolean);
    assert.ok(vw, 'the container is sized from the screen width');
    assert.ok(Number(vw![1]) >= 80 && Number(vw![1]) <= 90, `80–90% of the screen, got ${vw![1]}vw`);
    assert.match(mainRules.join(';'), /width:min\(100%,/, 'never wider than a phone screen: full width, the 16px gutter is the padding');
    assert.match(mainRules.join(';'), /padding:\d+px 16px/, 'the usual gutter');
    assert.doesNotMatch(css, /position:sticky/, 'a column that holds the whole list scrolls with the page');
    assert.match(css, /grid-template-columns/);
    assert.match(css, /@media \(max-width:\s*\d+px\)\{\.cols\{grid-template-columns:minmax\(0,1fr\)\}/, 'one column on a phone');
    assert.match(css, /\.col,\.stack\{[^}]*min-width:0/, 'columns can shrink: no sideways scroll');
  });

  await t.test('6 · Send closes the form and thanks them; "Send another" brings it back', async () => {
    assert.equal($('#thanks')!.hidden, true);
    ($('#note') as unknown as HTMLTextAreaElement).value = 'The menu flickers';
    $('#send')!.click();
    await settle();
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/feedback')!;
    assert.equal(sent.body!.note, 'The menu flickers');
    assert.ok(!('build' in sent.body!) && !('feature' in sent.body!), 'the page names no build — the server does');
    assert.equal($('#form')!.hidden, true, 'the form closed');
    assert.equal($('#thanks')!.hidden, false);
    assert.match($('#thanks')!.textContent!, /Thank you, Rae/);
    button($('#thanks')!, 'Send another')!.click();
    assert.equal($('#form')!.hidden, false);
    assert.equal($('#thanks')!.hidden, true);
    assert.equal(($('#note') as unknown as HTMLTextAreaElement).value, '');
  });

  await t.test('7 · everyone\'s feedback in one list, newest first; "Me too" and "Didn\'t experience this" on the others\'', async () => {
    assert.doesNotMatch(text(), /Issues other testers found|Your items/);
    // The settled one ('grp-3', fixed) is folded under "Finished (1)", after the open ones.
    const cards = [...$('#feed')!.querySelectorAll('.card')] as HTMLElement[];
    assert.deepEqual(cards.map((c) => c.getAttribute('data-id')), ['grp-1', 'f-mine', 'f:fb-2', 'grp-3']);
    assert.equal($('#feed')!.querySelector('[data-finished="1"] .card')!.getAttribute('data-id'), 'grp-3');
    assert.match(cards[0].textContent!, /I added a skill and the list stayed empty/, 'what the other tester wrote');
    assert.match(cards[0].textContent!, /2 testers/);
    assert.match(cards[1].textContent!, /Yours/);
    assert.equal(cards[1].querySelectorAll('button').length, 0, 'nothing to click on their own');
    assert.equal(cards[3].querySelectorAll('button').length, 0, 'nothing to click on a closed one');
    for (const c of [cards[0], cards[2]]) assert.deepEqual([...c.querySelectorAll('button')].map((b) => b.textContent), ['Me too', 'Didn\'t experience this']);

    button(cards[0], 'Me too')!.click();
    await settle();
    button($('#feed')!.querySelector('[data-id="f:fb-2"]')!, 'Didn\'t experience this')!.click();
    await settle();
    const posts = calls.filter((c) => c.method === 'POST' && c.path.startsWith('/issues/')).map((c) => [c.path, c.body!.verdict]);
    assert.deepEqual(posts, [['/issues/grp-1/confirm', 'same'], ['/issues/f%3Afb-2/confirm', 'works']]);
  });

  dom.window.close(); // the page refreshes its list on a timer; left open, the test file never ends
});
