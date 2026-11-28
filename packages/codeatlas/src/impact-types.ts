/**
 * CHANGE IMPACT — the one result shape (docs/codeatlas-impact/plan.md, "Interfaces"). Every surface
 * returns it: the atlas routes, the MCP tool neoncore_atlas_impact, the Plan-stage section and the
 * Atlas. The locked contract is the header of acceptance/codeatlas-impact/helpers.ts.
 */

/** The reasons a risk score rises, in the order they are listed. 'coverage' only when a coverage file was read. */
export const FACTORS = ['fanIn', 'blastRadius', 'complexity', 'churn', 'authors', 'coverage'] as const;
export type Factor = (typeof FACTORS)[number];

/** What a person or agent asks the impact of — exactly one. */
export type ChangeInput =
  | { symbol: string }
  | { file: string }
  | { workingTree: true }
  | { range: string }
  | { diff: string };

export type RiskBand = 'Low' | 'Medium' | 'High';

export interface ImpactRisk {
  /** Integer 0..100. */
  score: number;
  band: RiskBand;
  /** 'known' when a coverage file of the repo was read for the changed code. */
  coverage: 'known' | 'unknown';
  /** One line; says "coverage unknown" when no coverage file was read. */
  summary: string;
  /** One entry per factor, even at 0 points; built from numbers and ids only, never repo text. */
  breakdown: { factor: Factor; points: number; detail: string }[];
}

/** What the engine computes from a map (packages/codeatlas). */
export interface ImpactCore {
  /** Symbol ids and file ids the change touches, sorted. */
  changed: string[];
  /** Symbols only. distance = fewest hops from a changed item; path = the changed item … the symbol itself. */
  affected: { id: string; distance: number; path: string[] }[];
  /** Files that co-change in history with a changed item's file; never counted as affected. */
  alsoCheck: { file: string; together: number }[];
  risk: ImpactRisk;
  retest: { file: string; why: 'graph' | 'history' | 'both' }[];
  /** Things the reader should know: a new file not in the map, dynamic calls not followed, … */
  warnings: string[];
}

/** What every surface answers: the engine's result plus the map it was computed from. */
export interface ImpactResult extends ImpactCore {
  map: { id: string; madeAt: string; commit: string | null };
}
