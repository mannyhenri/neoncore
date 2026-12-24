/**
 * RELEASE TO PRODUCTION, THE WAY THIS PROJECT SHIPS.
 *
 * NeonCore stopped at "merged": the Release stage stamped a version on the changelog and nothing
 * carried the work to where people use it. Every project ships differently — a web app deploys
 * from a host's CLI, a desktop app is built, signed and uploaded, a library is published — so
 * NeonCore does not guess. It asks a cartridge the person chose to READ the project and say how it
 * goes out: the project type, and up to MAX_RELEASE_OPTIONS ways to release it, each with where
 * it lands, the steps and commands, what proves it is up, how it is undone, and the credentials it
 * needs — as NAMES, never a value.
 *
 * Two requests, two audiences, as with the project import (lib/project-import.ts):
 *   · the PLAN — the cartridge explores and SUBMITS options (`neoncore_submit_release_plan`);
 *     it changes nothing and deploys nothing.
 *   · the RELEASE — the person clicks one option and names the version. That click is the "go":
 *     the option's own steps are sent to the cartridge they picked, which runs them and REPORTS
 *     (`neoncore_report_release`). A release that went out stamps the unreleased changelog entries
 *     with its version, so "live" is a deploy and not just a label. These rows are the production
 *     release events the four delivery numbers count from (lib/delivery-numbers.ts).
 *
 * The cartridge is never chosen for the person: both requests are refused without one.
 */
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import db from '../db.js';
import { getProjectCartridges } from './resolve-agent.js';
import { AUTH_CURL_HEADER, getServerBaseUrl } from './server-url.js';
import { detectBuilds } from './tester/build-detect.js';
import { cutRelease } from './project-changelog.js';
import { measureAfterRelease } from './objectives.js';

export const RELEASE_PLAN_TOOL = 'neoncore_submit_release_plan';
export const RELEASE_REPORT_TOOL = 'neoncore_report_release';
export const MAX_RELEASE_OPTIONS = 6;
const MAX_STEPS = 12;

export class ReleaseError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const RELEASE_KINDS = ['web', 'server', 'desktop', 'mobile', 'package', 'container', 'other'] as const;
export type ReleaseKind = (typeof RELEASE_KINDS)[number];
export type ReleaseRisk = 'low' | 'medium' | 'high';

export interface ReleaseOption {
  id: string;
  title: string;
  /** Where it lands: the host, store or registry. */
  where: string;
  /** Why the cartridge believes this is how it ships: the file or script it read. */
  how: string;
  kind: ReleaseKind;
  steps: string[];
  commands: string[];
  /** Credentials and accounts it needs — NAMES only. */
  needs: string[];
  /** What proves the release is up. */
  verify: string;
  /** How it is undone. */
  undo: string;
  risk: ReleaseRisk;
  recommended: boolean;
}

export type ReleasePlanStatus = 'pending' | 'ready' | 'failed' | 'superseded';
export interface ReleasePlan {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  status: ReleasePlanStatus;
  projectType: string;
  summary: string;
  evidence: string[];
  options: ReleaseOption[];
  notes: string[];
  error: string;
  createdAt: string;
  completedAt: string | null;
}

export type ReleaseStatus = 'running' | 'done' | 'failed';
export interface ProjectRelease {
  id: string;
  projectId: string;
  planId: string;
  optionId: string;
  title: string;
  where: string;
  agentId: string;
  agentName: string;
  version: string;
  status: ReleaseStatus;
  detail: string;
  url: string;
  error: string;
  /** Changelog entries that shipped in it. */
  shipped: number;
  startedAt: string;
  finishedAt: string | null;
}

/** What NeonCore sees in the repo without asking anyone — shown before the exploration, and given to it. */
export interface ReleaseSigns { version: string; desktop: boolean; android: boolean; ios: boolean; files: string[] }

