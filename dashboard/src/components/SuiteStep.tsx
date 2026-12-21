import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { suiteAction, type SuiteAction } from '../lib/suiteApi';

/**
 * THE SUITE STEP — the step the server runs itself (server lib/suite-step.ts): the project's test
 * command, in each repo of the run, with no prompt and no cartridge. Everything the dashboard says
 * about one lives here: the words behind a `[[FULL_SUITE|…]]` marker, the settings panel, what is
 * happening while it runs, what happened per repo, and the choice when a red suite waits for you.
 */

type Config = Record<string, unknown>;

/**
 * A prompt can carry `[[FULL_SUITE|run the full suite]]` — the server swaps the marker for the
 * right instruction when a suite step covers it (server lib/suite-wording.ts). Read-only views
 * show the words inside; only the editing textarea keeps the raw marker.
 */
export function suiteWords(text: string | undefined | null): string {
  return (text ?? '').replace(/\[\[FULL_SUITE\|([\s\S]*?)\]\]/g, '$1');
}

/** Every per-repo outcome the server reports (SuiteRepoResult.outcome). */
export const SUITE_OUTCOMES = ['ran', 'reused', 'unchanged', 'skipped', 'unreachable'] as const;
export type SuiteOutcomeKind = (typeof SUITE_OUTCOMES)[number];

export interface SuiteRepo {
  home: string;
  command: string;
  mode: 'delta' | 'full' | 'none';
  outcome: SuiteOutcomeKind;
  passed: boolean;
  timedOut: boolean;
  exitCode: number | null;
  durationMs: number;
  /** When the earlier passing run a reused result stands on happened, if the record says. */
  reusedAt?: string;
  /** The repo's security checks the server ran with the suite (a secrets scan, a dependency audit). */
  security: SuiteSecurity[];
}

export interface SuiteSecurity {
  label: string;
  command: string;
  outcome: 'ran' | 'reused' | 'unchanged';
  passed: boolean;
  timedOut: boolean;
  durationMs: number;
}

/** What the server did for one security check, in the words the repo's own line uses. */
export function securityLine(c: SuiteSecurity): string {
  if (c.outcome === 'reused') return 'passed earlier on the same code, so it was not run again';
  if (c.outcome === 'unchanged') return 'not run again — nothing changed since it last failed';
  return `${c.passed ? 'passed' : c.timedOut ? 'timed out' : 'failed'} in ${seconds(c.durationMs)}`;
}

const seconds = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);
const clock = (iso: string | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
};

/** One repo's outcome in plain words. */
export function outcomeLine(r: SuiteRepo): string {
  switch (r.outcome) {
    case 'reused': {
      const at = clock(r.reusedAt);
      return `reused — same code as ${at ? `the run at ${at}` : 'an earlier run that passed'}, so it was not run again`;
    }
    case 'unchanged': return 'not run again — nothing changed since it last failed';
    case 'skipped': return 'skipped — this repo has no test command';
    case 'unreachable': return 'could not be reached, so nothing ran';
    default: return `${r.passed ? 'passed' : r.timedOut ? 'timed out' : 'failed'} in ${seconds(r.durationMs)}`;
  }
}

