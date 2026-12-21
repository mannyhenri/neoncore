/**
 * A GOAL IS AGREED WITH THE RESEARCH IN THE ROOM.
 *
 * On 2026-12-21 a goal was committed at 22:17. Its competition report was filed at 22:25 and its
 * market report at 22:33: the market report said the target was "well beyond market leaders", and
 * nobody in the briefing had read it. The scouts were optional, sent by hand, and the interview
 * never waited for them; the captain was only ever shown one summary line of a report.
 *
 * REQUESTED: "shouldn't they be executed after the outcome is set? Therefore the rest of the
 * interview includes all the market/competitive data and could shape the answers suggested", and
 * "the final report that could be sent to executives should include both market and competitive
 * reports".
 *
 * LEVERS names every place that has to hold for that; each is walked by a test below, and the last
 * test fails when one is not.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import {
  createObjective, setObjectiveSender, startObjectiveBriefing, submitObjectiveBriefing, answerObjectiveBriefing,
  commitObjectiveBriefing, cancelObjectiveBriefing, continueObjectiveBriefing, getObjectiveBriefing, latestObjectiveBriefing,
  startScout, submitScout, failScout, cancelScout, getScout, scoutsOf, renderObjectiveBriefHtml, checkIn, SCOUT_KINDS, ObjectiveError,
} from '../src/lib/objectives.ts';
import objectivesRouter from '../src/routes/objectives.ts';

installStubIO();
const sent: { agentId: string; prompt: string }[] = [];
let refuse: RegExp | null = null;
setObjectiveSender((agentId, prompt) => {
  if (refuse?.test(prompt)) return { ok: false, error: 'the cartridge is offline', status: 409 };
  sent.push({ agentId, prompt });
  return { ok: true, queued: false };
});
const last = () => sent[sent.length - 1].prompt;
const briefingPrompts = (id: string) => sent.filter((s) => s.prompt.includes(`goal briefing request ${id}`));
const scoutPrompts = (from: number) => sent.slice(from).filter((s) => /scout report request/.test(s.prompt));

const LEVERS: Record<string, string> = {
  'round-1-outcome': 'the first round of a new goal sets the outcome: a sheet is refused, and so is a round with no outcome question',
  'scouts-after-outcome': 'answering it sends a scout for every kind not on file, to the briefing\'s cartridge, with the agreed answers',
  'interview-waits': 'the next round is not asked while a scout is out, and is asked the moment the last one is back',
  'findings-in-the-room': 'the next round carries every finding of both reports, and tells the captain to base his suggestions on them',
  'scout-lost': 'a scout that fails, goes silent or cannot be sent releases the wait, and the captain is told which report is missing',
  'scout-cancel': 'a scout that is out can be cancelled; the wait ends when the last one is',
  'continue-without': 'the room can go on without the research',
  'write-now': '"enough questions, write the sheet" does not wait for research',
  'no-duplicates': 'a kind already on file or already out is not sent again',
  'reopened-goal': 'a reopened goal reuses its reports, sends only what is missing, and may be rewritten at once',
  'abort': 'aborting the briefing, or starting another, ends the wait and recalls its scouts',
  'executive-page': 'one self-contained page: the sheet, the measure, the interview, and BOTH reports in full, or a line saying which is missing',
};
const walked = new Set<string>();
const covers = (...keys: (keyof typeof LEVERS)[]) => { for (const k of keys) walked.add(k as string); };

const MARKET = {
  message: 'Scan complete', summary: 'A growing sector with room at the small-team end.',
  sectorSize: { value: '$4.1B', text: 'Release tooling, worldwide, 2026', source: 'https://example.com/report', readOn: '2026-12-20' },
  growth: { value: '18% a year', text: 'Five-year forecast', source: '', readOn: '' },
  signals: [{ text: 'Teams under 20 people adopt weekly releases', source: 'https://example.com/survey', readOn: '2026-12-19' }],
  hazards: [{ text: 'The best platforms still fail one release in six' }],
  openLanes: [{ text: 'No one serves agencies', source: 'https://example.com/agencies', readOn: '2026-12-20' }],
  recommendation: 'Aim at agencies first.',
};
const COMPETITION = {
  message: 'Two contacts', summary: 'Two heavy cruisers and a scout.',
  contacts: [
    { name: 'ShipIt', class: 'direct', strongAt: 'Enterprise rollout', gap: 'Slow to set up', price: '$40 per seat', source: 'https://shipit.example.com/pricing', readOn: '2026-12-20' },
    { name: 'Deployly', class: 'adjacent', strongAt: 'Hosting', gap: 'No release calendar', price: 'unknown' },
  ],
  openLane: 'Small teams that want a calendar, not a platform.',
  recommendation: 'Lead with the calendar.',
};
const BODY = { market: MARKET, competition: COMPETITION } as const;
const SHEET = { name: 'Agencies ship weekly', why: 'Fixes take a month.', measure: 'Agencies shipping weekly', unit: 'agencies', startValue: 2, targetValue: 30, targetDate: '2027-06-30', owner: 'Manny', doc: '# Agencies ship weekly\n\n## Why now\n\nCustomers leave.\n\n## Risks\n\n- Bundling by platform vendors' };
const OUTCOME_Q = { id: 'o1', topic: 'outcome', text: 'Who is this for: agencies, or every small team?', why: 'It decides the market we read', suggested: 'Agencies of 5 to 20 people' };

/** A new briefing with its first round asked and waiting for the room. */
function opened(idea = 'We want agencies to ship fixes within a week, not a month') {
  const b = startObjectiveBriefing('captain-1', idea).briefing;
  submitObjectiveBriefing(b.id, { message: 'First, the outcome', questions: [OUTCOME_Q, { id: 'n1', topic: 'non-goals', text: 'Is hosting in or out?', why: 'Scope', suggested: 'Out' }] });
  return b;
}
const statusOf = (id: string) => getObjectiveBriefing(id)!.status;
const out = (briefingId: string) => scoutsOf({ briefingId }).filter((r) => r.status === 'researching');

