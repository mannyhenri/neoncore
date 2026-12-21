/**
 * PROJECT SETUP: ONE READINESS LIST — every setting a project is given once, in one place, with
 * whether it is ready and which stage a missing one blocks.
 *
 * The settings themselves live where they always did (the projects row, the check settings, the QA
 * targets, the tester settings, the delivery profile, the design system, the mail intake settings);
 * this file only READS them, through the lib functions that own them, and never writes.
 *
 * READINESS_ITEMS is the one list: the API answer, the Setup page and the test are all driven off
 * it, so a setting added here appears everywhere and is covered by the test.
 *
 * Not in the list, on purpose: switches that are valid either way (the epic QA gate, auto-publish of
 * the docs, default autonomy, same-engine auto-lock, the standing preview), tuning with a working
 * default (suite timeout, ignore paths), and content rather than settings (vision, architecture,
 * the smoke list).
 */
import db from '../db.js';
import './roadmap.js';   // its migrations add projects.qa_command
import { agentIdsForRepo } from './resolve-agent.js';
import { projectRepos } from './design-system-publish.js';
import { checkSettings } from './project-checks.js';
import { listTargets } from './qa/store.js';
import { getSetup } from './qa/target-setup.js';
import { getDesignSystem } from './design-system.js';
import { getTesterProject } from './tester/store.js';
import { buildsAnything } from './tester/build-settings.js';
import { deliveryProfile } from './delivery-profile.js';
import { getMailSettings, liveProjects, mailStatus } from './mail/intake.js';
import { findProject } from './mail/subject.js';
import { planSyncStatus } from './plan-sync.js';

export const READINESS_STAGES = ['goal', 'plan', 'design', 'build', 'prove', 'testers', 'release', 'measure'] as const;
export type ReadinessStage = (typeof READINESS_STAGES)[number];

export interface ReadinessCheck { ready: boolean; detail: string }
export interface ReadinessItem {
  key: string;
  label: string;
  /** The stage that cannot be done properly while this is missing. */
  blocks: ReadinessStage;
  /** What to do about it, in one line. */
  hint: string;
  check: (projectId: string) => ReadinessCheck;
}
export interface ReadinessRow { key: string; label: string; ready: boolean; detail: string; blocks: ReadinessStage; hint: string }
export interface ProjectReadiness { projectId: string; items: ReadinessRow[]; ready: number; total: number }

export class ReadinessError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

type Row = Record<string, unknown>;
const projectRow = (projectId: string) => db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Row | undefined;
const yes = (detail: string): ReadinessCheck => ({ ready: true, detail });
const no = (detail: string): ReadinessCheck => ({ ready: false, detail });
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const short = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

