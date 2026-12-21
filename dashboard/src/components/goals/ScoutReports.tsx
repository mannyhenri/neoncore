/**
 * SCOUT REPORTS — the market (long-range scan) and the competition (contacts) for a goal, written by
 * a cartridge and filed as a ship's report. Every finding carries its source, or is marked
 * Unverified; nothing here is a number NeonCore made up. The same report opens as a page that can
 * be shared (`/api/objectives/reports/<id>/html`); a new scan is kept beside the old ones.
 */
import { useState } from 'react';
import type { Agent, ObjectivePage, ScoutContact, ScoutFinding, ScoutKind, ScoutReport } from '../../types';
import { api } from '../../lib/api';
import { goalsHash } from '../../lib/goalsSelection';
import { plannerCandidates } from '../../lib/goalPilot';
import { AiWorkingBar } from '../SectionTitle';
import { CartridgePicker, GoalsStage, SendElsewhere, card, errText, label, primaryBtn, quietBtn, smallBtn } from './GoalsShell';
import { formatDay, goalsCaptainAnim } from './goalsModel';

export const SCOUT_LABEL: Record<ScoutKind, { button: string; tab: string; working: string }> = {
  market: { button: 'Research the market', tab: 'Long-range scan · market', working: 'The scout is scanning the market' },
  competition: { button: 'Research the competition', tab: 'Contacts · competition', working: 'The scout is reading the competition' },
};
export const reportPageUrl = (id: string) => `/api/objectives/reports/${encodeURIComponent(id)}/html`;
/** The goal brief: the sheet, the measure, how it was agreed and both scout reports, as one page to send. */
export const goalBriefUrl = (goalId: string, download = false) => `/api/objectives/${encodeURIComponent(goalId)}/brief${download ? '?download=1' : ''}`;

/** The two research buttons, on the goal page and in the goal briefing. */
export function ScoutButtons({ target, agents, onStarted, compact = false }: {
  target: { objectiveId: string } | { briefingId: string }; agents: Agent[]; onStarted: (r: ScoutReport) => void; compact?: boolean;
}) {
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState<ScoutKind | null>(null);
  const [err, setErr] = useState('');
  const scout = agentId && agents.some((a) => a.id === agentId) ? agentId : agents[0]?.id ?? '';
  const send = (kind: ScoutKind) => {
    setBusy(kind); setErr('');
    api.startScoutReport(target, kind, scout).then((r) => onStarted(r.report)).catch((e) => setErr(errText(e))).finally(() => setBusy(null));
  };
  return (
    <div data-scout-buttons className="flex items-center gap-2 flex-wrap">
      {(['market', 'competition'] as const).map((kind) => (
        <button key={kind} type="button" data-scout={kind} className={compact ? smallBtn : quietBtn} disabled={!scout || busy !== null} onClick={() => send(kind)}>
          {busy === kind ? 'Sending the scout' : SCOUT_LABEL[kind].button}
        </button>
      ))}
      <CartridgePicker agents={agents} value={scout} onChange={setAgentId} role="Scout" />
      {err && <span role="alert" className="text-[12px] text-ember-300 basis-full">{err}</span>}
    </div>
  );
}

function SourceTag({ f }: { f: { source: string; readOn: string; verified: boolean } }) {
  if (!f.verified || !f.source) return <span data-unverified className="inline-block rounded-[3px] border border-[rgba(245,165,36,0.7)] px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-[0.1em] text-[#FFC14D]">Unverified</span>;
  const isUrl = /^https?:\/\//i.test(f.source);
  const text = isUrl ? f.source.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] : f.source;
  return (
    <span data-source className="inline-flex items-center gap-1 text-[11px] font-mono text-[#8FE9E0]">
      {isUrl ? <a href={f.source} target="_blank" rel="noreferrer noopener" className="underline decoration-dotted hover:text-white">{text}</a> : <span>{text}</span>}
      {f.readOn && <span className="text-gray-500">· read {formatDay(f.readOn)}</span>}
    </span>
  );
}