const now = () => new Date().toISOString();
const json = <T,>(raw: unknown, fallback: T): T => { try { return (JSON.parse(String(raw ?? '')) as T) ?? fallback; } catch { return fallback; } };
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\r/g, '').trim().slice(0, max);
const agentName = (id: string): string => ((db.prepare('SELECT name FROM agents WHERE id = ?').get(id) as { name?: string } | undefined)?.name) ?? '';

// ── what is in the repo ─────────────────────────────────────────────────────────────────

/** Files that say where a project deploys, by their usual names. Read at the repo root only. */
const DEPLOY_FILES = [
  'vercel.json', 'netlify.toml', 'fly.toml', 'render.yaml', 'railway.json', 'wrangler.toml', 'firebase.json', 'app.yaml', 'Procfile',
  'Dockerfile', 'docker-compose.yml', 'serverless.yml', 'eas.json', 'fastlane', '.github/workflows', '.gitlab-ci.yml', 'Makefile',
  'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Gemfile',
];

export function releaseSigns(projectId: string): ReleaseSigns {
  const root = ((db.prepare('SELECT primary_repo FROM projects WHERE id = ?').get(projectId) as { primary_repo?: string } | undefined)?.primary_repo) ?? '';
  const d = detectBuilds(root && fs.existsSync(root) ? root : '');
  const files = root ? DEPLOY_FILES.filter((f) => { try { return fs.existsSync(path.join(root, f)); } catch { return false; } }) : [];
  return { version: d.version, desktop: d.tauriDir !== null, android: d.androidDir !== null, ios: d.iosDir !== null, files };
}

// ── the plan ────────────────────────────────────────────────────────────────────────────

function planRow(r: Record<string, unknown>): ReleasePlan {
  const result = json<{ projectType?: string; summary?: string; evidence?: string[]; options?: ReleaseOption[] }>(r.result, {});
  return {
    id: String(r.id), projectId: String(r.project_id), agentId: String(r.agent_id), agentName: agentName(String(r.agent_id)),
    status: String(r.status) as ReleasePlanStatus,
    projectType: result.projectType ?? '', summary: result.summary ?? '', evidence: result.evidence ?? [], options: result.options ?? [],
    notes: json<string[]>(r.notes, []), error: String(r.error ?? ''),
    createdAt: String(r.created_at), completedAt: (r.completed_at as string | null) ?? null,
  };
}

