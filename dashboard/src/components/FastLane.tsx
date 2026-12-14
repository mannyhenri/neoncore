/**
 * The fast lane on the page (server lib/goal-pilot.ts, lib/templates/fast-lane.ts): which lane a new
 * feature takes, how many attempts its build has used, and who checked its tests before they locked.
 */
import type { GoalPilotMeta, PilotStage } from '../types';
import { ENGINE_LABEL } from './pilotStyles';
import { clock, type TestReview } from '../lib/ledgerApi';

/**
 * Which lane this feature takes — said up front, because it decides how much happens before any
 * code is written. Until the person picks one it shows the server's default for the kind of work,
 * and nothing is sent: the server writes its own default. Renders nothing for a server with no lanes.
 */
export function LaneChoice({ meta, workType, value, onChange }: {
  meta: GoalPilotMeta;
  workType: string;
  value: string;
  onChange: (lane: string) => void;
}) {
  const lanes = meta.lanes ?? [];
  if (lanes.length === 0) return null;
  const active = value || meta.defaultLane?.[workType] || '';
  const rounds = meta.limits.fastLaneScopeRounds;
  const tries = meta.limits.fastLaneMaxAttempts;
  return (
    <div data-lane-choice data-lane-source={value ? 'chosen' : 'default'}>
      <label className="block text-[13px] text-gray-300 mb-1">How it gets built</label>
      <div className="flex flex-wrap gap-1.5">
        {lanes.map((l) => (
          <button
            key={l.value}
            type="button"
            data-lane={l.value}
            aria-pressed={active === l.value}
            title={l.hint}
            onClick={() => onChange(l.value)}
            className={`text-[13px] font-semibold min-h-10 px-3.5 py-2 rounded-full border transition-colors text-left ${
              active === l.value ? 'bg-[rgba(124,108,255,0.2)] border-[#7C6CFF] text-[#E4DFFF]' : 'bg-transparent border-white/[0.18] text-gray-300 hover:text-gray-100 hover:border-white/30'
            }`}
          >
            {l.label}
          </button>
        ))}
      </div>
      <p className="text-[12px] text-gray-500 mt-1">
        {lanes.find((l) => l.value === active)?.hint}
        {active === 'fast' && rounds && tries ? ` ${rounds} round of questions, ${tries} attempts to get the tests green, then it asks you.` : ''}
        {!value && active ? ' This is the default for this kind of work.' : ''}
      </p>
    </div>
  );
}

/** "attempt 2 of 3" where the stage has a budget, "attempt 2" where it has none; nothing for a first, unbudgeted try. */
export function StageAttempts({ stage }: { stage: Pick<PilotStage, 'attempts' | 'maxAttempts'> }) {
  const max = stage.maxAttempts ?? null;
  if (stage.attempts < 1 || (max === null && stage.attempts < 2)) return null;
  const spent = max !== null && stage.attempts >= max;
  return (
    <span data-stage-attempts className={`text-[11px] ${spent ? 'text-amber-300' : 'text-gray-500'}`}>
      {max !== null ? `attempt ${stage.attempts} of ${max}` : `attempt ${stage.attempts}`}
    </span>
  );
}

/** Who checked the tests before they locked. A check by the engine that wrote them is weaker evidence, and says so. */
export function TestReviewLine({ review }: { review: TestReview }) {
  return (
    <p data-contract-test-review className="text-[12px] text-gray-400">
      Tests checked before the lock by <span className="text-gray-200">{review.reviewerName || 'a cartridge'}</span>
      {review.engine ? ` (${ENGINE_LABEL[review.engine] ?? review.engine})` : ''} at {clock(review.at)}: <span className="text-gray-200">{review.verdict}</span>
      {review.note ? ` — ${review.note}` : ''}
      {review.sameEngine && <span data-same-engine className="ml-1.5 px-1.5 py-0.5 rounded-full border border-amber-400/30 text-amber-200 text-[11px]">same engine as the writer — you approve the lock</span>}
    </p>
  );
}
