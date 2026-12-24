/**
 * GOALS ABOVE PROJECTS — what the executives agreed on, the projects that serve it, and whether the
 * number moved (lib/objectives.ts, routes/objectives.ts).
 *
 * REQUESTED:
 *   - "Goals have their own section, where I can sit with the executives and flesh out the larger goals.
 *      Then on these goals we select or create projects, then we go into the projects."
 *   - "A research the market button and a research competitive landscape button that create a report
 *      designed as a spaceship report."
 *
 * The epic has nine features. SERVER_SCOPE names what each one needs from the server; every entry is
 * walked by a test below, and the last test fails when an entry has none.
 */
import './helpers/isolated-db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../src/db.js';
import { installStubIO } from './helpers/stub-io.js';
import {
  createObjective, updateObjective, getObjective, objectiveDeck, objectivePage,
  attachProject, detachProject, createProjectForObjective, servingOf, setEpicServes,
  objectiveBlockForProject, objectiveBlockForFeature,
  checkIn, setMeasureRunner, runMeasureCommand, objectiveNeedsYou, objectivesReachedForProject,
  setObjectiveSender, startObjectiveBriefing, submitObjectiveBriefing, answerObjectiveBriefing, saveObjectiveSheet,
  commitObjectiveBriefing, getObjectiveBriefing, buildObjectiveBriefingPrompt, OBJECTIVE_TOPICS,
  startScout, submitScout, getScout, scoutsOf, addRecommendation, renderScoutReportHtml, buildScoutPrompt, SCOUT_KINDS,
  ObjectiveError,
} from '../src/lib/objectives.ts';
import { buildGoalBrief } from '../src/lib/goal-brief.ts';
import { setBriefingSender, startBriefing, buildBriefingPrompt } from '../src/lib/briefing.ts';
import { needsYou } from '../src/lib/needs-you.ts';
import { REWARD_FAMILIES, rewardCounts, projectRewards } from '../src/lib/project-rewards.ts';
import { createEpic, planFeature } from '../src/lib/roadmap.ts';
import objectivesRouter from '../src/routes/objectives.ts';

installStubIO();
const sent: { agentId: string; prompt: string }[] = [];
setObjectiveSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true, queued: false }; });
setBriefingSender((agentId, prompt) => { sent.push({ agentId, prompt }); return { ok: true, queued: false }; });
const last = () => sent[sent.length - 1].prompt;
const ISO = new Date().toISOString();
let n = 0;