function Findings({ title, items, tone }: { title: string; items: ScoutFinding[]; tone: string }) {
  return (
    <section data-findings={title} className={card}>
      <h4 className="text-[12px] font-bold tracking-[0.12em]" style={{ color: tone }}>{title}</h4>
      {items.length === 0 ? <p className="text-[13px] text-gray-500 mt-2">Nothing found.</p> : (
        <ul className="mt-2 space-y-3">
          {items.map((f, i) => (
            <li key={i} data-finding data-verified={f.verified} className="space-y-1">
              <p className="text-[13px] text-gray-100">{f.value && <strong className="text-white font-mono mr-1.5">{f.value}</strong>}{f.text}</p>
              <SourceTag f={f} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const CLASS_LABEL: Record<ScoutContact['class'], string> = { direct: 'Direct', adjacent: 'Adjacent', substitute: 'Substitute', other: 'Other' };
const CLASS_RING: Record<ScoutContact['class'], number> = { direct: 0.3, adjacent: 0.58, substitute: 0.84, other: 0.84 };

/** The radar: each vessel a contact, nearer the centre the more directly it competes. Position is its class and its order in the report; nothing else is implied. */
function Radar({ contacts }: { contacts: ScoutContact[] }) {
  const size = 220, c = size / 2;
  return (
    <svg data-radar viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={`Radar: ${contacts.length} ${contacts.length === 1 ? 'contact' : 'contacts'}. ${contacts.map((k) => `${k.name}, ${CLASS_LABEL[k.class].toLowerCase()}`).join('; ')}`} className="shrink-0">
      <circle cx={c} cy={c} r={c - 2} fill="rgba(6,20,28,0.95)" stroke="rgba(46,230,214,0.55)" strokeWidth="2" />
      {[0.3, 0.58, 0.84].map((r) => <circle key={r} cx={c} cy={c} r={(c - 2) * r} fill="none" stroke="rgba(46,230,214,0.25)" />)}
      <line x1={c} y1={4} x2={c} y2={size - 4} stroke="rgba(46,230,214,0.18)" /><line x1={4} y1={c} x2={size - 4} y2={c} stroke="rgba(46,230,214,0.18)" />
      <circle cx={c} cy={c} r={4} fill="#F5A524" />
      {contacts.map((k, i) => {
        const a = (i / Math.max(1, contacts.length)) * Math.PI * 2 - Math.PI / 2;
        const r = (c - 2) * CLASS_RING[k.class];
        const x = c + Math.cos(a) * r, y = c + Math.sin(a) * r;
        return (
          <g key={i} data-radar-contact={k.class}>
            <circle cx={x} cy={y} r={5} fill={k.class === 'direct' ? '#FF8A3D' : '#2EE6D6'} />
            <text x={x} y={y - 9} textAnchor="middle" fontSize="9" fontFamily="JetBrains Mono, monospace" fill="#DCE8FF">{k.name.slice(0, 14)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function ScoutReportView({ report, canRecommend, onRecommended, onRetry, agents }: {
  report: ScoutReport; canRecommend: boolean; onRecommended: () => void; onRetry: () => void; agents: Agent[];
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const scoutName = agents.find((a) => a.id === report.agentId);
  const scouts = plannerCandidates(agents);
  const resend = (agentId: string) => { setBusy(true); setErr(''); api.retryScoutReport(report.id, agentId).then(onRetry).catch((e) => setErr(errText(e))).finally(() => setBusy(false)); };
  const body = report.report;
  if (report.status === 'researching') return <div data-report-status="researching" className={card}><AiWorkingBar label={SCOUT_LABEL[report.kind].working} /><p className="text-[12px] text-gray-400 mt-2">Sent {formatDay(report.createdAt)}. The report files itself here when the scout returns.</p><div className="mt-2"><SendElsewhere agents={scouts} current={report.agentId} role="Scout" busy={busy} onSend={resend} /></div></div>;
  if (report.status === 'failed' || !body) return (
    <div data-report-status="failed" className={`${card} flex items-center gap-3 flex-wrap`}>
      <p className="text-[13px] text-ember-300">The scout did not return a report: {report.error || 'no reason given'}</p>
      <SendElsewhere agents={scouts} current={report.agentId} role="Scout" busy={busy} again onSend={resend} />
      {err && <span role="alert" className="text-[12px] text-ember-300">{err}</span>}
    </div>
  );
  const sources = [...new Set([body.sectorSize, body.growth, ...body.signals, ...body.hazards, ...body.openLanes, ...body.contacts]
    .filter((f): f is ScoutFinding | ScoutContact => !!f && f.verified && !!f.source).map((f) => f.source))];
  return (
    <div data-report={report.id} data-report-kind={report.kind} className="space-y-4">
      <p className={label}>Filed {formatDay(report.updatedAt)} · scout: {scoutName ? scoutName.repoName || scoutName.name : 'a cartridge no longer online'}</p>
      {body.summary && <p className="text-[14px] text-gray-100 max-w-[900px]">{body.summary}</p>}

      {report.kind === 'market' && (<>
        <div className="grid gap-3 md:grid-cols-3" data-report-gauges>
          {([['Sector size', body.sectorSize], ['Growth', body.growth]] as const).map(([name, f]) => (
            <div key={name} className={card}>
              <div className={label}>{name}</div>
              <div className="font-mono text-[20px] font-bold text-white">{f?.value || 'Not found'}</div>
              {f?.text && <p className="text-[12px] text-gray-300 mt-1">{f.text}</p>}
              {f && <div className="mt-1"><SourceTag f={f} /></div>}
            </div>
          ))}
          <div className={card} data-sourced>
            <div className={label}>Findings with a source</div>
            <div className="font-mono text-[20px] font-bold text-white">{body.sourced.with}/{body.sourced.total}</div>
            <p className="text-[12px] text-gray-300 mt-1">{body.sourced.total - body.sourced.with > 0 ? `${body.sourced.total - body.sourced.with} marked Unverified` : 'Every finding names where it was read'}</p>
          </div>
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          <Findings title="Signals" items={body.signals} tone="#2EE6D6" />
          <Findings title="Hazards" items={body.hazards} tone="#FF8A3D" />
          <Findings title="Open lanes" items={body.openLanes} tone="#34D36B" />
        </div>
      </>)}

      {report.kind === 'competition' && (<>
        <div className={`${card} flex gap-5 flex-wrap items-start`}>
          <Radar contacts={body.contacts} />
          <div className="min-w-0 flex-1 overflow-x-auto">
            <table data-contacts className="w-full text-[13px] text-left">
              <thead><tr className={label}><th className="py-1 pr-3">Vessel</th><th className="py-1 pr-3">Class</th><th className="py-1 pr-3">Strong at</th><th className="py-1 pr-3">Gap</th><th className="py-1 pr-3">Price</th><th className="py-1">Source</th></tr></thead>
              <tbody>
                {body.contacts.length === 0 && <tr><td colSpan={6} className="py-2 text-gray-500">No contact found.</td></tr>}
                {body.contacts.map((k, i) => (
                  <tr key={i} data-contact className="border-t border-white/[0.08] align-top">
                    <td className="py-2 pr-3 text-white font-semibold">{k.name}</td>
                    <td className="py-2 pr-3 text-gray-300">{CLASS_LABEL[k.class]}</td>
                    <td className="py-2 pr-3 text-gray-200">{k.strongAt || 'Not found'}</td>
                    <td className="py-2 pr-3 text-gray-200">{k.gap || 'Not found'}</td>
                    <td className="py-2 pr-3 text-gray-200 font-mono">{k.price || 'Not found'}</td>
                    <td className="py-2"><SourceTag f={k} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {body.openLane && <section className={card}><h4 className="text-[12px] font-bold tracking-[0.12em] text-[#34D36B]">Open lane</h4><p className="text-[13px] text-gray-100 mt-2">{body.openLane}</p></section>}
      </>)}

      {body.recommendation && !dismissed && (
        <section data-recommendation className="rounded-[8px] border border-[rgba(245,197,66,0.55)] bg-[rgba(24,16,4,0.6)] p-4 space-y-3">
          <h4 className="text-[12px] font-bold tracking-[0.12em] text-[#FFE39A]">Captain's recommendation</h4>
          <p className="text-[14px] text-gray-100">{body.recommendation}</p>
          {canRecommend && (
            <div className="flex gap-2 flex-wrap items-center">
              <button type="button" className={primaryBtn} disabled={busy} onClick={() => { setBusy(true); setErr(''); api.addScoutRecommendation(report.id).then(onRecommended).catch((e) => setErr(errText(e))).finally(() => setBusy(false)); }}>Add to the goal sheet</button>
              <button type="button" className={quietBtn} onClick={() => setDismissed(true)}>Dismiss</button>
              {err && <span role="alert" className="text-[12px] text-ember-300">{err}</span>}
            </div>
          )}
        </section>
      )}

      <section data-sources className={card}>
        <h4 className={label}>Sources · {sources.length}</h4>
        {sources.length === 0 ? <p className="text-[13px] text-gray-500 mt-2">This report names no source. Treat every finding in it as unverified.</p> : (
          <ol className="mt-2 space-y-1 text-[12px] font-mono text-[#8FE9E0] list-decimal list-inside">
            {sources.map((s) => <li key={s} className="break-all">{/^https?:\/\//i.test(s) ? <a href={s} target="_blank" rel="noreferrer noopener" className="underline decoration-dotted hover:text-white">{s}</a> : s}</li>)}
          </ol>
        )}
      </section>
    </div>
  );
}

/** The newest report of a kind first; the rest are the earlier scans, kept. */
export function reportsOfKind(reports: readonly ScoutReport[], kind: ScoutKind): ScoutReport[] {
  return reports.filter((r) => r.kind === kind).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function ScoutReportsScreen({ page, agents, reload }: { page: ObjectivePage; agents: Agent[]; reload: () => void }) {
  const goal = page.objective;
  const [kind, setKind] = useState<ScoutKind>(() => (reportsOfKind(page.reports, 'market').length === 0 && reportsOfKind(page.reports, 'competition').length > 0 ? 'competition' : 'market'));
  const [pickedId, setPickedId] = useState<string | null>(null);
  const list = reportsOfKind(page.reports, kind);
  const shown = list.find((r) => r.id === pickedId) ?? list[0] ?? null;
  const researching = page.reports.some((r) => r.status === 'researching');
  const anim = goalsCaptainAnim({ needYou: 0, briefing: researching ? 'open' : null, goals: 1 });
  return (
    <GoalsStage screen="reports"
      captain={{ anim, line: researching ? 'The scout is out' : page.reports.length ? `${page.reports.length} ${page.reports.length === 1 ? 'report' : 'reports'} filed` : 'No scout sent yet' }}
      bar={<>
        <button type="button" className={quietBtn} onClick={() => { window.location.hash = goalsHash({ screen: 'goal', goalId: goal.id }); }}>‹ Goal</button>
        <div className="min-w-0 flex-1">
          <div className={label}>Scout reports</div>
          <h2 className="text-[18px] font-bold text-white truncate">{goal.name}</h2>
        </div>
        {shown?.status === 'ready' && (<>
          <a data-report-page className={`${quietBtn} inline-flex items-center`} href={reportPageUrl(shown.id)} target="_blank" rel="noreferrer noopener">Open shareable page</a>
          <a data-report-download className={`${quietBtn} inline-flex items-center`} href={reportPageUrl(shown.id)} download={`${kind}-report-${shown.createdAt.slice(0, 10)}.html`}>Download .html</a>
        </>)}
      </>}>
      <div className="flex items-center gap-3 flex-wrap justify-between">
        <div role="tablist" aria-label="Scout reports" className="flex gap-2 flex-wrap">
          {(['market', 'competition'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} data-report-tab={k} onClick={() => { setKind(k); setPickedId(null); }}
              className={`h-9 px-3 text-[12px] font-semibold border ${kind === k ? 'border-[#FFC14D] text-[#FFE39A] bg-[rgba(245,165,36,0.12)]' : 'border-white/10 text-gray-400 hover:text-gray-200'}`}>
              {SCOUT_LABEL[k].tab} · {reportsOfKind(page.reports, k).length}
            </button>
          ))}
        </div>
        <ScoutButtons target={{ objectiveId: goal.id }} agents={agents} compact onStarted={(r) => { setKind(r.kind); setPickedId(r.id); reload(); }} />
      </div>

      {!shown ? (
        <div data-reports-empty className={`${card} py-8 text-center`}>
          <p className="text-[13px] text-gray-300">No {kind === 'market' ? 'market scan' : 'competition scan'} filed for this goal. Send a scout: it reads what is public, names where it read each finding, and marks the rest Unverified.</p>
        </div>
      ) : (
        <ScoutReportView key={shown.id} report={shown} agents={agents} canRecommend={!goal.recommendations.some((x) => x.reportId === shown.id)} onRecommended={reload} onRetry={reload} />
      )}

      {list.length > 1 && (
        <section data-earlier-scans className={card}>
          <h4 className={label}>{shown && shown.id !== list[0].id ? 'All scans' : 'Earlier scans'} · {list.length - 1} kept beside the latest</h4>
          <ul className="mt-2 flex gap-2 flex-wrap">
            {list.map((r, i) => (
              <li key={r.id}><button type="button" data-scan={r.id} aria-pressed={shown?.id === r.id} className={`${smallBtn} ${shown?.id === r.id ? '!border-[#FFC14D] !text-[#FFE39A]' : ''}`} onClick={() => setPickedId(r.id)}>
                {formatDay(r.createdAt)}{i === 0 ? ' · latest' : ''}{r.status !== 'ready' ? ` · ${r.status}` : ''}
              </button></li>
            ))}
          </ul>
        </section>
      )}
    </GoalsStage>
  );
}
