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
 * 2.2.1 got the order wrong: it asked a whole round of questions (five of them, on 2026-12-21) to
 * "set the outcome" and only then sent the scouts. REQUESTED AGAIN: "all the questions from the
 * outcome one liner should come after the research so we have a strong basis to fill these
 * answers". The outcome IS the one line the room types. Nothing is asked before the research.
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
  'research-first': 'starting a new goal sends a scout for every kind on the room\'s one line, to the briefing\'s cartridge, and asks nothing',
  'no-question-before-research': 'no round can be asked, by NeonCore or by the cartridge, while a scout is out; every way the wait ends asks exactly one',
  'findings-in-the-room': 'the first round carries every finding of both reports, and tells the captain to base his suggestions on them',
  'first-round-asks': 'the first round of a new goal is an interview: a sheet is refused until the room has answered',
  'scout-lost': 'a scout that fails, goes silent or cannot be sent releases the wait, and the captain is told which report is missing',
  'scout-cancel': 'a scout that is out can be cancelled; the wait ends when the last one is',
  'continue-without': 'the room can go on without the research',
  'write-now': '"enough questions, write the sheet" is taken at once',
  'no-duplicates': 'a kind already on file or already out is not sent again, and answering a round never sends the scouts of a new goal twice',
  'reopened-goal': 'a reopened goal reuses its reports, sends only what is missing, and may be rewritten at once',
  'in-flight': 'a briefing whose first round was asked before this rule still gets its research when that round is answered',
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
const SHEET = { name: 'Agencies ship weekly', why: 'Fixes take a month.', promise: 'A customer gets the fix the week they ask for it',  measure: 'Agencies shipping weekly', unit: 'agencies', startValue: 2, targetValue: 30, targetDate: '2027-06-30', owner: 'Manny', doc: '# Agencies ship weekly\n\n## Why now\n\nCustomers leave.\n\n## Risks\n\n- Bundling by platform vendors' };
const OUTCOME_Q = { id: 'o1', topic: 'outcome', text: 'Who is this for: agencies, or every small team?', why: 'It decides the market we read', suggested: 'Agencies of 5 to 20 people' };

const N1 = { id: 'n1', topic: 'non-goals', text: 'Is hosting in or out?', why: 'Scope', suggested: 'Out' };
const statusOf = (id: string) => getObjectiveBriefing(id)!.status;
const out = (briefingId: string) => scoutsOf({ briefingId }).filter((r) => r.status === 'researching');
let n = 0;
/** A new briefing: the scouts are out on the one line and nothing has been asked. */
const started = (idea = `Goal ${++n}: we want agencies to ship fixes within a week, not a month`) => startObjectiveBriefing('captain-1', idea).briefing;
/** A new briefing with both reports in and its first round asked, waiting for the room. */
function opened(idea?: string) {
  const b = started(idea);
  for (const r of out(b.id)) submitScout(r.id, BODY[r.kind]);
  submitObjectiveBriefing(b.id, { message: 'With the research in', questions: [OUTCOME_Q, N1] });
  return b;
}

