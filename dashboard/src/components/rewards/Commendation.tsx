/**
 * THE COMMENDATION — an epic delivered on or before its due date (server lib/project-rewards.ts).
 *
 * The laurel star on a crimson ribbon, larger than the other medals, with a name of its own. Five of them:
 * General's Star, Commander's Cross, Admiral's Anchor, Presidential Medal and the Order of the Fleet
 * at ten. The trophy case shows the rank ladder too: the captain's current rank lit, what a
 * promotion takes, and the epic nearest to earning one with its three checks.
 */
import { RANKS, RANK_RULE } from '../../world/bridge/rank';
import type { ProjectRank } from '../../types';
import { MedalArt, metalOf } from './RewardMedal';

export function CommendationMedal({ tier, threshold, earned, label, name, size = 56 }: {
  tier: number; threshold: number; earned: boolean; label: string; name?: string; size?: number;
}) {
  const metal = metalOf(tier);
  return (
    <span data-reward-medal data-commendation data-family="commend" data-threshold={threshold} data-earned={earned} data-metal={metal.name}
      role="img" aria-label={`${label}${earned ? '' : ' — not earned yet'}`} title={`${name ? `${name} — ` : ''}${label}${earned ? '' : ' — not earned yet'}`}
      className="relative inline-flex flex-col items-center shrink-0 select-none"
      style={{ width: size, opacity: earned ? 1 : 0.3, filter: earned ? `drop-shadow(0 0 ${Math.round(size / 6)}px ${metal.glow})` : 'grayscale(1)' }}>
      <MedalArt family="commend" tier={tier} size={size} />
      <span className="absolute left-1/2 -translate-x-1/2 px-1 rounded-[4px] font-display font-bold leading-none text-[#0B1322]"
        style={{ bottom: -Math.round(size * 0.1), background: metal.ring, fontSize: Math.max(9, Math.round(size * 0.18)), paddingTop: 1, paddingBottom: 1 }}>{threshold}</span>
    </span>
  );
}

/** The ranks from Captain up, the current one lit, the ones passed ticked; what a promotion takes; the epic nearest to one. */
export function RankLadder({ rank }: { rank: ProjectRank }) {
  const c = rank.closest ?? null;
  const checks = c ? [
    { id: 'on-time', met: c.onTime, text: c.onTime ? 'Delivered on or before its date' : c.delivered ? 'Delivered after its date' : 'Not delivered yet' },
    { id: 'qa', met: c.qaPassed, text: c.qaPassed ? 'Its QA passed' : 'Its QA has not passed yet' },
    { id: 'tester', met: c.tested, text: c.tested ? `${c.tester || 'One tester'} signed off all ${c.features} ${c.features === 1 ? 'feature' : 'features'}` : `${c.signed} of ${c.features} ${c.features === 1 ? 'feature' : 'features'} signed off by one tester` },
  ] : [];
  return (
    <div data-rank-block>
    <ol data-rank-ladder aria-label="The captain's rank" className="flex items-stretch gap-1.5 flex-wrap">
      {RANKS.map((r, i) => {
        const now = i === rank.index;
        const passed = i < rank.index;
        return (
          <li key={r.id} data-rank-step={r.id} data-current={now || undefined} data-passed={passed || undefined} aria-current={now ? 'step' : undefined}
            className={`px-2.5 py-1 rounded-[8px] border text-[12px] font-semibold ${now ? 'border-[#F5C542] bg-[rgba(245,197,66,0.16)] text-[#FFE39A] shadow-[0_0_12px_rgba(245,197,66,0.35)]' : passed ? 'border-emerald-400/40 text-emerald-200' : 'border-white/[0.12] text-gray-400'}`}>
            {passed ? '✓ ' : now ? '★ ' : ''}{r.title}
            <span data-rank-needs className="block text-[10px] font-normal text-gray-400">{i === 0 ? 'to start' : `${i} ${i === 1 ? 'epic' : 'epics'}`}</span>
          </li>
        );
      })}
    </ol>
    <p data-rank-rule className="mt-2 text-[12px] leading-snug text-gray-400">{RANK_RULE}</p>
    {c && rank.next && (
      <div data-rank-closest className="mt-2 rounded-[10px] border border-white/[0.1] bg-white/[0.03] px-3 py-2">
        <p className="text-[12px] text-gray-300">Nearest to {rank.next.title}: <span className="font-semibold text-gray-100">{c.name}</span></p>
        <ul className="mt-1 space-y-0.5">
          {checks.map((k) => (
            <li key={k.id} data-rank-check={k.id} data-met={k.met} className={`text-[12px] ${k.met ? 'text-emerald-300' : 'text-amber-200'}`}>
              <span aria-hidden="true">{k.met ? '✓ ' : '○ '}</span>{k.text}
            </li>
          ))}
        </ul>
      </div>
    )}
    </div>
  );
}
