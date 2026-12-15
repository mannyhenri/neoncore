/**
 * WHERE EACH PROJECT'S TARGET STANDS.
 *
 * Nobody types a target: when a project has repos, a cartridge of one of them is asked where its
 * app runs and how it starts, and the answer becomes the target (server lib/qa/target-setup.ts).
 * This lists the projects that do not have theirs yet, in the words of QA_SETUP_STATUSES — and
 * says nothing at all once every project has one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { qaApi as defaultApi, type QaApi } from '../../lib/qaApi';
import type { QaSetupStatus, QaTargetSetup } from './types';
import { BTN_GHOST, CARD } from './ui';

/** What each status means to a person. One entry per status: the test reads this record. */
export const SETUP_COPY: Record<QaSetupStatus, (s: QaTargetSetup) => string> = {
  waiting: (s) => s.reason || 'Waiting for a cartridge of this project to be open.',
  asking: (s) => (s.queued
    ? 'Its cartridge is busy — the question is next in line.'
    : 'A cartridge is reading the repo to find where the app runs…'),
  done: () => 'Target found.',
  none: (s) => `Nothing to open in a browser: ${s.reason || 'no web app in its repos'}`,
  failed: (s) => `Could not find it: ${s.reason || 'the cartridge did not answer'}`,
};

const TONE: Record<QaSetupStatus, string> = {
  waiting: 'bg-gray-500', asking: 'bg-neon-400 animate-pulse', done: 'bg-emerald-400', none: 'bg-gray-500', failed: 'bg-ember-500',
};
/** The statuses a person can do something about. */
const CAN_ASK: readonly QaSetupStatus[] = ['none', 'failed'];

export function TargetSetups({ api = defaultApi, pollMs = 10_000, onTarget }: {
  api?: QaApi;
  /** 0 = read once. */
  pollMs?: number;
  /** A project got its target since the last read. */
  onTarget?: () => void;
}) {
  const [rows, setRows] = useState<QaTargetSetup[]>([]);
  const [busy, setBusy] = useState('');
  const done = useRef<number | null>(null);

  const take = useCallback((next: QaTargetSetup[]) => {
    const n = next.filter((r) => r.status === 'done').length;
    if (done.current !== null && n > done.current) onTarget?.();
    done.current = n;
    setRows(next);
  }, [onTarget]);

  // A page whose server has no such route (an older one, a demo) simply shows nothing.
  const load = useCallback(async () => { try { take(await api.targetSetups()); } catch { /* nothing to show */ } }, [api, take]);
  useEffect(() => { void load(); }, [load]);

  const open = rows.filter((r) => r.status !== 'done');
  const moving = open.some((r) => r.status === 'asking' || r.status === 'waiting');
  useEffect(() => {
    if (!pollMs || !moving) return;
    const t = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(t);
  }, [pollMs, moving, load]);

  const ask = async (projectId: string) => {
    setBusy(projectId);
    try { take(await api.findTargets(projectId)); } catch { /* the row keeps its reason */ } finally { setBusy(''); }
  };

  if (open.length === 0) return null;
  return (
    <section data-qa-setups aria-label="Targets being found" className={`${CARD} space-y-2`}>
      <div className="text-[12px] font-semibold uppercase tracking-wider text-gray-400">Finding where each project’s app runs</div>
      <ul className="space-y-1.5">
        {open.map((r) => (
          <li key={r.projectId} data-qa-setup={r.projectId} data-status={r.status} className="flex items-center gap-2.5 text-[13px]">
            <span className={`w-[7px] h-[7px] rounded-full shrink-0 ${TONE[r.status]}`} aria-hidden="true" />
            <span className="font-semibold text-gray-100 whitespace-nowrap">{r.projectName}</span>
            <span className="text-gray-400 min-w-0 break-words">{SETUP_COPY[r.status](r)}</span>
            <span className="flex-1" />
            {CAN_ASK.includes(r.status) && (
              <button data-qa-setup-ask className={`${BTN_GHOST} h-8 px-3 text-[12px] shrink-0`} disabled={busy === r.projectId} onClick={() => void ask(r.projectId)}>Ask again</button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