test('research-first, findings-in-the-room, first-round-asks: the one line is researched, then the interview starts on the findings', () => {
  covers('research-first', 'findings-in-the-room', 'first-round-asks');
  const before = sent.length;
  const b = startObjectiveBriefing('captain-1', 'We want agencies to ship fixes within a week, not a month').briefing;
  assert.equal(b.status, 'researching');
  assert.equal(b.rounds.length, 0);
  const scouts = scoutPrompts(before);
  assert.equal(scouts.length, SCOUT_KINDS.length, 'one scout per kind');
  assert.deepEqual(scoutsOf({ briefingId: b.id }).map((r) => r.kind).sort(), [...SCOUT_KINDS].sort());
  for (const s of scouts) {
    assert.equal(s.agentId, 'captain-1', 'sent to the cartridge that runs the briefing');
    assert.match(s.prompt, /We want agencies to ship fixes within a week, not a month/, 'the scout researches the one line the room typed');
  }
  assert.equal(briefingPrompts(b.id).length, 0, 'nothing is asked before the research');

  const [first, second] = out(b.id);
  submitScout(first.id, BODY[first.kind]);
  assert.equal(statusOf(b.id), 'researching', 'one report back, one still out');
  assert.equal(briefingPrompts(b.id).length, 0);
  submitScout(second.id, BODY[second.kind]);
  assert.equal(statusOf(b.id), 'asking');
  assert.equal(briefingPrompts(b.id).length, 1, 'asked the moment the last scout is back');

  const p = last();
  // Every finding of both reports, not a summary line.
  for (const text of ['$4.1B', '18% a year', 'Teams under 20 people adopt weekly releases', 'The best platforms still fail one release in six', 'No one serves agencies', 'Aim at agencies first.',
    'ShipIt', 'Enterprise rollout', 'Slow to set up', '$40 per seat', 'Deployly', 'Small teams that want a calendar, not a platform.', 'Lead with the calendar.']) {
    assert.ok(p.includes(text), `the round does not carry "${text}"`);
  }
  assert.match(p, /UNVERIFIED/, 'a finding with no source is still marked');
  assert.match(p, /suggested[^\n]*finding/i, 'suggested answers are to be based on the findings');
  assert.match(p, /What the research says/, 'and the sheet says what the research found');
  assert.ok(!/ROUND 1 SETS THE OUTCOME/.test(p), 'there is no round before the research any more');

  // The room has said one line: the captain interviews it before he writes anything.
  assert.match(p, /do NOT write the goal sheet/i);
  assert.throws(() => submitObjectiveBriefing(b.id, { message: 's', sheet: SHEET }), (e: unknown) => e instanceof ObjectiveError && /ask/i.test(e.message));
  assert.equal(statusOf(b.id), 'asking', 'a refusal leaves the request open for a corrected answer');
  // Any topic may be asked now, the number included: the research is in.
  submitObjectiveBriefing(b.id, { message: 'From the findings', questions: [{ id: 'm1', topic: 'measure', text: 'Which number?', why: 'No one serves agencies', suggested: 'Agencies shipping weekly' }] });
  assert.equal(statusOf(b.id), 'answering');
  const from = sent.length;
  assert.equal(answerObjectiveBriefing(b.id, { m1: { delegated: true } }).briefing.status, 'asking', 'the interview goes on at once');
  assert.equal(scoutPrompts(from).length, 0);
  submitObjectiveBriefing(b.id, { message: 'Sheet', sheet: SHEET });
  assert.equal(statusOf(b.id), 'sheet');
});

test('no-question-before-research, scout-lost, scout-cancel, continue-without: every way the wait holds and every way it ends', () => {
  covers('no-question-before-research', 'scout-lost', 'scout-cancel', 'continue-without');
  type Scout = ReturnType<typeof out>[number];
  const back = (r: Scout) => { submitScout(r.id, BODY[r.kind]); };
  const lost = (r: Scout) => failScout(r.id, 'the cartridge finished without answering');   // the silence sweep fails it the same way
  const recalled = (r: Scout) => { cancelScout(r.id); };
  // While any scout is out, nothing is asked and nothing the cartridge sends is taken.
  const HOLDS: Record<string, (x: Scout) => void> = { 'nothing back yet': () => {}, 'one back': back, 'one lost': lost, 'one recalled': recalled };
  for (const [name, act] of Object.entries(HOLDS)) {
    const b = started();
    act(out(b.id)[0]);
    assert.equal(statusOf(b.id), 'researching', name);
    assert.equal(briefingPrompts(b.id).length, 0, `${name}: a round was asked with a scout still out`);
    assert.throws(() => submitObjectiveBriefing(b.id, { message: 'q', questions: [OUTCOME_Q] }), (e: unknown) => e instanceof ObjectiveError && e.status === 409, `${name}: the cartridge slipped a round in`);
    assert.throws(() => answerObjectiveBriefing(b.id, {}), ObjectiveError, name);
    cancelObjectiveBriefing(b.id);
  }
  // Every way out asks exactly one round, and says what it could not read.
  const ENDS: Record<string, { act: (x: Scout, y: Scout, id: string) => void; missing: number; note?: RegExp }> = {
    'both back': { act: (x, y) => { back(x); back(y); }, missing: 0 },
    'one back, one lost': { act: (x, y) => { back(x); lost(y); }, missing: 1 },
    'one recalled, one back': { act: (x, y) => { recalled(x); back(y); }, missing: 1 },
    'both lost': { act: (x, y) => { lost(x); lost(y); }, missing: 2 },
    'both recalled': { act: (x, y) => { recalled(x); recalled(y); }, missing: 2 },
    'the room goes on without it': { act: (_x, _y, id) => { continueObjectiveBriefing(id); }, missing: 0, note: /STILL OUT/ },
  };
  for (const [name, way] of Object.entries(ENDS)) {
    const b = started();
    const [x, y] = out(b.id);
    way.act(x, y, b.id);
    assert.equal(statusOf(b.id), 'asking', name);
    assert.equal(briefingPrompts(b.id).length, 1, `${name}: exactly one round is asked`);
    assert.equal((last().match(/NO (MARKET|COMPETITION) REPORT/g) ?? []).length, way.missing, `${name}: the captain is told which report is missing`);
    if (way.note) assert.match(last(), way.note, name);
    // A report that lands late, or a second "continue", does not ask the round twice.
    for (const r of out(b.id)) back(r);
    assert.throws(() => continueObjectiveBriefing(b.id), ObjectiveError, 'only a briefing that is waiting can be continued');
    assert.equal(briefingPrompts(b.id).length, 1, `${name}: the round was asked twice`);
  }
  // Cannot be sent at all: the briefing goes on at once, and says so.
  refuse = /scout report request/;
  let c: ReturnType<typeof started>;
  try { c = started(); } finally { refuse = null; }
  assert.equal(c.status, 'asking');
  assert.deepEqual(scoutsOf({ briefingId: c.id }).map((r) => r.status), ['failed', 'failed']);
  for (const k of SCOUT_KINDS) assert.match(last(), new RegExp(`NO ${k.toUpperCase()} REPORT`));
  assert.throws(() => cancelScout(scoutsOf({ briefingId: c.id })[0].id), ObjectiveError, 'a scout that is not out cannot be cancelled');
});