export function getPlan(id: string): ReleasePlan | null {
  const r = db.prepare('SELECT * FROM project_release_plans WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? planRow(r) : null;
}

/** The plan the Release stage shows: the newest one that was not replaced. */
export function latestPlan(projectId: string): ReleasePlan | null {
  const r = db.prepare(`SELECT * FROM project_release_plans WHERE project_id = ? AND status != 'superseded' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(projectId) as Record<string, unknown> | undefined;
  return r ? planRow(r) : null;
}

export function createPlanRow(projectId: string, agentId: string): ReleasePlan {
  const id = randomUUID();
  db.transaction(() => {
    // A new request supersedes one still outstanding, so a late answer cannot land on the new one.
    db.prepare(`UPDATE project_release_plans SET status = 'superseded', completed_at = ? WHERE project_id = ? AND status = 'pending'`).run(now(), projectId);
    db.prepare(`INSERT INTO project_release_plans (id, project_id, agent_id, status, created_at) VALUES (?, ?, ?, 'pending', ?)`).run(id, projectId, agentId, now());
  })();
  return getPlan(id)!;
}

export function setPlanPrompt(id: string, prompt: string, dispatched: boolean): void {
  db.prepare('UPDATE project_release_plans SET prompt = ?, dispatched_at = ? WHERE id = ?').run(prompt, dispatched ? now() : null, id);
}

export function planPrompt(id: string): string {
  return ((db.prepare('SELECT prompt FROM project_release_plans WHERE id = ?').get(id) as { prompt?: string } | undefined)?.prompt) || '';
}

export function failPlan(id: string, error: string): void {
  db.prepare(`UPDATE project_release_plans SET status = 'failed', error = ?, completed_at = ? WHERE id = ? AND status = 'pending'`).run(error, now(), id);
}

export function planHeader(id: string): string {
  return `[NeonCore release plan request ${id}]`;
}

export function buildReleasePlanPrompt(plan: ReleasePlan): string {
  const p = db.prepare('SELECT name, description, primary_repo FROM projects WHERE id = ?').get(plan.projectId) as { name: string; description: string; primary_repo: string };
  const repos = [...new Set([p.primary_repo, ...getProjectCartridges(plan.projectId)].filter(Boolean))];
  const signs = releaseSigns(plan.projectId);
  const seen = [
    `version ${signs.version}`,
    ...(signs.desktop ? ['a desktop app (Tauri)'] : []), ...(signs.android ? ['an Android app (Gradle)'] : []), ...(signs.ios ? ['an iOS app (Xcode)'] : []),
    ...(signs.files.length ? [`at the repo root: ${signs.files.join(', ')}`] : []),
  ];
  const url = `"\${NEONCORE_URL:-${getServerBaseUrl()}}/api/project-releases/plans/${plan.id}/submit"`;
  return [
    planHeader(plan.id),
    'You are working out how a NeonCore project is released to production. Read the project; do not change anything —',
    'no edits, no commits, no new files — and do not deploy, publish or upload anything. Your answer is a set of options',
    'a person picks from. Nothing runs until they click one.',
    '',
    `PROJECT: ${p.name}${p.description ? ` — ${p.description.replace(/\s+/g, ' ')}` : ''}`,
    `REPOS (read every one you can reach): ${repos.join(', ') || '(the repo you are in)'}`,
    `WHAT NEONCORE ALREADY SEES (check it, do not trust it): ${seen.join('; ')}`,
    '',
    'FIND OUT, from the code and its documents and not from habit:',
    '- what kind of project this is (web app, API or server, desktop app, mobile app, library or package, container, …);',
    '- where it runs in production TODAY, if anywhere: deploy configuration, CI workflows, release scripts, Makefile and',
    '  package scripts, Dockerfiles, hosting files, store or registry settings, README and docs that describe a release;',
    '- how a release is made there: the exact commands, in order, from this repo;',
    '- what proves the release is up (a health address, a version endpoint, a store or registry page);',
    '- how it is undone (a rollback command, re-deploying the previous version).',
    'If the project has never been released, say so in `summary` and propose the ways that fit what the code is.',
    '',
    `PRODUCE at most ${MAX_RELEASE_OPTIONS} options, the one you would use first, each:`,
    '  { "title": "<short, e.g. \'Vercel, production\'>", "where": "<the host, store or registry it lands on>",',
    '    "how": "<the file or script that tells you this is how it ships>", "kind": "web|server|desktop|mobile|package|container|other",',
    `    "steps": ["<plain-language step>", …], "commands": ["<exact command, run from the repo>", …] (at most ${MAX_STEPS} each),`,
    '    "needs": ["<credential or account it needs>", …], "verify": "<the command or address that proves it is up>",',
    '    "undo": "<how it is undone>", "risk": "low|medium|high", "recommended": true|false }',
    'An option is something the person could click and have run: it needs at least one step or command.',
    'CREDENTIALS ARE NAMES, never a value. Write the NAME of the environment variable or the account ("VERCEL_TOKEN",',
    '"Apple Developer account") in `needs`, and refer to it as $NAME in commands. Do not read, print or copy the value of',
    'any secret, token, key or password, from .env files or anywhere else.',
    '',
    `SUBMIT with the MCP tool \`${RELEASE_PLAN_TOOL}\`, requestId "${plan.id}", result = { "message": "<one line>", "projectType": "<what kind of project>",`,
    '  "summary": "<two or three sentences: where it runs today and how it gets there>", "evidence": ["<file you read>", …], "options": [ … ] }',
    `Fallback ONLY if that tool is unavailable: curl -s -X POST ${url} ${AUTH_CURL_HEADER} -H 'Content-Type: application/json' -d '{"result": <the result object>}'`,
    'If the submission is rejected, the reply says why — fix it and submit again.',
    '',
    'PILOT-DATA (the same information as above, machine-readable):',
    '```json',
    JSON.stringify({ requestId: plan.id, kind: 'release-plan', project: { id: plan.projectId, name: p.name, description: p.description, repos }, seen: signs, maxOptions: MAX_RELEASE_OPTIONS, kinds: RELEASE_KINDS }),
    '```',
  ].join('\n');
}

// ── credentials stay names ──────────────────────────────────────────────────────────────

const SECRETISH = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIAL|AUTH/i;

/** `NAME=value` / `name: value` → NAME. Anything else (an account, a tool) is kept as written. */
function credentialName(raw: unknown, notes: string[]): string {
  const s = text(raw, 120);
  const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*\S/);
  if (!m) return s;
  notes.push(`"${m[1]}" came with a value — only the name was kept.`);
  return m[1].toUpperCase();
}