function project(name = ''): string {
  const id = `obj-proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'','', '#fff',?,?)`).run(id, name || `Project ${n}`, ISO, ISO);
  return id;
}
function feature(projectId: string, name: string, opts: { epicId?: string; status?: string; mvp?: boolean } = {}): string {
  const id = `obj-feat-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, project_id, mvp, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, name, '', opts.status ?? 'active', projectId, opts.mvp ? 1 : 0, ISO, ISO);
  if (opts.epicId) planFeature(id, { epicId: opts.epicId });
  return id;
}
const goal = (over: Record<string, unknown> = {}) => createObjective({
  name: 'Teams ship weekly', why: 'Customers leave when fixes take a month.', measure: 'Teams shipping weekly',
  unit: 'teams', startValue: 4, targetValue: 20, targetDate: '2027-06-30', owner: 'Manny', ...over,
});

const SERVER_SCOPE: Record<string, string> = {
  'goals-home': 'a goal is agreed in a briefing with the captain, committed from its sheet, editable, reopenable, and listed on the deck with its measure',
  'create-or-attach': 'a project is created for a goal or attached to it with the epics that serve it; the project knows its goal',
  'goal-travels': 'the goal and its measure are in the Mission Briefing prompt and in the brief a dispatched task receives',
  'epic-says-goal': 'every epic and feature says whether it serves the goal; the MVP cut line is counted against it',
  'goal-page': 'the goal page reads projects, epics, features by state, cost and date from the records',
  'measure-checkin': 'after a release the measure is asked for, typed or by command; shipped but not moved is in Needs you',
  'stage-rail': 'the project says which goal it serves, for the Goal stage',
  'readiness': 'one readiness list per project (lib/project-readiness.ts, its own test)',
  'scout-reports': 'market and competition reports, every finding sourced or marked unverified, kept beside older scans',
};
const walked = new Set<string>();
const covers = (...keys: (keyof typeof SERVER_SCOPE)[]) => { for (const k of keys) walked.add(k as string); };

test('goals-home: the briefing with the captain, the goal sheet, the deck', () => {
  covers('goals-home');
  const { briefing } = startObjectiveBriefing('agent-1', 'We want customers to get fixes within a week, not a month');
  // A new goal is researched on its one line before anything is asked
  // (test/objective-research-first.test.ts walks that whole path).
  assert.equal(briefing.status, 'researching');
  for (const r of scoutsOf({ briefingId: briefing.id })) submitScout(r.id, r.kind === 'market' ? MARKET : COMPETITION);
  assert.equal(getObjectiveBriefing(briefing.id)!.status, 'asking');
  const prompt = last();
  assert.match(prompt, /GOAL BRIEFING/);
  for (const t of OBJECTIVE_TOPICS) assert.ok(prompt.includes(t.key), `the interview covers "${t.key}"`);
  assert.match(prompt, /Authorization: Bearer/, 'the curl fallback authenticates');
  assert.equal(prompt, buildObjectiveBriefingPrompt(getObjectiveBriefing(briefing.id)!));

  submitObjectiveBriefing(briefing.id, { message: 'First, the outcome', questions: [
    { id: 'o1', topic: 'outcome', text: 'What is true when this is reached?', why: 'The scouts found teams moving to weekly releases', suggested: 'Every team ships weekly' },
  ] });
  assert.equal(answerObjectiveBriefing(briefing.id, { o1: { delegated: true } }).briefing.status, 'asking');
  submitObjectiveBriefing(briefing.id, { message: 'Two things next', questions: [
    { id: 'm1', topic: 'measure', text: 'Which number tells you this worked?', why: 'It is what the check-in asks for', suggested: 'Teams shipping weekly' },
    { id: 'd1', topic: 'date', text: 'By when?', why: 'The target date', suggested: 'End of June' },
  ] });
  assert.equal(getObjectiveBriefing(briefing.id)!.status, 'answering');
  answerObjectiveBriefing(briefing.id, { m1: { value: 'Teams shipping weekly, 4 today, 20 wanted' }, d1: { delegated: true } });
  assert.match(last(), /4 today, 20 wanted/);
  assert.match(last(), /left to you/);

  // A sheet with no measure is not a goal sheet.
  assert.throws(() => submitObjectiveBriefing(briefing.id, { message: 'x', sheet: { name: 'Faster fixes', why: 'because' } }), ObjectiveError);
  submitObjectiveBriefing(briefing.id, { message: 'Here is the sheet', sheet: {
    promise: 'A customer gets the fix the week they ask for it', name: 'Teams ship weekly', why: 'Customers leave when fixes take a month.', measure: 'Teams shipping weekly', unit: 'teams',
    startValue: 4, targetValue: 20, targetDate: '2027-06-30', owner: 'Manny', doc: '# Teams ship weekly\n\nThe executives agreed on this.',
  } });
  assert.equal(getObjectiveBriefing(briefing.id)!.status, 'sheet');
  saveObjectiveSheet(briefing.id, { targetValue: 25 });
  const { objective } = commitObjectiveBriefing(briefing.id);
  assert.equal(objective.name, 'Teams ship weekly');
  assert.equal(objective.targetValue, 25);
  assert.equal(objective.startValue, 4);
  assert.equal(getObjectiveBriefing(briefing.id)!.status, 'committed');

  // Editable.
  assert.equal(updateObjective(objective.id, { owner: 'The board' }).owner, 'The board');
  // Reopenable: a new briefing on the same goal starts from its sheet, and committing it changes that goal.
  const again = startObjectiveBriefing('agent-1', 'The target is too low now', objective.id).briefing;
  assert.match(last(), /Teams ship weekly/);
  assert.match(last(), /CURRENT GOAL SHEET/);
  submitObjectiveBriefing(again.id, { message: 'Raised', sheet: { promise: 'A customer gets the fix the week they ask for it', name: 'Teams ship weekly', why: 'Same', measure: 'Teams shipping weekly', unit: 'teams', startValue: 4, targetValue: 40, targetDate: '2027-06-30' } });
  assert.equal(commitObjectiveBriefing(again.id).objective.id, objective.id);
  assert.equal(getObjectiveBriefing(again.id)!.objectiveId, objective.id);
  assert.equal(getObjective(objective.id)!.targetValue, 40);

  // The deck: every goal with its measure, and "moving" only when a check-in says so.
  const card = objectiveDeck().find((o) => o.id === objective.id)!;
  assert.equal(card.measure, 'Teams shipping weekly');
  assert.equal(card.moving, 'unknown', 'no check-in yet, so nothing is claimed');
  assert.equal(card.projects, 0);
});

test('create-or-attach + stage-rail: projects under a goal, and the project knows its goal', () => {
  covers('create-or-attach', 'stage-rail');
  const g = goal();
  // Create: the project is born linked, and every epic of it serves the goal.
  const { project: made, briefing } = createProjectForObjective(g.id, { name: 'Release train', description: 'Ship on a schedule', agentId: 'agent-1', idea: 'A weekly release train for every team' });
  assert.ok(briefing, 'the Mission Briefing starts with the project');
  assert.equal(servingOf(made.id).objective!.id, g.id);
  assert.equal(servingOf(made.id).scope, 'all');

  // Attach: an existing project with no goal, naming the epics that serve it.
  const pid = project('Old product');
  const e1 = createEpic(pid, { name: 'Faster deploys' }).id;
  const e2 = createEpic(pid, { name: 'Dark mode' }).id;
  assert.equal(servingOf(pid).objective, null);
  attachProject(g.id, pid, [e1]);
  const s = servingOf(pid);
  assert.equal(s.objective!.name, g.name);
  assert.equal(s.scope, 'chosen');
  assert.deepEqual(s.epics, { [e1]: true, [e2]: false });

  // A project serves one goal: attaching it elsewhere is refused until it is detached.
  const other = goal({ name: 'Another goal' });
  assert.throws(() => attachProject(other.id, pid, 'all'), ObjectiveError);
  // The goal page lists both; the deck counts them.
  assert.deepEqual(objectivePage(g.id)!.projects.map((p) => p.id).sort(), [made.id, pid].sort());
  assert.equal(objectiveDeck().find((o) => o.id === g.id)!.projects, 2);
  detachProject(pid);
  assert.equal(servingOf(pid).objective, null);
  assert.deepEqual(servingOf(pid).epics, { [e1]: false, [e2]: false });
});

test('goal-travels: the goal and its measure reach the Mission Briefing and every dispatched brief', () => {
  covers('goal-travels');
  const g = goal();
  const pid = project('Train');
  attachProject(g.id, pid, 'all');
  const block = objectiveBlockForProject(pid);
  assert.match(block, /Teams ship weekly/);
  assert.match(block, /Teams shipping weekly/);
  assert.match(block, /4/); assert.match(block, /20/); assert.match(block, /2027-06-30/);
  assert.ok(block.length < 700, 'the block stays short');

  // The Mission Briefing asks with the goal already in it, so the vision states it.
  const { briefing } = startBriefing(pid, 'agent-1', 'A weekly release train');
  const prompt = buildBriefingPrompt(briefing);
  assert.ok(prompt.includes(block), 'the briefing prompt carries the goal block');

  // The brief a dispatched task receives.
  const fid = feature(pid, 'Release calendar');
  assert.ok(buildGoalBrief(fid).includes(block), 'the feature brief carries the goal block');
  // A project with no goal says nothing.
  const bare = project();
  assert.equal(objectiveBlockForProject(bare), '');
  assert.ok(!buildGoalBrief(feature(bare, 'Lonely')).includes('GOAL THIS WORK SERVES'));
  // A feature in an epic that does not serve the goal is not told it does.
  const side = createEpic(pid, { name: 'Side quest' }).id;
  setEpicServes(side, false);
  assert.equal(objectiveBlockForFeature(feature(pid, 'Easter egg', { epicId: side })), '');
});

test('epic-says-goal: every epic and feature says which goal it serves; the MVP is counted against it', () => {
  covers('epic-says-goal');
  const g = goal();
  const pid = project();
  const serves = createEpic(pid, { name: 'Serves' }).id;
  const not = createEpic(pid, { name: 'Does not' }).id;
  const a = feature(pid, 'A', { epicId: serves, mvp: true });
  const b = feature(pid, 'B', { epicId: not, mvp: true });
  const loose = feature(pid, 'Loose');
  attachProject(g.id, pid, [serves]);
  let s = servingOf(pid);
  for (const id of [serves, not]) assert.equal(typeof s.epics[id], 'boolean', 'every epic has an answer');
  for (const id of [a, b, loose]) assert.equal(typeof s.features[id], 'boolean', 'every feature has an answer');
  assert.deepEqual([s.features[a], s.features[b], s.features[loose]], [true, false, false]);
  assert.deepEqual(s.mvp, { total: 2, serving: 1 });
  setEpicServes(not, true);
  s = servingOf(pid);
  assert.equal(s.features[b], true);
  assert.deepEqual(s.mvp, { total: 2, serving: 2 });
});

test('goal-page: projects, epics, features by state, cost and date, from the records', () => {
  covers('goal-page');
  const g = goal({ targetDate: '2020-01-01' });
  const pid = project('Train');
  const e = createEpic(pid, { name: 'Calendar' }).id;
  const out = createEpic(pid, { name: 'Unrelated' }).id;
  feature(pid, 'Done one', { epicId: e, status: 'achieved' });
  feature(pid, 'Open one', { epicId: e });
  feature(pid, 'Not for the goal', { epicId: out, status: 'achieved' });
  attachProject(g.id, pid, [e]);
  const page = objectivePage(g.id)!;
  assert.equal(page.projects.length, 1);
  const p = page.projects[0];
  assert.deepEqual(p.epics.map((x) => [x.name, x.serves]), [['Calendar', true], ['Unrelated', false]]);
  assert.equal(page.totals.features, 2, 'only the features that serve the goal are counted');
  assert.equal(page.totals.delivered, 1);
  assert.equal(page.totals.planned + page.totals.underWay + page.totals.late, 1);
  assert.equal(typeof page.totals.costUsd, 'number');
  assert.equal(page.date.late, true, 'the target date has passed and the goal is not reached');
  assert.equal(objectivePage('nope'), null);
});

test('measure-checkin: asked after a release, typed or by command, and "shipped but not moved" needs you', async () => {
  covers('measure-checkin');
  const g = goal();
  const pid = project('Train');
  attachProject(g.id, pid, 'all');
  assert.deepEqual(objectiveNeedsYou().filter((i) => i.objectiveId === g.id), [], 'nothing shipped, nothing asked');

  // A release counts for the goal by the work in it: an entry tied to a feature that serves the goal.
  const release = (v: string, at: string, featureId = '') => db.prepare(`INSERT INTO project_changelog (id, project_id, goal_id, kind, title, release, released_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(`cl-${++n}`, pid, featureId, 'added', `Shipped ${v}`, v, at, at, at);
  release('0.9.0', new Date(Date.now() + 500).toISOString());
  assert.deepEqual(objectiveNeedsYou().filter((i) => i.objectiveId === g.id), [], 'a release with no work for the goal asks nothing');
  release('1.0.0', new Date(Date.now() + 1000).toISOString(), feature(pid, 'Ship on Fridays'));
  let asks = objectiveNeedsYou().filter((i) => i.objectiveId === g.id);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].kind, 'measure-checkin');
  assert.match(asks[0].what, /1\.0\.0/);
  assert.ok(needsYou().some((i) => i.key === asks[0].key), 'it is in Needs you');

  // Typed, and the number did not move: flagged.
  let o = checkIn(g.id, { value: 4, note: 'counted by hand', at: new Date(Date.now() + 2000).toISOString() });
  assert.equal(o.currentValue, 4);
  asks = objectiveNeedsYou().filter((i) => i.objectiveId === g.id);
  assert.deepEqual(asks.map((i) => i.kind), ['measure-flat']);
  assert.ok(needsYou().some((i) => i.kind === 'measure-flat'));
  const page = objectivePage(g.id)!;
  assert.deepEqual([page.measure.start, page.measure.target, page.measure.now], [4, 20, 4]);
  assert.equal(page.measure.moving, 'flat');

  // By command: the last number the command prints.
  updateObjective(g.id, { measureCommand: 'echo teams: 12' });
  const prev = setMeasureRunner(async (cmd) => { assert.equal(cmd, 'echo teams: 12'); return 'teams: 12\n'; });
  o = await runMeasureCommand(g.id);
  setMeasureRunner(prev);
  assert.equal(o.currentValue, 12);
  assert.equal(objectivePage(g.id)!.measure.moving, 'up');
  assert.equal(objectivePage(g.id)!.measure.checkins.length, 2);
  assert.deepEqual(objectiveNeedsYou().filter((i) => i.objectiveId === g.id), [], 'it moved, so nothing waits');
  assert.equal(getObjective(g.id)!.status, 'active');

  // Reaching the target is read from a check-in, never assumed; it earns the project a medal.
  assert.ok(REWARD_FAMILIES.some((f) => f.id === 'goal'), 'a "goal reached" medal family exists');
  assert.equal(objectivesReachedForProject(pid), 0);
  assert.equal(rewardCounts(pid)!.goal, 0);
  checkIn(g.id, { value: 21 });
  assert.equal(getObjective(g.id)!.status, 'reached');
  assert.equal(objectivesReachedForProject(pid), 1);
  assert.equal(rewardCounts(pid)!.goal, 1);
  assert.throws(() => checkIn(g.id, { value: 'lots' }), ObjectiveError);

  // A goal reached is a medal, not a promotion (2.2.3: the rank is earned by epics delivered on time,
  // through QA, and signed off by one tester). A project moves on to the next goal once this one is
  // reached, and the reached one still counts.
  assert.equal(projectRewards(pid)!.rank.title, 'Captain');
  assert.equal(projectRewards(pid)!.rank.epics, 0);
  const next = goal({ name: 'The next goal' });
  attachProject(next.id, pid, 'all');
  assert.equal(servingOf(pid).objective!.id, next.id);
  assert.equal(objectivesReachedForProject(pid), 1, 'the reached goal still counts');
  checkIn(next.id, { value: 20 });
  assert.equal(rewardCounts(pid)!.goal, 2);
  assert.equal(projectRewards(pid)!.rank.title, 'Captain');
  // A project with nothing delivered has a Captain too.
  const plain = project();
  assert.equal(projectRewards(plain)!.rank.title, 'Captain');
});