test('write-now, no-duplicates: nothing is sent that the room did not need', () => {
  covers('write-now', 'no-duplicates');
  const b = opened();
  const before = sent.length;
  assert.equal(answerObjectiveBriefing(b.id, { o1: { value: 'Agencies' } }, true).briefing.status, 'asking');
  assert.equal(scoutPrompts(before).length, 0);
  assert.match(last(), /WRITE THE GOAL SHEET/);
  submitObjectiveBriefing(b.id, { message: 'Sheet', sheet: SHEET });
  assert.equal(statusOf(b.id), 'sheet');

  // The room went on without the research: answering the round neither waits for the scouts nor sends them again.
  const c = started();
  continueObjectiveBriefing(c.id);
  submitObjectiveBriefing(c.id, { message: 'Without the research', questions: [OUTCOME_Q] });
  const from = sent.length;
  assert.equal(answerObjectiveBriefing(c.id, { o1: { value: 'Agencies' } }).briefing.status, 'asking');
  assert.equal(scoutPrompts(from).length, 0);
  assert.equal(scoutsOf({ briefingId: c.id }).length, SCOUT_KINDS.length);

  // Both scouts lost: the room is not made to wait a second time for the same thing.
  const d = started();
  for (const r of out(d.id)) failScout(r.id, 'the cartridge finished without answering');
  submitObjectiveBriefing(d.id, { message: 'Without the research', questions: [OUTCOME_Q] });
  const at = sent.length;
  assert.equal(answerObjectiveBriefing(d.id, { o1: { value: 'Agencies' } }).briefing.status, 'asking');
  assert.equal(scoutPrompts(at).length, 0);
});

test('reopened-goal: the reports on file are reused and only the missing kind is sent', () => {
  covers('reopened-goal');
  const g = createObjective({ ...SHEET, name: 'Reopened goal' });
  submitScout(startScout({ objectiveId: g.id }, 'market', 'scout-2').report.id, MARKET);
  const b = startObjectiveBriefing('captain-1', 'The target is too low now', g.id).briefing;
  assert.equal(b.status, 'asking', 'a goal that exists is not held at the door');
  assert.ok(last().includes('$4.1B'), 'the report on file is in the first round already');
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

  // One kind on file and the other sent by hand before the round is answered: waited for, not sent again.
  const h = createObjective({ ...SHEET, name: 'Reopened, scout out by hand' });
  submitScout(startScout({ objectiveId: h.id }, 'market', 'scout-2').report.id, MARKET);
  const hb = startObjectiveBriefing('captain-1', 'The date has to move', h.id).briefing;
  submitObjectiveBriefing(hb.id, { message: 'One thing', questions: [{ id: 'd1', topic: 'date', text: 'To when?', why: 'w', suggested: 'September' }] });
  const mine = startScout({ objectiveId: h.id }, 'competition', 'scout-2').report;
  const at = sent.length;
  assert.equal(answerObjectiveBriefing(hb.id, { d1: { value: 'September' } }).briefing.status, 'researching');
  assert.equal(scoutPrompts(at).length, 0, 'neither kind is sent again');
  submitScout(mine.id, COMPETITION);
  assert.equal(statusOf(hb.id), 'asking');
});