/** A secret pasted into a command or a sentence is replaced by a reference to its name. */
function scrub(raw: unknown, max: number, notes: string[]): string {
  let hit = false;
  const out = text(raw, max)
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s$"'][^\s]*)/g, (all, name: string) => {
      if (!SECRETISH.test(name)) return all;
      hit = true; return `${name}=$${name}`;
    })
    .replace(/(--(?:token|password|api-key|apikey|secret|auth)(?:=|\s+))(?!\$)("[^"]*"|'[^']*'|\S+)/gi, (_all, flag: string) => { hit = true; return `${flag}$TOKEN`; })
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abp]|AKIA|npm)[-_][-_A-Za-z0-9]{12,}/g, () => { hit = true; return '$TOKEN'; });
  if (hit) notes.push('A credential value was written into the plan — it was replaced by its name.');
  return out;
}

function normalizeOption(raw: unknown, index: number, notes: string[]): ReleaseOption | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const title = scrub(o.title, 120, notes);
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v : []).map((x) => scrub(x, max, notes)).filter(Boolean).slice(0, MAX_STEPS);
  const steps = list(o.steps, 300);
  const commands = list(o.commands, 500);
  if (!title) { notes.push(`Option ${index + 1} has no title — dropped.`); return null; }
  if (!steps.length && !commands.length) { notes.push(`"${title}" has no step or command to run — dropped.`); return null; }
  const kind = RELEASE_KINDS.includes(o.kind as ReleaseKind) ? (o.kind as ReleaseKind) : 'other';
  const risk: ReleaseRisk = o.risk === 'low' || o.risk === 'high' ? o.risk : 'medium';
  return {
    id: '', title, where: scrub(o.where, 200, notes), how: scrub(o.how, 400, notes), kind, steps, commands,
    needs: [...new Set((Array.isArray(o.needs) ? o.needs : []).map((x) => credentialName(x, notes)).filter(Boolean))].slice(0, 12),
    verify: scrub(o.verify, 400, notes), undo: scrub(o.undo, 400, notes), risk, recommended: o.recommended === true,
  };
}

/** Where the cartridge submits. Stores the options; runs nothing. */
export function submitPlan(id: string, raw: unknown): { plan: ReleasePlan; notes: string[] } {
  const plan = getPlan(id);
  if (!plan) throw new ReleaseError('release plan request not found', 404);
  if (plan.status !== 'pending') throw new ReleaseError(`this release plan request is ${plan.status} — it is not waiting for an answer`, 409);
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const notes: string[] = [];
  const given = Array.isArray(r.options) ? r.options : [];
  if (given.length > MAX_RELEASE_OPTIONS) notes.push(`${given.length} options were sent — the first ${MAX_RELEASE_OPTIONS} were kept.`);
  const options = given.slice(0, MAX_RELEASE_OPTIONS).map((o, i) => normalizeOption(o, i, notes)).filter((o): o is ReleaseOption => o !== null);
  if (!options.length) {
    throw new ReleaseError(`a release plan needs at least one option the person could run (a title, and a step or a command)${notes.length ? ` — ${notes.join(' ')}` : ''}`, 400);
  }
  options.forEach((o, i) => { o.id = `o${i + 1}`; });
  const result = {
    projectType: scrub(r.projectType, 160, notes), summary: scrub(r.summary, 1200, notes),
    evidence: (Array.isArray(r.evidence) ? r.evidence : []).map((x) => scrub(x, 200, notes)).filter(Boolean).slice(0, 20),
    options,
  };
  const unique = [...new Set(notes)];
  db.prepare(`UPDATE project_release_plans SET status = 'ready', result = ?, notes = ?, completed_at = ? WHERE id = ?`)
    .run(JSON.stringify(result), JSON.stringify(unique), now(), id);
  return { plan: getPlan(id)!, notes: unique };
}