/** The cartridges sitting in the project's repos that can be typed into (any status but offline). */
function connectedCartridges(projectId: string): string[] {
  const ids = [...new Set(projectRepos(projectId).flatMap(agentIdsForRepo))];
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT name, status FROM agents WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC`).all(...ids) as { name: string; status: string }[];
  return rows.filter((r) => r.status !== 'offline').map((r) => r.name);
}

export const READINESS_ITEMS: ReadinessItem[] = [
  {
    key: 'repos', label: 'Repos', blocks: 'plan',
    hint: 'Pick the repos this project owns, and which one is its main repo',
    check: (id) => {
      const repos = projectRepos(id);
      if (!repos.length) return no('No repo yet');
      if (!String(projectRow(id)?.primary_repo ?? '').trim()) return no(`${count(repos.length, 'repo')}, but none is the main repo`);
      return yes(`${count(repos.length, 'repo')}: ${repos.map(baseName).join(', ')}`);
    },
  },
  {
    key: 'cartridge', label: 'Cartridge', blocks: 'build',
    hint: 'Open a cartridge in one of the project\'s repos',
    check: (id) => {
      if (!projectRepos(id).length) return no('No repo to open a cartridge in');
      const names = connectedCartridges(id);
      return names.length ? yes(`${count(names.length, 'cartridge')} connected: ${names.join(', ')}`) : no('No connected cartridge in any of its repos');
    },
  },
  {
    key: 'test-commands', label: 'Test commands', blocks: 'prove',
    hint: 'Give each repo the command that runs its tests (Checks)',
    check: (id) => {
      const repos = Object.entries(checkSettings(id).repos);
      if (!repos.length) return no('No repo has a test command');
      const owned = projectRepos(id).length;
      return yes(`${repos.length} of ${count(Math.max(owned, repos.length), 'repo')}: ${repos.map(([repo, c]) => `${baseName(repo)} → ${short(c.testCommand, 60)}`).join(' · ')}`);
    },
  },
  {
    key: 'qa-command', label: 'QA command', blocks: 'prove',
    hint: 'Set the command that proves an epic as a whole (the phase gate)',
    check: (id) => {
      const command = String(projectRow(id)?.qa_command ?? '').trim();
      return command ? yes(short(command)) : no('No QA command');
    },
  },
  {
    key: 'qa-target', label: 'QA target', blocks: 'prove',
    hint: 'Give QA the address of the running app (QA → Targets), or let a cartridge find it',
    check: (id) => {
      const targets = listTargets().filter((t) => t.projectId === id);
      if (targets.length) return yes(targets.map((t) => `${t.name} — ${t.baseUrl}`).join(' · '));
      const setup = getSetup(id);
      const why = setup?.status === 'asking' ? 'a cartridge has been asked to find the app' : setup?.reason || '';
      return no(why ? `No QA target — ${why}` : 'No QA target');
    },
  },
  {
    key: 'design-system', label: 'Design system', blocks: 'design',
    hint: 'Select a direction and finalize it (Design system)',
    check: (id) => {
      const ds = getDesignSystem(id);
      if (ds?.system) return yes(`${ds.system.name || 'Finalized'}, version ${ds.system.version}${ds.published ? ` — published to ${count(ds.published.repos.length, 'repo')}` : ' — not published to the repos yet'}`);
      if (ds?.selected) return no('A direction is selected but not finalized');
      return no(ds?.rounds.length ? `${count(ds.rounds.length, 'round')} explored, no direction selected` : 'No design system yet');
    },
  },
  {
    key: 'tester-access', label: 'Tester access', blocks: 'testers',
    hint: 'Turn testing on for the project (Testers → Setup)',
    check: (id) => {
      const t = getTesterProject(id);
      if (!t) return no('Testing is not turned on');
      if (t.revokedAt) return no('The project key was revoked — turn testing on again');
      return yes(t.appUrl ? `On — the app is at ${t.appUrl}` : 'On');
    },
  },
  {
    key: 'preview-recipe', label: 'Preview recipe', blocks: 'testers',
    hint: 'Say how to start the app for a preview: its command, folder and landing page (Testers → Setup)',
    check: (id) => {
      const recipe = getTesterProject(id)?.recipe;
      if (!recipe) return no('Testing is not turned on, so there is no recipe');
      return recipe.command ? yes(`${short(recipe.command, 60)}${recipe.dir ? ` in ${recipe.dir}` : ''}, opens ${recipe.path}`) : no('No preview command');
    },
  },
  {
    key: 'tester-builds', label: 'Tester builds', blocks: 'testers',
    hint: 'Choose what the hub builds for testers: desktop, Android, iOS or a simulator (Testers → Setup)',
    check: (id) => {
      const b = getTesterProject(id)?.builds;
      if (!b) return no('Testing is not turned on, so nothing is built for testers');
      if (!buildsAnything(b)) return no('Nothing is built for testers');
      const kinds = [
        b.desktop.enabled && (b.desktop.mac || b.desktop.windows) ? 'desktop' : '', b.android.enabled && b.android.command ? 'Android' : '',
        b.ios.enabled && b.ios.command ? 'iOS' : '', b.sims.ios && b.sims.iosCommand ? 'iOS simulator' : '',
      ].filter(Boolean);
      return yes(kinds.join(', '));
    },
  },
  {
    key: 'run-profile', label: 'Run command', blocks: 'testers',
    hint: 'Say how the app is started so a test build can be checked while running (Delivery → Run)',
    check: (id) => {
      const run = deliveryProfile(id).run;
      return run ? yes(`${short(run.startCommand, 60)}${run.readinessUrl ? `, up when ${run.readinessUrl} answers` : ''}`) : no('No start command');
    },
  },
  {
    key: 'build-targets', label: 'Build targets', blocks: 'testers',
    hint: 'Add a build target per platform: its command and the files it produces (Delivery → Build)',
    check: (id) => {
      const build = deliveryProfile(id).build;
      return build.length ? yes(`${count(build.length, 'target')}: ${build.map((t) => t.name).join(', ')}`) : no('No build target');
    },
  },
  {
    key: 'delivery-channel', label: 'Delivery channel', blocks: 'release',
    hint: 'Say where a build goes: a URL, a folder of artifacts, or a published payload (Delivery → Channel)',
    check: (id) => {
      const ch = deliveryProfile(id).channel;
      if (ch.kind === 'url') return yes(`Deployed at ${ch.url}`);
      if (ch.kind === 'artifact') return yes(`Artifacts collected in ${ch.folder}`);
      if (ch.kind === 'payload') return yes(`Payload served at ${ch.baseUrl}`);
      return no('No channel');
    },
  },
  {
    key: 'mail-name', label: 'Mail intake name', blocks: 'measure',
    hint: 'Turn the mailbox on and give the project a name a subject can use (Settings → Mail)',
    check: (id) => {
      const settings = getMailSettings();
      if (!settings.enabled || !settings.address) return no('The mailbox is not turned on');
      if (!mailStatus().passwordSet) return no(`The mailbox password is not set on the server (environment variable ${settings.passwordEnv})`);
      const row = projectRow(id);
      const name = String(row?.name ?? '');
      const aliases = Object.entries(settings.aliases).filter(([, pid]) => pid === id).map(([alias]) => alias);
      // Asked exactly as the intake asks: would a subject naming this project land here?
      const names = [name, ...aliases].filter((typed) => { const hit = findProject(typed, liveProjects(), settings.aliases); return 'project' in hit && hit.project.id === id; });
      if (!names.length) return no(String(row?.archived_at ?? '') ? 'The project is archived, so mail is not filed to it' : `A subject naming "${name}" does not reach this project — give it another name for mail`);
      return yes(`Mail to ${settings.address} with the subject "${names[0]}: Bug: …"${names.length > 1 ? ` (also: ${names.slice(1).join(', ')})` : ''}`);
    },
  },
  {
    key: 'plan-sync', label: 'Plan sync', blocks: 'plan',
    hint: 'Keep the plan in the repo: switch it on, and give the project a main repo',
    check: (id) => {
      const row = projectRow(id) ?? {};
      const s = planSyncStatus(row);
      if (!s.enabled) return no('Switched off');
      if (!String(row.primary_repo ?? '').trim()) return no('On, but there is no main repo to keep the plan in');
      if (s.error) return no(`Last sync failed: ${short(s.error, 200)}`);
      return yes(s.syncedAt ? `Kept in ${s.dir}/, last synced ${s.syncedAt}` : `Kept in ${s.dir}/, first sync pending`);
    },
  },
];

/** The whole list for one project. Throws ReadinessError (404) when there is no such project. */
export function projectReadiness(projectId: string): ProjectReadiness {
  if (!projectId || !projectRow(projectId)) throw new ReadinessError('Project not found', 404);
  const items: ReadinessRow[] = READINESS_ITEMS.map((item) => {
    let result: ReadinessCheck;
    // One setting that cannot be read is reported as that item's problem, not as the page's.
    try { result = item.check(projectId); } catch (err) { result = no(`Could not be read: ${err instanceof Error ? err.message : String(err)}`); }
    return { key: item.key, label: item.label, ready: result.ready, detail: result.detail, blocks: item.blocks, hint: item.hint };
  });
  return { projectId, items, ready: items.filter((i) => i.ready).length, total: items.length };
}
