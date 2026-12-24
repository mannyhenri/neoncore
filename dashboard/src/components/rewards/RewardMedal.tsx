/**
 * A REWARD MEDAL — one tier of one reward family, earned or not yet.
 *
 * The medal is drawn: a struck disc on a ribbon, each family its own engraving, in the tier's metal
 * (bronze → silver → gold → …), with the threshold on a plate at the bottom ("25"). An unearned medal is
 * the same medal, dimmed: you can see what is next. Art: scripts/world/build_medals.py.
 */
import type { RewardFamilyId } from '../../types';

/** The metals, in tier order. A family with fewer tiers uses the first ones. */
export const TIER_METALS = [
  { name: 'Bronze', ring: '#C8803A', glow: 'rgba(200,128,58,0.55)' },
  { name: 'Silver', ring: '#C9D2E0', glow: 'rgba(201,210,224,0.5)' },
  { name: 'Gold', ring: '#F5C542', glow: 'rgba(245,197,66,0.6)' },
  { name: 'Platinum', ring: '#8FE3F0', glow: 'rgba(143,227,240,0.6)' },
  { name: 'Diamond', ring: '#B79CFF', glow: 'rgba(183,156,255,0.6)' },
  { name: 'Legend', ring: '#FF7AC8', glow: 'rgba(255,122,200,0.6)' },
  { name: 'Mythic', ring: '#FF5A4A', glow: 'rgba(255,90,74,0.65)' },
] as const;
export const metalOf = (tier: number) => TIER_METALS[Math.min(Math.max(tier, 0), TIER_METALS.length - 1)];

/** The drawn medal's cell in public/rewards/<family>.png: seven side by side, one per metal. */
const CELL = { w: 128, h: 212 };
/** Smaller than this there is no room for the ribbon: the disc alone. */
const RIBBON_FROM = 30;

/** The medal of a family in a tier's metal. `size` is how wide the disc is. */
export function MedalArt({ family, tier, size }: { family: RewardFamilyId; tier: number; size: number }) {
  const i = Math.min(Math.max(tier, 0), TIER_METALS.length - 1);
  const tall = Math.round((size * CELL.h) / CELL.w);
  const h = size >= RIBBON_FROM ? tall : size;
  return (
    <span data-medal-art aria-hidden="true" className="block" style={{
      width: size, height: h, backgroundImage: `url(/rewards/${family}.png)`, backgroundRepeat: 'no-repeat',
      backgroundSize: `${size * TIER_METALS.length}px ${tall}px`, backgroundPosition: `${-i * size}px ${h - tall}px`,
    }} />
  );
}

export function RewardMedal({ family, tier, threshold, earned, label, size = 48 }: {
  family: RewardFamilyId;
  /** The tier's position in its family, 0 first: which metal. */
  tier: number;
  threshold: number;
  earned: boolean;
  /** What it is for, in full: "Gridlight AI — 10 features delivered". */
  label: string;
  size?: number;
}) {
  const metal = metalOf(tier);
  return (
    <span data-reward-medal data-family={family} data-threshold={threshold} data-earned={earned} data-metal={metal.name}
      role="img" aria-label={`${label}${earned ? '' : ' — not earned yet'}`} title={`${label}${earned ? ` · ${metal.name}` : ' — not earned yet'}`}
      className="relative inline-flex shrink-0 select-none"
      style={{ width: size, opacity: earned ? 1 : 0.28, filter: earned ? `drop-shadow(0 0 ${Math.round(size / 7)}px ${metal.glow})` : 'grayscale(1)' }}>
      <MedalArt family={family} tier={tier} size={size} />
      {size >= 34 && (
        <span className="absolute left-1/2 -translate-x-1/2 px-1 rounded-[4px] font-display font-bold leading-none text-[#0B1322]"
          style={{ bottom: -Math.round(size * 0.1), background: metal.ring, fontSize: Math.max(9, Math.round(size * 0.24)), paddingTop: 1, paddingBottom: 1 }}>
          {threshold}
        </span>
      )}
    </span>
  );
}