/** "4.2s" / "1m 5s" as the server writes them. */
function parseSeconds(s: string): number {
  const m = /^(?:(\d+)m )?([\d.]+)s$/.exec(s.trim());
  return m ? Math.round((Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000) : 0;
}

/** The "Security · <check>: <verdict> — ran: <command>" lines of one repo's block (server suiteText). */
function securityFromText(lines: string[]): SuiteSecurity[] {
  const out: SuiteSecurity[] = [];
  for (const l of lines) {
    const m = /^Security · (.+?): (PASSED|FAILED|TIMED OUT)(.*?) — ran: (.*)$/.exec(l);
    if (!m) continue;
    const took = / in (.+)$/.exec(m[3]);
    out.push({
      label: m[1], command: m[4], passed: m[2] === 'PASSED', timedOut: m[2] === 'TIMED OUT',
      outcome: /already passed/.test(m[3]) ? 'reused' : /nothing has changed/.test(m[3]) ? 'unchanged' : 'ran',
      durationMs: took ? parseSeconds(took[1]) : 0,
    });
  }
  return out;
}

/** The per-repo blocks of the step's result text (server suiteText) — for a step with no record. */
function reposFromText(text: string): SuiteRepo[] {
  const repos: SuiteRepo[] = [];
  const blocks = text.split(/^── /m).slice(1);
  for (const block of blocks) {
    const lines = block.split('\n');
    const home = lines[0].replace(/\s+\(in .*\)\s*$/, '').trim();
    const commandLine = lines.find((l) => l.startsWith('$ '));
    const delta = commandLine ? /\s{3}\(delta against [^)]*\)\s*$/.exec(commandLine) : null;
    const command = commandLine ? commandLine.slice(2, delta ? delta.index : undefined).trim() : '';
    const r: SuiteRepo = { home, command, mode: commandLine ? (delta ? 'delta' : 'full') : 'none', outcome: 'ran', passed: false, timedOut: false, exitCode: null, durationMs: 0, security: securityFromText(lines) };
    const ran = lines.map((l) => /^(PASSED|TIMED OUT|FAILED(?: \(exit ([^)]*)\))?) in (.+?)\.$/.exec(l)).find(Boolean);
    if (lines.some((l) => l.startsWith('No test command is set'))) r.outcome = 'skipped';
    else if (lines.some((l) => l.startsWith('PASSED — already passed'))) { r.outcome = 'reused'; r.passed = true; }
    else if (lines.some((l) => l.startsWith('FAILED — nothing has changed since'))) r.outcome = 'unchanged';
    else if (ran) {
      r.passed = ran[1] === 'PASSED';
      r.timedOut = ran[1] === 'TIMED OUT';
      r.exitCode = ran[2] !== undefined && /^-?\d+$/.test(ran[2]) ? Number(ran[2]) : r.passed ? 0 : null;
      r.durationMs = parseSeconds(ran[3]);
    } else r.outcome = 'unreachable';
    repos.push(r);
  }
  return repos;
}

/** What the suite did per repo: the step's `_suite` record when it has one, else its result text. */
export function suiteRepos(config: Config, result: string | undefined | null): SuiteRepo[] {
  const record = config._suite as { repos?: (Partial<Omit<SuiteRepo, 'security'>> & { security?: unknown })[] } | undefined;
  if (Array.isArray(record?.repos)) {
    return record.repos.map((r) => ({
      home: String(r.home ?? ''), command: String(r.command ?? ''),
      mode: r.mode === 'delta' || r.mode === 'full' ? r.mode : 'none',
      outcome: (SUITE_OUTCOMES as readonly string[]).includes(String(r.outcome)) ? r.outcome as SuiteOutcomeKind : 'ran',
      passed: r.passed === true, timedOut: r.timedOut === true,
      exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
      durationMs: Number(r.durationMs) || 0,
      reusedAt: typeof r.reusedAt === 'string' ? r.reusedAt : undefined,
      security: (Array.isArray(r.security) ? r.security as Record<string, unknown>[] : []).map((c) => ({
        label: String(c.label || c.check || 'Security check'), command: String(c.command ?? ''),
        outcome: c.outcome === 'reused' || c.outcome === 'unchanged' ? c.outcome : 'ran',
        passed: c.passed === true, timedOut: c.timedOut === true, durationMs: Number(c.durationMs) || 0,
      })),
    }));
  }
  return reposFromText(result ?? '');
}

/** True for a step whose result is a suite's: it has the record, or the server's own first lines. */
export function isSuiteResult(config: Config, result: string | undefined | null): boolean {
  return !!config._suite || /Suite run by the NeonCore server/.test(result ?? '');
}

const TONE: Record<'good' | 'bad' | 'quiet', string> = {
  good: 'text-emerald-300',
  bad: 'text-red-300',
  quiet: 'text-gray-400',
};
const toneOf = (r: SuiteRepo) => (r.outcome === 'skipped' ? 'quiet' : r.passed ? 'good' : 'bad');