test('in-flight: a briefing asked its first round before this rule is researched when that round is answered', () => {
  covers('in-flight');
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO objective_briefings (id, objective_id, agent_id, idea, status, rounds, created_at, updated_at) VALUES ('old-1', '', 'captain-1', 'An older goal about agencies shipping weekly', 'answering', ?, ?, ?)`)
    .run(JSON.stringify([{ questions: [OUTCOME_Q, N1], answers: {} }]), at, at);
  const from = sent.length;
  assert.equal(answerObjectiveBriefing('old-1', { o1: { value: 'Agencies of 5 to 20 people, in Europe' }, n1: { delegated: true } }).briefing.status, 'researching');
  const scouts = scoutPrompts(from);
  assert.equal(scouts.length, SCOUT_KINDS.length);
  for (const s of scouts) {
    assert.match(s.prompt, /Agencies of 5 to 20 people, in Europe/, 'the scout reads what the room already answered');
    assert.match(s.prompt, /Out/, 'a delegated answer stands as the suggestion');
  }
  for (const r of out('old-1')) submitScout(r.id, BODY[r.kind]);
  assert.equal(statusOf('old-1'), 'asking');
  assert.ok(last().includes('$4.1B') && last().includes('ShipIt'));
});

test('abort: aborting the briefing or starting another ends the wait and recalls its scouts', () => {
  covers('abort');
  const b = started();
  assert.equal(latestObjectiveBriefing('')!.id, b.id, 'a briefing waiting on research is still the one in progress');
  cancelObjectiveBriefing(b.id);
  assert.equal(statusOf(b.id), 'cancelled');
  assert.deepEqual(scoutsOf({ briefingId: b.id }).map((r) => r.status), ['failed', 'failed']);

  const c = started();
  const [late] = out(c.id);
  const d = started();
  assert.equal(statusOf(c.id), 'cancelled', 'a new briefing replaces the one that was waiting');
  if (getScout(late.id)!.status === 'researching') submitScout(late.id, BODY[late.kind]);
  assert.equal(briefingPrompts(c.id).length, 0, 'a report landing on a closed briefing asks nothing');
  assert.equal(statusOf(d.id), 'researching');
});

test('executive-page: one page with the sheet, the measure, the interview and both reports in full', () => {
  covers('executive-page');
  const b = opened('An eleventh goal about agencies and weekly shipping');
  answerObjectiveBriefing(b.id, { o1: { value: 'Agencies of 5 to 20 people' }, n1: { delegated: true } });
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

test('the routes: start, continue, cancel a scout, and the page with its headers', async () => {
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
    const opened = (await call('POST', '/briefings', { agentId: 'captain-1', idea: 'A routed goal about agencies shipping weekly' })).json.briefing as { id: string; status: string };
    const bid = opened.id;
    assert.equal(opened.status, 'researching', 'the scouts go out on the one line');
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 'q', questions: [OUTCOME_Q] } })).status, 409, 'nothing is asked while the scouts are out');
    const got = await call('GET', `/briefings/${bid}`);
    assert.equal(got.json.briefing.status, 'researching');
    const [x, y] = got.json.reports as { id: string; status: string }[];
    assert.equal((await call('POST', `/reports/${x.id}/cancel`)).json.report.status, 'failed');
    assert.equal((await call('POST', `/reports/${x.id}/cancel`)).status, 409);
    assert.equal((await call('POST', '/reports/nope/cancel')).status, 404);
    assert.equal((await call('POST', `/briefings/${bid}/continue`)).json.briefing.status, 'asking');
    assert.equal((await call('POST', `/briefings/${bid}/continue`)).status, 409, 'nothing to continue any more');
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 's', sheet: SHEET } })).status, 400, 'the first round asks');
    const stillOut = (await call('GET', `/reports/${y.id}`)).json.report as { kind: 'market' | 'competition' };
    assert.equal((await call('POST', `/reports/${y.id}/submit`, { result: BODY[stillOut.kind] })).status, 200);
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 'q', questions: [OUTCOME_Q] } })).json.status, 'answering');
    assert.equal((await call('POST', `/briefings/${bid}/answers`, { answers: { o1: { value: 'Agencies' } } })).json.briefing.status, 'asking');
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
  assert.equal(Object.keys(LEVERS).length, 13);
});