test('round-1-outcome: the first round of a new goal sets the outcome and nothing else is accepted in its place', () => {
  covers('round-1-outcome');
  const b = startObjectiveBriefing('captain-1', 'We want agencies to ship fixes within a week, not a month').briefing;
  assert.match(last(), /ROUND 1 SETS THE OUTCOME/);
  assert.match(last(), /research/i, 'the captain is told research follows the outcome');
  // A sheet before anyone has read the market is what went wrong.
  assert.throws(() => submitObjectiveBriefing(b.id, { message: 's', sheet: SHEET }), (e: unknown) => e instanceof ObjectiveError && /outcome/i.test(e.message));
  assert.throws(() => submitObjectiveBriefing(b.id, { message: 'q', questions: [{ id: 'm1', topic: 'measure', text: 'Which number?', why: 'w', suggested: 's' }] }),
    (e: unknown) => e instanceof ObjectiveError && /outcome/i.test(e.message));
  assert.equal(statusOf(b.id), 'asking', 'a refusal leaves the request open for a corrected answer');
  submitObjectiveBriefing(b.id, { message: 'First, the outcome', questions: [OUTCOME_Q] });
  assert.equal(statusOf(b.id), 'answering');
});

test('scouts-after-outcome, interview-waits, findings-in-the-room: the research is sent, waited for, and read', () => {
  covers('scouts-after-outcome', 'interview-waits', 'findings-in-the-room');
  const b = opened();
  const before = sent.length;
  const asked = briefingPrompts(b.id).length;
  const res = answerObjectiveBriefing(b.id, { o1: { value: 'Agencies of 5 to 20 people, in Europe' }, n1: { delegated: true } });
  assert.equal(res.briefing.status, 'researching');
  const scouts = scoutPrompts(before);
  assert.equal(scouts.length, SCOUT_KINDS.length, 'one scout per kind');
  assert.deepEqual(scoutsOf({ briefingId: b.id }).map((r) => r.kind).sort(), [...SCOUT_KINDS].sort());
  for (const s of scouts) {
    assert.equal(s.agentId, 'captain-1', 'sent to the cartridge that runs the briefing');
    assert.match(s.prompt, /Agencies of 5 to 20 people, in Europe/, 'the scout researches the outcome the room agreed');
    assert.match(s.prompt, /Is hosting in or out\?/);
    assert.match(s.prompt, /Out/, 'a delegated answer stands as the suggestion');
  }
  assert.equal(briefingPrompts(b.id).length, asked, 'the next round is not asked while the scouts are out');

  const [first, second] = out(b.id);
  submitScout(first.id, BODY[first.kind]);
  assert.equal(statusOf(b.id), 'researching', 'one report back, one still out');
  assert.equal(briefingPrompts(b.id).length, asked);
  submitScout(second.id, BODY[second.kind]);
  assert.equal(statusOf(b.id), 'asking');
  assert.equal(briefingPrompts(b.id).length, asked + 1, 'asked the moment the last scout is back');

  const p = last();
  // Every finding of both reports, not a summary line.
  for (const text of ['$4.1B', '18% a year', 'Teams under 20 people adopt weekly releases', 'The best platforms still fail one release in six', 'No one serves agencies', 'Aim at agencies first.',
    'ShipIt', 'Enterprise rollout', 'Slow to set up', '$40 per seat', 'Deployly', 'Small teams that want a calendar, not a platform.', 'Lead with the calendar.']) {
    assert.ok(p.includes(text), `the round does not carry "${text}"`);
  }
  assert.match(p, /UNVERIFIED/, 'a finding with no source is still marked');
  assert.match(p, /suggested[^\n]*finding/i, 'suggested answers are to be based on the findings');
  assert.match(p, /What the research says/, 'and the sheet says what the research found');
  assert.ok(!/ROUND 1 SETS THE OUTCOME/.test(p));
  // With the research in, the sheet is accepted.
  submitObjectiveBriefing(b.id, { message: 'Sheet', sheet: SHEET });
  assert.equal(statusOf(b.id), 'sheet');
});

