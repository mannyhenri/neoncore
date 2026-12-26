/**
 * REPORTING — one page for the delivery metrics: Delivery, then Quality, then Cost.
 *
 * It was the Tokens page. The Token Report is Cost now, unchanged, under the delivery score it
 * pays for. Old links to Tokens (#tokens, the header's burn readout) open this page at Cost
 * (App.tsx `focus`).
 *
 * Delivery reads ONE project's delivery score (server lib/delivery-score.ts): the one the
 * Projects view last had open, else the first. With no accepted epic there is no score to draw,
 * so it says what is missing instead: how many epics passed QA, how many a tester signed off.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DeliveryReading, Objective, Project } from '../types';
import type { ServerEntry } from '@neoncore/client';
import { api } from '../lib/api';
import { testerApi } from '../lib/testerApi';
import { readLastProject } from '../lib/projectSelection';
import { DeliveryScoreLine } from '../world/roadmap/DeliveryScoreLine';
import { TokensPage } from './TokensPage';

export type ReportingSection = 'cost';

/** A section of the page: a region named by its heading. */
function Section({ title, children, sectionRef }: { title: string; children: ReactNode; sectionRef?: React.Ref<HTMLElement> }) {
  const id = useId();
  return (
    <section ref={sectionRef} aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="font-display text-[13px] font-semibold tracking-[0.14em] uppercase text-neon-300">{title}</h2>
      {children}
    </section>
  );
}

/** A reading this page can draw (a server without the delivery score answers something else). */
const isReading = (r: unknown): r is DeliveryReading =>
  !!r && typeof r === 'object' && Array.isArray((r as DeliveryReading).epics) && Array.isArray((r as DeliveryReading).baseline?.resets);
const anyAccepted = (r: DeliveryReading) => r.epics.length > 0 || r.baseline.accepted > 0;

/** What Delivery has to say when no epic has been accepted: what is missing for one to be. */
interface Missing { passedQa: number; signedOff: number }

function DeliverySection() {
  const [project, setProject] = useState<Project | null | undefined>(undefined);
  const [reading, setReading] = useState<DeliveryReading | null>(null);
  const [missing, setMissing] = useState<Missing | null>(null);
  const [target, setTarget] = useState<Objective | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.getGoalProjects().then((list) => {
      if (!alive) return;
      const last = readLastProject();
      setProject(list.find((p) => p.id === last) ?? list[0] ?? null);
    }).catch((e) => { if (alive) { setProject(null); setError(e instanceof Error ? e.message : 'That did not work'); } });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!project) return;
    let alive = true;
    setReading(null); setMissing(null); setTarget(null);
    api.getDeliveryScore(project.id).then(async (r) => {
      if (!alive) return;
      const ok = isReading(r);
      setReading(ok ? r : null);
      setError('');
      if (ok && anyAccepted(r)) return;
      // Nothing accepted yet: count what has passed QA and what a tester signed off.
      const [chart, testers] = await Promise.all([
        api.getRoadmap(project.id).catch(() => null),
        testerApi.view(project.id).catch(() => null),
      ]);
      if (!alive) return;
      setMissing({
        passedQa: (chart?.epics ?? []).filter((e) => e.qa === 'passed').length,
        signedOff: (testers?.epicTests ?? []).filter((t) => t.tested).length,
      });
    }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : 'That did not work'); });
    // The target is the goal above the project, when it reads the delivery score.
    if (project.objectiveId) {
      api.getObjective(project.objectiveId).then((p) => { if (alive) setTarget(p.objective ?? null); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [project]);

  const reset = async () => {
    if (!project) return;
    setBusy(true);
    try { const r = await api.resetDeliveryBaseline(project.id); if (isReading(r)) setReading(r); setError(''); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(false); }
  };
  const download = async () => {
    if (!project) return;
    try {
      const text = await api.getDeliveryScoreCsv(project.id);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      a.download = `delivery-score-${reading?.from ?? ''}-to-${reading?.to ?? ''}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) { setError(e instanceof Error ? e.message : 'That did not work'); }
  };

  return (
    <Section title="Delivery">
      {project && <div className="text-[14px] text-gray-300">{project.name}</div>}
      {project === null && !error && <p className="text-[14px] text-gray-400">No project yet: the delivery score is read per project.</p>}
      {missing ? (
        <p data-delivery-missing className="text-[14px] text-gray-300">
          No accepted epic yet: {missing.passedQa} passed QA, {missing.signedOff} signed off by a tester
        </p>
      ) : reading && anyAccepted(reading) ? (
        <>
          <DeliveryScoreLine reading={reading} onReset={reset} onDownload={download} busy={busy} />
          {target && target.measureSource === 'delivery-score' && target.targetValue != null && (
            <p data-delivery-target className="text-[13px] text-gray-400">
              Target: <span className="font-mono tabular-nums text-gray-100">{target.targetValue}{target.unit ? ` ${target.unit}` : ''}</span>
              {target.targetDate ? ` by ${target.targetDate.slice(0, 10)}` : ''} — {target.name}
            </p>
          )}
        </>
      ) : null}
      {error && <p className="text-[13px] text-ember-300">{error}</p>}
    </Section>
  );
}

export function ReportingPage({ servers, focus, onFocused }: {
  servers: ServerEntry[];
  /** A section to bring into view on open (an old Tokens link opens Cost). */
  focus?: ReportingSection | null;
  onFocused?: () => void;
}) {
  const cost = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus !== 'cost' || !cost.current) return;
    cost.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    onFocused?.();
  }, [focus, onFocused]);

  return (
    <div className="space-y-8">
      <DeliverySection />
      <Section title="Quality">
        <p className="text-[14px] text-gray-400">Coming: what passed first time and what was sent back, per epic.</p>
      </Section>
      <Section title="Cost" sectionRef={cost}>
        <TokensPage servers={servers} />
      </Section>
    </div>
  );
}
