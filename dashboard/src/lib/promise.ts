/**
 * THE PROMISE, on the dashboard side: who gets what, said the way they would say it.
 * The check is the server's (server/src/lib/promise.ts), pattern for pattern: Promise.test.tsx compares them.
 * Here it only warns. A person may write what they like; a cartridge is sent back.
 */
import type { RoadmapChart } from '../types';

export const PROMISE_ASK = 'Who gets what, said the way they would say it?';
export const PROMISE_EXAMPLE = '"1,000 songs in your pocket", not "a 5GB drive"';

export const BUILD_VERB = /^(add|adds|adding|implement|build|create|support|integrate|refactor|migrate|enable|introduce|set ?up|develop|expose|upgrade|install|configure|wire)\b/i;
export const SPEC_UNIT = /\b\d+(?:[.,]\d+)?\s?(?:gb|mb|kb|tb|ms|px|fps|mhz|ghz|mah|kbps|mbps|rpm)\b/i;

/** Why a text is not a promise ('' = nothing plainly wrong). */
export function promiseProblem(text: unknown): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const verb = t.match(BUILD_VERB);
  if (verb) return `it starts with what gets built ("${verb[0]} …"), not with who gets what`;
  const unit = t.match(SPEC_UNIT);
  if (unit) return `it reads like a spec ("${unit[0]}"), not what somebody gets`;
  return '';
}

export interface PromiseChainView { goal: string; goalName: string; product: string; epic: string; epicName: string; feature: string }

/** The promises above a feature, read from the roadmap: its goal's, the product's, its epic's, then its own. */
export function chainFor(chart: RoadmapChart | null | undefined, featureId: string, own: string): PromiseChainView {
  const epic = (chart?.epics ?? []).find((e) => e.features.some((f) => f.id === featureId));
  return {
    goal: (chart?.goalPromise ?? '').trim(), goalName: chart?.goal?.name ?? '', product: (chart?.promise ?? '').trim(),
    epic: (epic?.outcome ?? '').trim(), epicName: epic?.name ?? '', feature: (own ?? '').trim(),
  };
}