test('scout-lost: a scout that fails, goes silent or cannot be sent does not hold the room', () => {
  covers('scout-lost');
  // Fails after it was sent (the silence sweep calls failScout the same way).
  const b = opened();
  answerObjectiveBriefing(b.id, { o1: { value: 'Agencies' } });
  const [x, y] = out(b.id);
  failScout(x.id, 'the cartridge finished without answering');
  assert.equal(statusOf(b.id), 'researching');
  submitScout(y.id, BODY[y.kind]);
  assert.equal(statusOf(b.id), 'asking');
  assert.match(last(), new RegExp(`NO ${x.kind.toUpperCase()} REPORT`), 'the captain is told which report is missing');
  assert.ok(last().includes(BODY[y.kind].recommendation));

  // Cannot be sent at all: the briefing goes on at once, and says so.
  const c = opened('A second goal about agencies and their release calendar');
  refuse = /scout report request/;
  try { answerObjectiveBriefing(c.id, { o1: { value: 'Agencies' } }); } finally { refuse = null; }
  assert.equal(statusOf(c.id), 'asking');
  assert.deepEqual(scoutsOf({ briefingId: c.id }).map((r) => r.status), ['failed', 'failed']);
  for (const k of SCOUT_KINDS) assert.match(last(), new RegExp(`NO ${k.toUpperCase()} REPORT`));
});