const MARKET = {
  message: 'Scan complete', summary: 'A growing sector with room at the small-team end.',
  sectorSize: { value: '$4.1B', text: 'Release tooling, worldwide, 2026', source: 'https://example.com/report', readOn: '2026-12-20' },
  growth: { value: '18% a year', text: 'Five-year forecast', source: '', readOn: '' },
  signals: [{ text: 'Teams under 20 people adopt weekly releases', source: 'https://example.com/survey', readOn: '2026-12-19' }],
  hazards: [{ text: 'Platform vendors bundle this for free' }],
  openLanes: [{ text: 'No one serves agencies', source: 'https://example.com/agencies', readOn: '2026-12-20' }],
  recommendation: 'Aim at agencies first.',
};
const COMPETITION = {
  message: 'Three contacts', summary: 'Two heavy cruisers and a scout.',
  contacts: [
    { name: 'ShipIt', class: 'direct', strongAt: 'Enterprise rollout', gap: 'Slow to set up', price: '$40 per seat', source: 'https://shipit.example.com/pricing', readOn: '2026-12-20' },
    { name: 'Deployly', class: 'adjacent', strongAt: 'Hosting', gap: 'No release calendar', price: 'unknown' },
  ],
  openLane: 'Small teams that want a calendar, not a platform.',
  recommendation: 'Lead with the calendar.',
};

