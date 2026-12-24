/**
 * Shared by the acceptance tests of "Tokens and cost per epic, beside the score" (tokens-cost-per-epic).
 *
 * THE CONTRACT these tests pin on the roadmap screen. The data is the server's (pinned by
 * server/test/tokens-cost-per-epic-ac-*.test.ts):
 *   on every epic     spend: null | { tokens: number, costUsd: number }     null = not accepted
 *   on the reading    untiedTokens: number                                   the period's usage tied to no feature
 *
 * 1. THE CARD (dashboard/src/world/roadmap/EpicCards.tsx). An epic with a spend shows it on its card in an
 *    element marked data-epic-spend, beside its score and NOT inside the data-epic-score element:
 *      "<tokens> tokens · $<cost to 2 decimals>"     e.g. "6M tokens · $21.24"
 *    Tokens are written compact: under 1,000 as is, thousands as K, millions as M, with one decimal only
 *    when it is not whole (400,000 → 400K, 6,000,000 → 6M, 1,500,000 → 1.5M). An epic with no spend has
 *    no such element.
 *
 * 2. THE LINE (dashboard/src/world/roadmap/DeliveryScoreLine.tsx), inside its data-delivery-score element,
 *    shows in an element marked data-delivery-untied:  "not tied to a feature: <tokens>"   e.g. "... 400K"
 *
 *   cd dashboard && npx vitest run src/acceptance/tokens-cost-per-epic/
 */
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { RoadmapEpic } from '../../types';
import { DeliveryScoreLine } from '../../world/roadmap/DeliveryScoreLine';
import { cards as scoreCards, epic as scoreEpic, reading as scoreReading, type EpicScore, type Reading } from '../delivery-score/helpers';

export { finite, numbersIn } from '../delivery-score/helpers';

export interface Spend { tokens: number; costUsd: number }

/** An epic as the roadmap data gives it (see ../delivery-score/helpers epic), with its spend. */
export function epic(id: string, name: string, days: number | null, score: EpicScore | null, spend: Spend | null): RoadmapEpic {
  return { ...scoreEpic(id, name, days, 1, 1, score), spend } as unknown as RoadmapEpic;
}

/** Whitespace folded, ends trimmed: the text as a person reads it. */
const read = (el: Element | null | undefined): string | null => (el ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : null);

/** The cards of these epics, as the roadmap shows them. */
export function cards(epics: RoadmapEpic[]): { spend: (epicId: string) => string | null; score: (epicId: string) => string | null; spendInsideScore: (epicId: string) => boolean } {
  const c = scoreCards(epics);
  const card = (id: string): HTMLElement => {
    c.card(id); // throws when there is no card
    return document.querySelector<HTMLElement>(`[data-epic-card="${id}"]`)!;
  };
  return {
    /** The text of the spend on the card; null when the card shows none. */
    spend: (id) => read(card(id).querySelector('[data-epic-spend]')),
    score: (id) => c.score(id),
    spendInsideScore: (id) => !!card(id).querySelector('[data-epic-score] [data-epic-spend]'),
  };
}

/** The line above the cards for a reading that leaves `untiedTokens` out. */
export function line(untiedTokens: number, over: Partial<Reading> = {}): { untied: () => string | null } {
  const r = { ...scoreReading(over), untiedTokens } as unknown as Parameters<typeof DeliveryScoreLine>[0]['reading'];
  render(<DeliveryScoreLine reading={r} onReset={vi.fn()} onDownload={vi.fn()} />);
  return {
    untied: () => read(document.querySelector('[data-delivery-score] [data-delivery-untied]')),
  };
}