// ── the release ─────────────────────────────────────────────────────────────────────────

function releaseRow(r: Record<string, unknown>): ProjectRelease {
  return {
    id: String(r.id), projectId: String(r.project_id), planId: String(r.plan_id), optionId: String(r.option_id),
    title: String(r.title), where: String(r.place), agentId: String(r.agent_id), agentName: agentName(String(r.agent_id)),
    version: String(r.version), status: String(r.status) as ReleaseStatus, detail: String(r.detail ?? ''), url: String(r.url ?? ''),
    error: String(r.error ?? ''), shipped: Number(r.shipped ?? 0), startedAt: String(r.created_at), finishedAt: (r.finished_at as string | null) ?? null,
  };
}

export function getRelease(id: string): ProjectRelease | null {
  const r = db.prepare('SELECT * FROM project_releases WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? releaseRow(r) : null;
}

/** Newest first. */
export function releasesFor(projectId: string, limit = 30): ProjectRelease[] {
  return (db.prepare('SELECT * FROM project_releases WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(projectId, limit) as Record<string, unknown>[]).map(releaseRow);
}

export function releaseHeader(id: string): string {
  return `[NeonCore release ${id}]`;
}

/** The click: record the release as running, and write what the cartridge is asked to run. */
export function startRelease(projectId: string, input: { planId?: unknown; optionId?: unknown; agentId?: unknown; version?: unknown }): { release: ProjectRelease; prompt: string } {
  const agentId = text(input.agentId, 80);
  const version = text(input.version, 60);
  const plan = getPlan(text(input.planId, 80));
  if (!plan || plan.projectId !== projectId) throw new ReleaseError('release plan not found', 404);
  if (plan.status !== 'ready') throw new ReleaseError(`this release plan is not ready (${plan.status}) — there is nothing to run yet`, 409);
  if (!agentId) throw new ReleaseError('pick the cartridge that runs the release', 400);
  if (!version) throw new ReleaseError('name the release (a version like 1.4.0, or a date)', 400);
  const option = plan.options.find((o) => o.id === text(input.optionId, 20));
  if (!option) throw new ReleaseError('that release option is not in the plan', 404);
  const running = db.prepare(`SELECT version FROM project_releases WHERE project_id = ? AND status = 'running'`).get(projectId) as { version: string } | undefined;
  if (running) throw new ReleaseError(`release ${running.version} is already running — wait for it to finish`, 409);
  if (db.prepare(`SELECT 1 FROM project_releases WHERE project_id = ? AND version = ? AND status = 'done' AND option_id = ? AND plan_id = ?`).get(projectId, version, option.id, plan.id)) {
    throw new ReleaseError(`"${version}" was already released this way — name the next version`, 409);
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO project_releases (id, project_id, plan_id, option_id, title, place, option, agent_id, version, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`)
    .run(id, projectId, plan.id, option.id, option.title, option.where, JSON.stringify(option), agentId, version, now());
  const prompt = buildReleasePrompt(getRelease(id)!, option);
  return { release: getRelease(id)!, prompt };
}

export function setReleasePrompt(id: string, prompt: string, dispatched: boolean): void {
  db.prepare('UPDATE project_releases SET prompt = ?, dispatched_at = ? WHERE id = ?').run(prompt, dispatched ? now() : null, id);
}

export function buildReleasePrompt(release: ProjectRelease, option: ReleaseOption): string {
  const p = db.prepare('SELECT name, primary_repo FROM projects WHERE id = ?').get(release.projectId) as { name: string; primary_repo: string };
  const url = `"\${NEONCORE_URL:-${getServerBaseUrl()}}/api/project-releases/${release.id}/report"`;
  const numbered = (xs: string[]) => xs.map((x, i) => `  ${i + 1}. ${x}`);
  return [
    releaseHeader(release.id),
    `The owner of "${p.name}" clicked "${option.title}" and named the release ${release.version}. That click is the go-ahead for`,
    'THIS release, done THIS way — nothing else. Release what is on the main branch now; do not write features, fix code or',
    'change configuration on the way. If a step cannot be done as written, stop and report it failed: do not improvise another route.',
    '',
    `RELEASE: ${release.version}`,
    `WHERE IT LANDS: ${option.where || '(as the steps say)'}`,
    `REPO: ${p.primary_repo || '(the repo you are in)'}`,
    ...(option.steps.length ? ['STEPS:', ...numbered(option.steps)] : []),
    ...(option.commands.length ? ['COMMANDS (in order, from the repo; stop at the first one that fails):', ...numbered(option.commands)] : []),
    `IT NEEDS: ${option.needs.join(', ') || 'nothing named'}`,
    'These are NAMES. Check each is set in this environment before you start; if one is missing, do not ask for its value and do',
    'not look for it in files — report the release failed and name what is missing. Never print, echo or log the value of a',
    'secret, token, key or password.',
    `PROVE IT IS UP: ${option.verify || 'open or call what you released and confirm it answers with this version'}`,
    `IF IT IS NOT UP: ${option.undo || 'say so; do not leave a half-finished release unreported'}`,
    '',
    `REPORT with the MCP tool \`${RELEASE_REPORT_TOOL}\`, releaseId "${release.id}", status "done" or "failed",`,
    'detail = what happened in two or three sentences (for "failed": the step that failed and its real output), url = where it is live (if any).',
    'Report "done" only after the proof above passed. A release nobody reported is shown to the owner as failed.',
    `Fallback ONLY if that tool is unavailable: curl -s -X POST ${url} ${AUTH_CURL_HEADER} -H 'Content-Type: application/json' -d '{"status": "done|failed", "detail": "…", "url": "…"}'`,
  ].join('\n');
}

/** A release that never reached its cartridge, or whose cartridge went quiet. Only a running one. */
export function failRelease(id: string, error: string): void {
  db.prepare(`UPDATE project_releases SET status = 'failed', error = ?, finished_at = ? WHERE id = ? AND status = 'running'`).run(error, now(), id);
}

/** How it went, from the cartridge. A release that went out stamps the unreleased changelog entries with its version. */
export function reportRelease(id: string, input: { status?: unknown; detail?: unknown; url?: unknown }): ProjectRelease {
  const release = getRelease(id);
  if (!release) throw new ReleaseError('release not found', 404);
  if (input.status !== 'done' && input.status !== 'failed') throw new ReleaseError('status is "done" or "failed"', 400);
  if (release.status !== 'running') throw new ReleaseError(`this release already finished (${release.status})`, 409);
  const notes: string[] = [];
  const detail = scrub(input.detail, 2000, notes);
  const url = /^https?:\/\//i.test(text(input.url, 400)) ? text(input.url, 400) : '';
  if (input.status === 'failed') {
    db.prepare(`UPDATE project_releases SET status = 'failed', error = ?, detail = ?, finished_at = ? WHERE id = ?`).run(detail || 'the cartridge reported it failed', detail, now(), id);
    return getRelease(id)!;
  }
  let shipped = 0;
  // A version already cut by hand keeps its entries; the deploy is recorded all the same.
  try { shipped = cutRelease(release.projectId, release.version); } catch { shipped = 0; }
  if (shipped > 0) void measureAfterRelease(release.projectId, release.version);
  db.prepare(`UPDATE project_releases SET status = 'done', detail = ?, url = ?, shipped = ?, finished_at = ? WHERE id = ?`).run(detail, url, shipped, now(), id);
  return getRelease(id)!;
}