test('scout-reports: market and competition, sourced or marked unverified, kept beside older scans', () => {
  covers('scout-reports');
  assert.deepEqual([...SCOUT_KINDS], ['market', 'competition']);
  const g = goal();
  for (const kind of SCOUT_KINDS) {
    const { report } = startScout({ objectiveId: g.id }, kind, 'agent-1');
    assert.equal(report.status, 'researching');
    assert.equal(last(), buildScoutPrompt(getScout(report.id)!));
    assert.match(last(), /source/i);
    assert.match(last(), /Teams ship weekly/);
    assert.match(last(), /Authorization: Bearer/);
    submitScout(report.id, kind === 'market' ? MARKET : COMPETITION);
    assert.equal(getScout(report.id)!.status, 'ready');
  }
  const [competition, market] = scoutsOf({ objectiveId: g.id });
  assert.equal(market.kind, 'market');
  // Every finding carries its source and the date it was read, or is marked unverified.
  const findings = [market.report!.sectorSize!, market.report!.growth!, ...market.report!.signals, ...market.report!.hazards, ...market.report!.openLanes];
  assert.deepEqual(findings.map((f) => f.verified), [true, false, true, false, true]);
  assert.deepEqual(market.report!.sourced, { with: 3, total: 5 });
  assert.deepEqual(competition.report!.contacts.map((c) => [c.name, c.class, c.verified]), [['ShipIt', 'direct', true], ['Deployly', 'adjacent', false]]);
  assert.equal(competition.report!.openLane, COMPETITION.openLane);

  // The shareable page: a ship's report, self-contained, nothing a browser would run.
  for (const r of [market, competition]) {
    const html = renderScoutReportHtml(r, g);
    assert.match(html, /^<!doctype html>/);
    assert.ok(!/<script/i.test(html), 'no scripts');
    assert.ok(!/https?:\/\/[^"]*\.(css|js)/.test(html), 'no remote assets');
    assert.match(html, /UNVERIFIED/);
    assert.match(html, /Teams ship weekly/);
  }
  assert.match(renderScoutReportHtml(market, g), /Long-range scan/);
  assert.match(renderScoutReportHtml(competition, g), /ShipIt/);
  assert.ok(!renderScoutReportHtml({ ...market, report: { ...market.report!, summary: '<img src=x onerror=1>' } }, g).includes('<img'), 'what the cartridge wrote is escaped');

  // The captain's recommendation can be added to the goal sheet, once.
  addRecommendation(market.id);
  addRecommendation(market.id);
  assert.deepEqual(getObjective(g.id)!.recommendations.map((r) => r.text), ['Aim at agencies first.']);

  // A new scan is kept beside the old one.
  const second = startScout({ objectiveId: g.id }, 'market', 'agent-1').report;
  submitScout(second.id, { ...MARKET, summary: 'Second look' });
  const markets = scoutsOf({ objectiveId: g.id }).filter((r) => r.kind === 'market');
  assert.equal(markets.length, 2);
  assert.equal(markets[0].report!.summary, 'Second look');
  assert.equal(markets[1].report!.summary, MARKET.summary);
  assert.equal(objectivePage(g.id)!.reports.length, 3);

  // A report with nothing in it is refused, and the reason goes back to the cartridge.
  const empty = startScout({ objectiveId: g.id }, 'competition', 'agent-1').report;
  assert.throws(() => submitScout(empty.id, { message: 'none', contacts: [] }), ObjectiveError);

  // In the goal briefing, before the goal exists: the scan follows the goal when the sheet is committed.
  const b = startObjectiveBriefing('agent-1', 'Something about agencies shipping faster').briefing;
  const [early, rivals] = scoutsOf({ briefingId: b.id });
  assert.deepEqual([early.kind, rivals.kind].sort(), ['competition', 'market'], 'both scouts went out when the briefing started');
  for (const r of [early, rivals]) submitScout(r.id, r.kind === 'market' ? MARKET : COMPETITION);
  // The room has said one line: the captain asks before he writes.
  assert.throws(() => submitObjectiveBriefing(b.id, { message: 's', sheet: { name: 'Agencies ship weekly', why: 'w', measure: 'Agencies', startValue: 0, targetValue: 10 } }), /ask your questions first/);
  submitObjectiveBriefing(b.id, { message: 'q', questions: [{ id: 'o', topic: 'outcome', text: 'Which agencies?', suggested: 'Small ones' }] });
  answerObjectiveBriefing(b.id, { o: { delegated: true } }, true);
  submitObjectiveBriefing(b.id, { message: 's', sheet: { promise: 'A customer gets the fix the week they ask for it', name: 'Agencies ship weekly', why: 'w', measure: 'Agencies', startValue: 0, targetValue: 10 } });
  const made = commitObjectiveBriefing(b.id).objective;
  assert.deepEqual(scoutsOf({ objectiveId: made.id }).map((r) => r.id).sort(), [early.id, rivals.id].sort());
});

test('the routes: a goal from creation to its report page', async () => {
  // The routes refuse a cartridge that does not exist (and say so).
  db.prepare(`INSERT OR IGNORE INTO agents (id, name, machine, repo_path, repo_name, status, last_seen, session_id, agent_type) VALUES ('agent-1', 'Captain', 'Test.local', '/code/x', 'x', 'idle', ?, 's-1', 'claude')`).run(new Date().toISOString());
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
    assert.equal((await call('POST', '', { name: '' })).status, 400);
    const made = await call('POST', '', { name: 'Routes goal', why: 'w', measure: 'Signups', startValue: 10, targetValue: 100 });
    assert.equal(made.status, 201);
    const id = made.json.objective.id as string;
    assert.ok((await call('GET', '')).json.objectives.some((o: { id: string }) => o.id === id));
    assert.equal((await call('GET', `/${id}`)).json.objective.name, 'Routes goal');
    assert.equal((await call('GET', '/nope')).status, 404);
    assert.equal((await call('PUT', `/${id}`, { owner: 'CEO' })).json.objective.owner, 'CEO');

    const pid = project('Routed');
    const epic = createEpic(pid, { name: 'E' }).id;
    assert.equal((await call('POST', `/${id}/projects`, { projectId: pid, epicIds: [epic] })).status, 200);
    assert.equal((await call('GET', `/project/${pid}/serving`)).json.objective.id, id);
    assert.equal((await call('PUT', `/epics/${epic}`, { serves: false })).json.epics[epic], false);
    assert.equal((await call('POST', `/${id}/projects/new`, { name: 'Fresh' })).status, 201);
    assert.equal((await call('POST', `/${id}/checkins`, { value: 30 })).json.objective.currentValue, 30);
    assert.equal((await call('POST', `/${id}/checkins`, { value: 'x' })).status, 400);

    assert.equal((await call('POST', '/briefings', { agentId: 'gone', idea: 'A goal about signups doubling' })).status, 400);
    const brief = await call('POST', '/briefings', { agentId: 'agent-1', idea: 'A goal about signups doubling' });
    assert.equal(brief.status, 201);
    const bid = brief.json.briefing.id as string;
    assert.equal(brief.json.briefing.status, 'researching');
    assert.equal((await call('POST', `/briefings/${bid}/continue`)).json.briefing.status, 'asking');
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 'm', questions: [{ id: 'o', topic: 'outcome', text: 'What is true when this is reached?', suggested: 'Signups double' }] } })).json.status, 'answering');
    assert.equal((await call('POST', `/briefings/${bid}/answers`, { answers: { o: { delegated: true } }, writeNow: true })).json.briefing.status, 'asking');
    assert.equal((await call('POST', `/briefings/${bid}/submit`, { result: { message: 'm', sheet: { promise: 'A customer gets the fix the week they ask for it', name: 'Double signups', why: 'w', measure: 'Signups', startValue: 1, targetValue: 2 } } })).json.status, 'sheet');
    assert.equal((await call('POST', `/briefings/${bid}/commit`)).status, 201);

    const scan = await call('POST', `/${id}/reports`, { kind: 'market', agentId: 'agent-1' });
    assert.equal(scan.status, 202);
    const rid = scan.json.report.id as string;
    assert.equal((await call('POST', `/reports/${rid}/submit`, { result: { message: 'x' } })).status, 400);
    assert.equal((await call('POST', `/reports/${rid}/submit`, { result: MARKET })).json.ok, true);
    const html = await call('GET', `/reports/${rid}/html`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type') ?? '', /text\/html/);
    assert.match(html.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.match(html.text, /Routes goal/);
    assert.equal((await call('POST', `/reports/${rid}/recommend`)).json.objective.recommendations.length, 1);
    assert.equal((await call('POST', `/${id}/reports`, { kind: 'weather', agentId: 'agent-1' })).status, 400);

    assert.equal((await call('DELETE', `/${id}/projects/${pid}`)).status, 200);
    assert.equal((await call('GET', `/project/${pid}/serving`)).json.objective, null);
    assert.equal((await call('DELETE', `/${id}`)).status, 200);
    assert.equal((await call('GET', `/${id}`)).status, 404);
  } finally { server.close(); }
});

test('every entry of the server scope was walked', () => {
  covers('readiness'); // its own file: test/project-readiness.test.ts
  assert.deepEqual(Object.keys(SERVER_SCOPE).filter((k) => !walked.has(k)), []);
  assert.equal(Object.keys(SERVER_SCOPE).length, 9);
});
