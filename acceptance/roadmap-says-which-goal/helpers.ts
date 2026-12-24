/**
 * ROADMAP SAYS WHICH GOAL: what the three server acceptance tests share.
 *
 * A throwaway database, a project with epics and features, a goal it serves, and the two routes the
 * dashboard really uses: GET /api/roadmap/:projectId (the chart the roadmap draws) and
 * PUT /api/objectives/epics/:epicId (the Goal stage's "Mark no goal" / "Mark as serving").
 *
 * THE CONTRACT these tests hold the chart to (added fields, nothing renamed):
 *   chart.epics[i].serves              boolean: does this epic serve the project's goal
 *   chart.epics[i].features[j].serves  boolean: a feature serves when its epic does
 *   chart.mvp                          { total, serving }: the MVP features, and how many serve the goal
 */
import '../../server/test/helpers/isolated-db.js';
import express from 'express';
import type { AddressInfo } from 'node:net';
import db from '../../server/src/db.js';
import { installStubIO } from '../../server/test/helpers/stub-io.js';
import { createEpic, planFeature } from '../../server/src/lib/roadmap.js';
import { createObjective, attachProject } from '../../server/src/lib/objectives.ts';
import roadmapRouter from '../../server/src/routes/roadmap.ts';
import objectivesRouter from '../../server/src/routes/objectives.ts';

installStubIO();

export const GOAL_NAME = 'Cut our own delivery score by 30%, measured from outcome to accepted release';
export const GOAL_MEASURE = 'Delivery score, outcome to accepted release';

const ISO = '2026-12-01T00:00:00.000Z';
let n = 0;

export function project(name: string): string {
  const id = `rsg-proj-${++n}`;
  db.prepare(`INSERT INTO projects (id, goal_id, name, description, primary_repo, color, created_at, updated_at)
              VALUES (?,NULL,?,'','', '#fff',?,?)`).run(id, name, ISO, ISO);
  return id;
}
export const epic = (projectId: string, name: string): string => createEpic(projectId, { name }).id;
export function feature(projectId: string, name: string, opts: { epicId?: string; mvp?: boolean } = {}): string {
  const id = `rsg-feat-${++n}`;
  db.prepare(`INSERT INTO goals (id, name, description, status, project_id, mvp, created_at, updated_at) VALUES (?,?,'','active',?,?,?,?)`)
    .run(id, name, projectId, opts.mvp ? 1 : 0, ISO, ISO);
  if (opts.epicId) planFeature(id, { epicId: opts.epicId });
  return id;
}
/** A goal, served by the whole project (every epic serves it until one is marked "no goal"). */
export function serveGoal(projectId: string): { id: string; name: string; measure: string } {
  const g = createObjective({
    name: GOAL_NAME, why: 'We cannot tell which shipped work did what it was for.', measure: GOAL_MEASURE,
    unit: 'points', startValue: 100, targetValue: 70, targetDate: '2027-06-30', owner: 'Manny',
  });
  attachProject(g.id, projectId, 'all');
  return { id: g.id, name: g.name, measure: g.measure };
}

export interface ChartFeature { id: string; name: string; serves?: boolean; mvp?: boolean }
export interface ChartEpic { id: string; name: string; serves?: boolean; features: ChartFeature[] }
export interface Chart {
  goal?: { id: string; name: string; measure: string } | null;
  mvp?: { total: number; serving: number };
  epics: ChartEpic[];
  unassigned: ChartFeature[];
}

/** The dashboard's two routes, on a real HTTP server over the throwaway database. */
export async function withApp<T>(run: (api: { chart: (projectId: string) => Promise<Chart>; markEpic: (epicId: string, serves: boolean) => Promise<void> }) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use('/api/roadmap', roadmapRouter);
  app.use('/api/objectives', objectivesRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    return await run({
      chart: async (projectId) => {
        const res = await fetch(`${base}/api/roadmap/${projectId}`);
        if (res.status !== 200) throw new Error(`GET /api/roadmap/${projectId} answered ${res.status}`);
        return await res.json() as Chart;
      },
      markEpic: async (epicId, serves) => {
        const res = await fetch(`${base}/api/objectives/epics/${epicId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serves }) });
        if (res.status !== 200) throw new Error(`PUT /api/objectives/epics/${epicId} answered ${res.status}`);
      },
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
}
export const epicNamed = (c: Chart, name: string): ChartEpic => {
  const e = c.epics.find((x) => x.name === name);
  if (!e) throw new Error(`the chart has no epic "${name}"`);
  return e;
};