test('scout-cancel, continue-without: the two ways out of the wait that are the room\'s to take', () => {
  covers('scout-cancel', 'continue-without');
  const b = opened('A third goal about agencies and weekly shipping');
  answerObjectiveBriefing(b.id, { o1: { value: 'Agencies' } });
  const [x, y] = out(b.id);
  cancelScout(x.id);
  assert.equal(getScout(x.id)!.status, 'failed');
  assert.match(getScout(x.id)!.error, /cancelled/i);
  assert.equal(statusOf(b.id), 'researching');
  cancelScout(y.id);
  assert.equal(statusOf(b.id), 'asking', 'the wait ends when the last scout is recalled');
  assert.throws(() => cancelScout(y.id), ObjectiveError, 'a scout that is not out cannot be cancelled');

  const c = opened('A fourth goal about agencies and weekly shipping');
  answerObjectiveBriefing(c.id, { o1: { value: 'Agencies' } });
  const n = briefingPrompts(c.id).length;
  assert.equal(continueObjectiveBriefing(c.id).briefing.status, 'asking');
  assert.equal(briefingPrompts(c.id).length, n + 1);
  assert.match(last(), /STILL OUT/, 'the captain knows the reports are not in');
  assert.throws(() => continueObjectiveBriefing(c.id), ObjectiveError, 'only a briefing that is waiting can be continued');
  // A report that lands later does not ask the round twice.
  for (const r of out(c.id)) submitScout(r.id, BODY[r.kind]);
  assert.equal(briefingPrompts(c.id).length, n + 1);
});

test('write-now, no-duplicates: nothing is sent that the room did not need', () => {
  covers('write-now', 'no-duplicates');
  const b = opened('A fifth goal about agencies and weekly shipping');
  const before = sent.length;
  assert.equal(answerObjectiveBriefing(b.id, { o1: { value: 'Agencies' } }, true).briefing.status, 'asking');
  assert.equal(scoutPrompts(before).length, 0, 'the room asked for the sheet now');
  assert.match(last(), /WRITE THE GOAL SHEET/);
  submitObjectiveBriefing(b.id, { message: 'Sheet', sheet: SHEET });
  assert.equal(statusOf(b.id), 'sheet', 'and the sheet is accepted without research when the room asked for it');

  // One report filed by hand and one sent by hand before the round was answered.
  const c = opened('A sixth goal about agencies and weekly shipping');
  submitScout(startScout({ briefingId: c.id }, 'market', 'scout-2').report.id, MARKET);
  const mine = startScout({ briefingId: c.id }, 'competition', 'scout-2').report;
  const from = sent.length;
  assert.equal(answerObjectiveBriefing(c.id, { o1: { value: 'Agencies' } }).briefing.status, 'researching', 'the one already out is waited for');
  assert.equal(scoutPrompts(from).length, 0, 'neither kind is sent again');
  submitScout(mine.id, COMPETITION);
  assert.equal(statusOf(c.id), 'asking');

  // Both on file before the round is answered: no wait at all.
  const d = opened('A seventh goal about agencies and weekly shipping');
  for (const k of SCOUT_KINDS) submitScout(startScout({ briefingId: d.id }, k, 'scout-2').report.id, BODY[k]);
  const at = sent.length;
  assert.equal(answerObjectiveBriefing(d.id, { o1: { value: 'Agencies' } }).briefing.status, 'asking');
  assert.equal(scoutPrompts(at).length, 0);
});

