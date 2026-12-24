/**
 * MEASURE CHECK-IN AFTER A RELEASE: what the three acceptance tests share.
 *
 * A throwaway database, a project with epics and features, a goal it serves, and the routes the
 * dashboard really uses, on a real HTTP server:
 *   POST /api/projects/:id/changelog           an entry for a feature that was delivered ({ title, goalId })
 *   POST /api/projects/:id/changelog/release   cut a release ({ version })
 *   GET  /api/needs-you                        everything waiting on the person
 *   POST /api/objectives/:id/checkins          a typed check-in ({ value })
 *   GET  /api/objectives/:id                   the goal page (measure.now, measure.checkins)
 *   GET  /api/objectives/project/:id/serving   what the project area reads for its stages
 *
 * THE CONTRACT these tests hold the work to:
 *   - a 'measure-checkin' / 'measure-flat' item of GET /api/needs-you carries objectiveId = the goal's id
 *     (its key keeps the shape objective:<goal id>:checkin:<release> / objective:<goal id>:flat:<check-in id>)
 *   - only a release with at least one changelog entry tied to a feature that serves the goal counts
 *   - cutting such a release runs the goal's measure command (when it has one) and stores the check-in
 *
 * The clock is the test's own (Date only), so every release and check-in has its own minute: no sleeps.
 */
import '../../server/test/helpers/isolated-db.js';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import db from '../../server/src/db.js';
import { installStubIO } from '../../server/test/helpers/stub-io.js';
import { createEpic, planFeature } from '../../server/src/lib/roadmap.js';
import { createObjective } from '../../server/src/lib/objectives.ts';
import projectsRouter from '../../server/src/routes/projects.ts';
import objectivesRouter from '../../server/src/routes/objectives.ts';
import needsYouRouter from '../../server/src/routes/needs-you.ts';

installStubIO();

export const MEASURE = 'Delivery score';
const ISO = '2026-12-01T00:00:00.000Z';
let n = 0;

/** The test's own clock: starts on 2026-12-10 09:00 UTC; `next()` moves it one minute on. */
export function clock(t: TestContext): { next: () => void } {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-10T09:00:00.000Z') });
  return { next: () => t.mock.timers.tick(60_000) };
}

export function project(name: string): string {
  const id = `mcr-proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'','', '#fff',?,?)`).run(id, name, ISO, ISO);
  return id;
}
export const epic = (projectId: string, name: string): string => createEpic(projectId, { name }).id;
export function feature(projectId: string, name: string, epicId: string): string {
  const id = `mcr-feat-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, project_id, created_at, updated_at) VALUES (?,?,'','active',?,?,?)`)
    .run(id, name, projectId, ISO, ISO);
  planFeature(id, { epicId });
  return id;
}
/** Goal G: active, measure 'Delivery score', start 100, target 70. */
export function goal(extra: Record<string, unknown> = {}): string {
  return createObjective({
    name: `Cut our own delivery score by 30% (${++n})`, why: 'We cannot tell which shipped work did what it was for.', measure: MEASURE,
    unit: 'points', startValue: 100, targetValue: 70, targetDate: '2027-06-30', owner: 'Manny', ...extra,
  }).id;
}

export interface Need { key: string; kind: string; title: string; what: string; objectiveId?: string; projectId: string; goalId: string }
export interface CheckIn { id: string; value: number; source: string; release: string; at: string }
export interface Api {
  /** Attach the project to the goal: 'all', or the ids of the epics that serve it. */
  attach: (goalId: string, projectId: string, epicIds: 'all' | string[]) => Promise<void>;
  markEpic: (epicId: string, serves: boolean) => Promise<void>;
  /** A feature was delivered (its changelog entry), then the release is cut. Answers the release route's reply. */
  release: (projectId: string, version: string, featureId: string, title: string) => Promise<{ status: number; shipped?: number }>;
  needs: () => Promise<Need[]>;
  /** The goal's measure items in Needs you, found by their key (objective:<goal id>:…). */
  needsOf: (goalId: string) => Promise<Need[]>;
  checkIn: (goalId: string, value: number) => Promise<void>;
  measure: (goalId: string) => Promise<{ now: number | null; checkins: CheckIn[] }>;
  serving: (projectId: string) => Promise<unknown>;
}

export async function withApp<T>(run: (api: Api) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use('/api/projects', projectsRouter);
  app.use('/api/objectives', objectivesRouter);
  app.use('/api/needs-you', needsYouRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ok = async (method: string, path: string, body?: unknown, status = 200) => {
    const res = await send(method, path, body);
    if (res.status !== status) throw new Error(`${method} /api${path} answered ${res.status}: ${await res.text()}`);
    return res.json();
  };
  const needs = async () => await ok('GET', '/needs-you') as Need[];
  try {
    return await run({
      attach: async (goalId, projectId, epicIds) => { await ok('POST', `/objectives/${goalId}/projects`, epicIds === 'all' ? { projectId } : { projectId, epicIds }); },
      markEpic: async (epicId, serves) => { await ok('PUT', `/objectives/epics/${epicId}`, { serves }); },
      release: async (projectId, version, featureId, title) => {
        await ok('POST', `/projects/${projectId}/changelog`, { kind: 'added', title, goalId: featureId }, 201);
        const res = await send('POST', `/projects/${projectId}/changelog/release`, { version });
        const body = await res.json() as { shipped?: number };
        return { status: res.status, shipped: body.shipped };
      },
      needs,
      needsOf: async (goalId) => (await needs()).filter((i) => i.key.startsWith(`objective:${goalId}:`)),
      checkIn: async (goalId, value) => { await ok('POST', `/objectives/${goalId}/checkins`, { value }); },
      measure: async (goalId) => {
        const page = await ok('GET', `/objectives/${goalId}`) as { measure: { now: number | null; checkins: CheckIn[] } };
        return { now: page.measure.now, checkins: page.measure.checkins };
      },
      serving: async (projectId) => await ok('GET', `/objectives/project/${projectId}/serving`),
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

/** Let work started by a request finish: turns of the event loop, never a sleep. Stops early once `done()` is true. */
export async function settle(done: () => boolean | Promise<boolean> = () => false, turns = 200): Promise<void> {
  for (let i = 0; i < turns; i++) {
    if (await done()) return;
    await new Promise((r) => setImmediate(r));
  }
}
