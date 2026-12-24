/**
 * THE DELIVERY SCORE LINE — one line above the epic cards: the period read, the median score of the
 * epics accepted in it, the project's baseline, and the median as a percent of it (server
 * lib/delivery-score.ts). Lower is better: days per accepted epic, over the share of its features
 * that were first-time.
 *
 * The baseline never moves by itself. "Reset baseline" asks first, here in the line, and only the
 * confirm button resets it. "Download CSV" gives the rows the median is counted from.
 */
import { useState } from 'react';
import type { DeliveryReading } from '../../types';
import { compactTokens } from './tokens';

const LABEL = 'mr-2 text-[11px] font-bold tracking-[0.14em] uppercase text-neon-300';
const VALUE = 'font-mono tabular-nums text-gray-100';
const DATE_INPUT = 'h-8 px-2 rounded-[8px] border border-white/[0.14] bg-[rgba(8,16,34,0.8)] font-mono text-[12px] text-gray-100';

export function DeliveryScoreLine({ reading, onReset, onDownload, onPeriod, busy }: {
  reading: DeliveryReading;
  /** A person confirmed the reset. */
  onReset: () => void;
  onDownload: () => void;
  /** Another period to read; without it the period is only shown. */
  onPeriod?: (period: { from: string; to: string }) => void;
  busy?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const { median, baseline, percent } = reading;
  const last = baseline.resets[baseline.resets.length - 1];
  return (
    <section data-delivery-score aria-label="Delivery score" className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[12px] border border-white/[0.1] bg-[rgba(10,18,36,0.5)] px-4 py-3 text-[14px] text-gray-300">
      <span title="Days per accepted epic, divided by the share of its features that were first-time. Lower is better." className="font-display text-[13px] font-semibold tracking-[0.12em] uppercase text-white">Delivery score</span>
      <span className="inline-flex items-center gap-2">
        <span className={LABEL}>Period</span>
        <span data-delivery-period className={VALUE}>{reading.from} to {reading.to}</span>
        {onPeriod && (
          <>
            <input type="date" aria-label="Period from" value={reading.from} max={reading.to} disabled={busy}
              onChange={(e) => { if (e.target.value) onPeriod({ from: e.target.value, to: reading.to }); }} className={DATE_INPUT} />
            <input type="date" aria-label="Period to" value={reading.to} min={reading.from} disabled={busy}
              onChange={(e) => { if (e.target.value) onPeriod({ from: reading.from, to: e.target.value }); }} className={DATE_INPUT} />
          </>
        )}
      </span>
      <span>
        <span className={LABEL}>Median</span>
        {median == null
          ? <span data-delivery-median className="text-gray-400">no accepted epic in this period</span>
          : median.allSentBack || median.value == null
            ? <span data-delivery-median className="text-ember-300">all sent back</span>
            : <span data-delivery-median className={VALUE}>{median.value.toFixed(1)}</span>}
      </span>
      <span>
        <span className={LABEL}>Baseline</span>
        {baseline.value == null
          ? <span data-delivery-baseline className="text-gray-400">no baseline yet ({baseline.accepted} of 3)</span>
          : (
            <span data-delivery-baseline title="The median of three accepted epics. It moves only when a person resets it.">
              <span className={VALUE}>{baseline.value.toFixed(1)}</span>
              {last && <span className="ml-2 text-[12px] text-gray-400">was {last.previous.toFixed(1)} until {last.at.slice(0, 10)}</span>}
            </span>
          )}
      </span>
      {percent != null && (
        <span>
          <span data-delivery-percent className={`${VALUE} text-[15px] font-semibold`}>{percent}%</span>
          <span className="ml-2 text-[12px] text-gray-400">of baseline</span>
        </span>
      )}
      {reading.untiedTokens != null && (
        <span data-delivery-untied title="Tokens the project's cartridges spent in this period that no feature's work can be tied to. Left out of every epic." className="text-[13px] text-gray-400">not tied to a feature: {compactTokens(reading.untiedTokens)}</span>
      )}
      <span className="ml-auto inline-flex flex-wrap items-center gap-2">
        {asking ? (
          <>
            <span className="text-[13px] text-gray-200">Set the baseline to the median of the 3 most recently accepted epics?</span>
            <button type="button" data-delivery-reset-confirm disabled={busy} onClick={() => { setAsking(false); onReset(); }} className="btn-primary h-9 px-3 rounded-[9px] text-[13px] font-semibold disabled:opacity-40">Yes, reset</button>
            <button type="button" onClick={() => setAsking(false)} className="btn-ghost h-9 px-3 rounded-[9px] text-[13px]">Cancel</button>
          </>
        ) : null}
        <button type="button" data-delivery-reset disabled={busy || asking} onClick={() => setAsking(true)} className="btn-ghost h-9 px-3 rounded-[9px] text-[13px] disabled:opacity-40">Reset baseline</button>
        <button type="button" data-delivery-csv disabled={busy} onClick={onDownload} className="btn-ghost h-9 px-3 rounded-[9px] text-[13px] disabled:opacity-40">Download CSV</button>
      </span>
    </section>
  );
}