test('reopened-goal: the reports on file are reused and only the missing kind is sent', () => {
  covers('reopened-goal');
  const g = createObjective({ ...SHEET, name: 'Reopened goal' });
  submitScout(startScout({ objectiveId: g.id }, 'market', 'scout-2').report.id, MARKET);
  const b = startObjectiveBriefing('captain-1', 'The target is too low now', g.id).briefing;
  assert.ok(last().includes('$4.1B'), 'the report on file is in the first round already');
  assert.ok(!/ROUND 1 SETS THE OUTCOME/.test(last()), 'the outcome of an existing goal is already set');
  submitObjectiveBriefing(b.id, { message: 'One thing', questions: [{ id: 't1', topic: 'target', text: 'How high?', why: 'w', suggested: '40' }] });
  const from = sent.length;
  assert.equal(answerObjectiveBriefing(b.id, { t1: { value: '40' } }).briefing.status, 'researching');
  const scouts = scoutPrompts(from);
  assert.equal(scouts.length, 1);
  assert.match(scouts[0].prompt, /THE COMPETITION/);
  const sentScout = scoutsOf({ objectiveId: g.id }).find((r) => r.status === 'researching')!;
  assert.equal(sentScout.kind, 'competition');
  submitScout(sentScout.id, COMPETITION);
  assert.equal(statusOf(b.id), 'asking');
  assert.ok(last().includes('$4.1B') && last().includes('ShipIt'));

  // A small change to a goal that exists may be written straight away.
  const again = startObjectiveBriefing('captain-1', 'Change the owner to the board', g.id).briefing;
  submitObjectiveBriefing(again.id, { message: 'Done', sheet: { ...SHEET, name: 'Reopened goal', owner: 'The board' } });
  assert.equal(statusOf(again.id), 'sheet');
});

test('abort: aborting the briefing or starting another ends the wait and recalls its scouts', () => {
  covers('abort');
  const b = opened('An eighth goal about agencies and weekly shipping');
  answerObjectiveBriefing(b.id, { o1: { value: 'Agencies' } });
  assert.equal(latestObjectiveBriefing('')!.id, b.id, 'a briefing waiting on research is still the one in progress');
  cancelObjectiveBriefing(b.id);
  assert.equal(statusOf(b.id), 'cancelled');
  assert.deepEqual(scoutsOf({ briefingId: b.id }).map((r) => r.status), ['failed', 'failed']);

  const c = opened('A ninth goal about agencies and weekly shipping');
  answerObjectiveBriefing(c.id, { o1: { value: 'Agencies' } });
  const [late] = out(c.id);
  const d = startObjectiveBriefing('captain-1', 'A tenth goal about agencies and weekly shipping').briefing;
  assert.equal(statusOf(c.id), 'cancelled', 'a new briefing replaces the one that was waiting');
  const n = briefingPrompts(c.id).length;
  if (getScout(late.id)!.status === 'researching') submitScout(late.id, BODY[late.kind]);
  assert.equal(briefingPrompts(c.id).length, n, 'a report landing on a closed briefing asks nothing');
  assert.equal(statusOf(d.id), 'asking');
});