/** A finished suite: one line per repo — what the server did there, how long, delta or full. */
export function SuiteOutcome({ config, result }: { config: Config; result: string | undefined | null }) {
  const repos = suiteRepos(config, result);
  if (repos.length === 0) return null;
  const at = clock((config._suite as { at?: string } | undefined)?.at);
  return (
    <div data-suite-outcome className="space-y-1.5 rounded-xl border border-white/[0.08] bg-gl-code px-3.5 py-3">
      <p className="font-sans text-[12px] uppercase tracking-[0.1em] text-gray-400">
        Suite — run by the server{at ? ` at ${at}` : ''}
      </p>
      <ul className="space-y-1">
        {repos.map((r, i) => (
          <li key={`${r.home}-${i}`} data-testid="suite-repo" data-outcome={r.outcome} className="text-[12px] leading-relaxed">
            <span className="font-mono text-gray-200 break-all">{r.home}</span>
            <span className="text-gray-500"> · </span>
            <span className={TONE[toneOf(r)]}>{outcomeLine(r)}</span>
            {r.mode !== 'none' && r.outcome !== 'unreachable' && (
              <span
                className="ml-1.5 text-[11px] text-neon-200 font-semibold px-1.5 py-0.5 rounded-full bg-neon-500/15"
                title={r.mode === 'delta' ? 'Only the tests the changed files touch' : 'The whole test command'}
              >
                {r.mode}
              </span>
            )}
            {r.command && <span className="block font-mono text-[11px] text-gray-500 break-all">$ {r.command}</span>}
            {r.security.map((c, j) => (
              <span key={j} data-testid="suite-security" data-passed={c.passed ? 'true' : 'false'} className="block">
                <span className="text-gray-300">{c.label}</span>
                <span className="text-gray-500"> · </span>
                <span className={TONE[c.passed ? 'good' : 'bad']}>{securityLine(c)}</span>
                {c.command && <span className="block font-mono text-[11px] text-gray-500 break-all">$ {c.command}</span>}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A suite step that is running. The server runs the command itself — the cartridge named on the
 * step is idle because it was never asked. Once the suite is green and the step stands where the
 * Work Standard Check goes, that check runs on the cartridge.
 */
export function SuiteRunning({ config, cartridge }: { config: Config; cartridge?: string }) {
  const audit = config._asAgentGate === true && typeof config._suiteGreen === 'string' && config._suiteGreen !== '';
  if (!audit && config._serverSuite !== true) return null;
  return (
    <p data-suite-running className="flex items-center gap-2 text-[12px] text-neon-200">
      <span className="w-2 h-2 rounded-full bg-neon-500 animate-pulse shrink-0" />
      {audit
        ? `Suite green — Work Standard Check running on ${cartridge || 'the cartridge'}`
        : 'The server is running the suite — no agent'}
    </p>
  );
}

interface BaseRun { running?: boolean; at?: string; verdict?: string; summary?: string; text?: string }

/** "Run on base": was the suite already red before this work? A note beside the choice, no verdict on the step. */
function BaseRunNote({ baseRun }: { baseRun: BaseRun }) {
  const [open, setOpen] = useState(false);
  if (baseRun.running) {
    return (
      <p data-testid="suite-base-run" className="flex items-center gap-2 text-[12px] text-neon-200">
        <span className="w-2 h-2 rounded-full bg-neon-500 animate-pulse shrink-0" />
        Running the suite on the base commit — the work is not touched…
      </p>
    );
  }
  const headline = baseRun.verdict === 'red' ? 'Red on base too: not caused by this work'
    : baseRun.verdict === 'green' ? 'Green on base: this work broke it'
    : 'The suite could not be run on a base commit';
  const tone = baseRun.verdict === 'red' ? 'text-emerald-300' : baseRun.verdict === 'green' ? 'text-red-300' : 'text-gray-300';
  return (
    <div data-testid="suite-base-run" className="space-y-1 rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2">
      <p className={`text-[12px] font-semibold ${tone}`}>{headline}</p>
      {baseRun.summary && <p className="text-[12px] text-gray-400">{baseRun.summary}</p>}
      {baseRun.text && (
        <>
          <button onClick={() => setOpen((v) => !v)} className="text-[12px] text-neon-400 hover:text-neon-200 font-semibold">
            {open ? 'Hide the output' : 'Show the output'}
          </button>
          {open && <pre className="max-h-48 overflow-auto text-[11px] font-mono text-gray-300 whitespace-pre-wrap break-all">{baseRun.text}</pre>}
        </>
      )}
    </div>
  );
}

const PRIMARY = 'h-9 px-3 rounded-lg text-[12px] font-semibold border border-neon-500/50 bg-neon-500/15 text-neon-100 hover:bg-neon-500/25 disabled:opacity-40';
const SECONDARY = 'h-9 px-3 rounded-lg text-[12px] font-semibold border border-white/[0.2] text-gray-200 hover:bg-white/[0.06] disabled:opacity-40';

/**
 * A red suite waiting for you (server executeSuiteStep → holdStepBlocked). The same hold as any
 * blocked step — "Fixed — run again" and "Stop the run" are its answers — plus the three things
 * only a suite can do (lib/suiteApi.ts).
 */
export function SuiteChoice({ workflowId, stepId, ask, baseRun, onDone, compact }: {
  workflowId: string;
  stepId: string;
  ask: string;
  /** The step's `_baseRun` note, when "Run on base" has been pressed. */
  baseRun?: BaseRun | null;
  onDone?: () => void;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmStop, setConfirmStop] = useState(false);
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await what();
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally { setBusy(false); }
  };
  const blocked = (action: 'continue' | 'stop') => run(() => api.resolveBlockedStep(workflowId, stepId, action, undefined));
  const suite = (action: SuiteAction) => run(() => suiteAction(workflowId, stepId, action));
  return (
    <div data-suite-choice className={`space-y-2 rounded-xl border border-ember-500/40 bg-ember-500/[0.08] ${compact ? 'px-2.5 py-2' : 'px-3.5 py-3'}`}>
      <p className="text-[13px] text-ember-300 font-semibold">Needs you: {ask || 'the suite is red'}</p>
      <p className="text-[12px] text-gray-400">
        The tests did not pass, and the run is waiting. "Fixed — run again" runs again only if the code changed.
      </p>
      {baseRun && <BaseRunNote baseRun={baseRun} />}
      <div className="flex items-center gap-1.5 flex-wrap">
        <button disabled={busy} onClick={() => blocked('continue')} title="You changed the code: run the suite again. It runs only if the code changed." className={PRIMARY}>
          Fixed — run again
        </button>
        <button disabled={busy} onClick={() => suite('back-to-work')} title="Send the red result back to the work step so the agent fixes it" className={SECONDARY}>
          Back to the work
        </button>
        <button
          disabled={busy || baseRun?.running === true}
          onClick={() => suite('run-on-base')}
          title="Run the suite on the code as it was before this work, to see whether it was already red"
          className={SECONDARY}
        >
          Run on base
        </button>
        <button disabled={busy} onClick={() => suite('run-anyway')} title="Run the suite again even though nothing changed" className={SECONDARY}>
          Run anyway
        </button>
        {confirmStop ? (
          <>
            <button
              disabled={busy}
              onClick={() => blocked('stop')}
              className="h-9 px-3 rounded-lg text-[12px] font-semibold border border-red-400/60 bg-red-500/15 text-red-200 hover:bg-red-500/25 disabled:opacity-40"
            >
              Yes, stop it
            </button>
            <button onClick={() => setConfirmStop(false)} className="h-9 px-2 text-[12px] text-gray-400 hover:text-gray-200">Keep it</button>
          </>
        ) : (
          <button disabled={busy} onClick={() => setConfirmStop(true)} title="Cancel the whole run" className={SECONDARY}>
            Stop the run
          </button>
        )}
      </div>
      {error && <p className="text-[11px] text-red-300">{error}</p>}
    </div>
  );
}

/**
 * For the surfaces that know only "this step is blocked" (the run card, the progress window): read
 * the step, and when the hold is a red suite show the suite choice instead of the generic one
 * passed as children. Any other blocked step — or a step that cannot be read — keeps the children.
 */
export function SuiteHold({ workflowId, stepId, ask, onDone, compact, children }: {
  workflowId: string;
  stepId: string;
  ask: string;
  onDone?: () => void;
  compact?: boolean;
  children: ReactNode;
}) {
  const [config, setConfig] = useState<Config | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    // Inside the chain, so a lookup that throws outright also keeps the generic choice.
    Promise.resolve().then(() => api.getWorkflowV2(workflowId))
      .then(({ steps }) => { if (live) setConfig((steps.find((s) => s.id === stepId)?.executorConfig as Config | undefined) ?? {}); })
      .catch(() => { /* keep the generic choice */ });
    return () => { live = false; };
  }, [workflowId, stepId, tick]);
  const baseRun = (config?._baseRun as BaseRun | undefined) ?? null;
  // The base run reports on the step, not on the run card: look again until it has.
  useEffect(() => {
    if (!baseRun?.running) return;
    const t = setTimeout(() => setTick((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [baseRun?.running, tick]);
  if (!config || config._serverSuite !== true || !config._blockedHold) return <>{children}</>;
  return (
    <SuiteChoice
      workflowId={workflowId}
      stepId={stepId}
      ask={ask}
      baseRun={baseRun}
      compact={compact}
      onDone={() => { setTick((n) => n + 1); onDone?.(); }}
    />
  );
}

/** The settings of a suite step in the workflow editor. */
export function SuiteConfig({ step, onUpdate, isExecuting }: {
  step: { executorConfig: Config };
  onUpdate: (patch: { executorConfig: Config }) => void;
  isExecuting: boolean;
}) {
  const fallbackGate = step.executorConfig.fallbackGate === 'standard' ? 'standard' : 'test';
  const raw = Number(step.executorConfig.maxRetries);
  const maxRetries = Number.isFinite(raw) && raw >= 0 && step.executorConfig.maxRetries !== undefined ? raw : 3;
  return (
    <>
      <div className="rounded-xl border border-neon-500/30 bg-neon-500/[0.06] px-3.5 py-3">
        <p className="text-[13px] text-gray-200">The server runs the project's test command itself — no prompt, no cartridge.</p>
        <p className="text-[13px] text-gray-400 mt-1">The command itself is set per project, in the project's check settings.</p>
      </div>

      <div>
        <label htmlFor="suite-fallback" className="block text-[13px] text-gray-400 mb-1.5">If the project has no test command</label>
        <select
          id="suite-fallback"
          value={fallbackGate}
          onChange={(e) => onUpdate({ executorConfig: { ...step.executorConfig, fallbackGate: e.target.value } })}
          disabled={isExecuting}
          className="w-full text-sm glass-input text-gray-100 rounded-[10px] px-3 py-2.5 focus:outline-none disabled:opacity-50"
        >
          <option value="test">Test check — a cartridge runs the tests</option>
          <option value="standard">Work Standard Check — a cartridge audits the work</option>
        </select>
        <p className="text-[13px] text-gray-500 mt-1">Used only when the project has no test command.</p>
      </div>

      <div>
        <label htmlFor="suite-retries" className="block text-[13px] text-gray-400 mb-1.5">Trips back to the work</label>
        <input
          id="suite-retries"
          type="number"
          min={0}
          max={5}
          value={maxRetries}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const n = parseInt(e.target.value, 10);
            onUpdate({ executorConfig: { ...step.executorConfig, maxRetries: Number.isFinite(n) && n >= 0 ? n : 0 } });
          }}
          disabled={isExecuting}
          className="w-20 text-sm glass-input text-gray-100 rounded-lg px-3 py-2 focus:outline-none disabled:opacity-50"
        />
        <p className="text-[13px] text-gray-500 mt-1">
          A red suite sends its output back to the work up to {maxRetries} time{maxRetries === 1 ? '' : 's'}. After that the run waits for you.
        </p>
      </div>
    </>
  );
}