test('executive-page: one page with the sheet, the measure, the interview and both reports in full', () => {
  covers('executive-page');
  const b = opened('An eleventh goal about agencies and weekly shipping');
  answerObjectiveBriefing(b.id, { o1: { value: 'Agencies of 5 to 20 people' }, n1: { delegated: true } });
  for (const r of out(b.id)) submitScout(r.id, BODY[r.kind]);
  submitObjectiveBriefing(b.id, { message: 'Sheet', sheet: SHEET });
  const { objective } = commitObjectiveBriefing(b.id);
  checkIn(objective.id, { value: 12, note: 'After the March release', source: 'typed' });
  const html = renderObjectiveBriefHtml(objective.id)!;
  assert.match(html, /^<!doctype html>/);
  assert.ok(!/<script/i.test(html), 'no scripts');
  assert.ok(!/https?:\/\/[^"]*\.(css|js)/.test(html), 'no remote assets');
  for (const text of [
    'Agencies ship weekly', 'Fixes take a month.', 'Agencies shipping weekly', 'Manny', '2027-06-30', 'Bundling by platform vendors',   // the sheet
    'After the March release',                                                                                                         // where the number is
    'Who is this for: agencies, or every small team?', 'Agencies of 5 to 20 people', 'Is hosting in or out?',                          // the interview
    '$4.1B', '18% a year', 'The best platforms still fail one release in six', 'No one serves agencies', 'Aim at agencies first.', 'example.com/survey',   // market, in full
    'ShipIt', 'Slow to set up', '$40 per seat', 'Deployly', 'Small teams that want a calendar, not a platform.', 'Lead with the calendar.', // competition, in full
  ]) assert.ok(html.includes(text), `the page does not carry "${text}"`);
  assert.match(html, /UNVERIFIED/);
  assert.ok(html.indexOf('Market') < html.indexOf('ShipIt'), 'market first, then competition');
  assert.equal(renderObjectiveBriefHtml('nope'), null);

  // A goal with one report says which is missing; one with none says both. Nothing a cartridge wrote runs.
  const one = createObjective({ ...SHEET, name: 'One report <img src=x onerror=1>', doc: '<script>alert(1)</script>\n\n## Why\n\n[x](javascript:alert(1))' });
  submitScout(startScout({ objectiveId: one.id }, 'competition', 'scout-2').report.id, COMPETITION);
  const partial = renderObjectiveBriefHtml(one.id)!;
  assert.match(partial, /No market report/i);
  assert.ok(!/No competition report/i.test(partial));
  assert.ok(!partial.includes('<img') && !/<script/i.test(partial) && !/href="javascript/i.test(partial), 'what was typed is escaped');
  const none = renderObjectiveBriefHtml(createObjective({ ...SHEET, name: 'No reports' }).id)!;
  assert.match(none, /No market report/i);
  assert.match(none, /No competition report/i);
});

test('the routes: continue, cancel a scout, and the page with its headers', async () => {
  db.prepare(`INSERT OR IGNORE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES ('captain-1', 'Captain', 'Test.local', '/code/x', 'x', 'idle', ?, 's-1', 'claude')`).run(new Date().toISOString());
  const app = express();
  app.use(express.json());
  app.use('/api/objectives', objectivesRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/objectives`;
  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  try {
    const bid = (await call('POST', '/briefings', { agentId: 'captain-1', idea: 'A routed goal about agencies shipping weekly' })).json.briefing.id as string;
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 's', sheet: SHEET } })).status, 400);
    assert.equal((await call('POST', `/briefings/${bid}/continue`)).status, 409, 'nothing to continue yet');
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 'q', questions: [OUTCOME_Q] } })).json.status, 'answering');
    assert.equal((await call('POST', `/briefings/${bid}/answers`, { answers: { o1: { value: 'Agencies' } } })).json.briefing.status, 'researching');
    const got = await call('GET', `/briefings/${bid}`);
    assert.equal(got.json.briefing.status, 'researching');
    const [x, y] = got.json.reports as { id: string; status: string }[];
    assert.equal((await call('POST', `/reports/${x.id}/cancel`)).json.report.status, 'failed');
    assert.equal((await call('POST', `/reports/${x.id}/cancel`)).status, 409);
    assert.equal((await call('POST', '/reports/nope/cancel')).status, 404);
    assert.equal((await call('POST', `/briefings/${bid}/continue`)).json.briefing.status, 'asking');
    const stillOut = (await call('GET', `/reports/${y.id}`)).json.report as { kind: 'market' | 'competition' };
    assert.equal((await call('POST', `/reports/${y.id}/submit`, { result: BODY[stillOut.kind] })).status, 200);
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 's', sheet: SHEET } })).json.status, 'sheet');
    const id = (await call('POST', `/briefings/${bid}/commit`)).json.objective.id as string;

    const page = await call('GET', `/${id}/brief`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(page.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(page.headers.get('content-disposition'), null);
    assert.match(page.text, /Agencies ship weekly/);
    assert.match((await call('GET', `/${id}/brief?download=1`)).headers.get('content-disposition') ?? '', /attachment; filename="[^"]+\.html"/);
    assert.equal((await call('GET', '/nope/brief')).status, 404);
  } finally { server.close(); }
});

test('every lever was walked', () => {
  assert.deepEqual(Object.keys(LEVERS).filter((k) => !walked.has(k)), []);
  assert.equal(Object.keys(LEVERS).length, 12);
});
