/**
 * AC-5 — When a plan is proposed for a project that serves a goal, each epic shall say which finding or
 * part of the goal it answers, and its roadmap card shall show it.
 * (The plan and the roadmap data: server/test/briefing-from-goal-sheet-ac-5-epic-answers.test.ts)
 *
 * THE CONTRACT pinned here: an epic of the roadmap data carries answers: string ('' or absent = none).
 * Its card (dashboard/src/world/roadmap/EpicCards.tsx) shows it in an element marked data-epic-answers,
 * labelled "Answers"; an epic without one has no such element.
 *
 *   cd dashboard && npx vitest run src/acceptance/briefing-from-goal-sheet/ac-5-card-answers.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import type { RoadmapEpic } from '../../types';
import { cards, epic } from '../delivery-score/helpers';

afterEach(cleanup);

const withAnswers = (e: RoadmapEpic, answers: string | undefined): RoadmapEpic => ({ ...e, answers } as unknown as RoadmapEpic);
const answersOf = (epicId: string): string | null => {
  const card = document.querySelector<HTMLElement>(`[data-epic-card="${epicId}"]`);
  if (!card) throw new Error(`no card for epic ${epicId}`);
  const el = card.querySelector<HTMLElement>('[data-epic-answers]');
  return el ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : null;
};

describe('AC-5 · the card of an epic shows what it answers', () => {
  it("'Open lane: outcome-measured releases' shows on the card, labelled Answers", () => {
    cards([withAnswers(epic('e1', 'Release outcomes', null, 0, 1, null), 'Open lane: outcome-measured releases')]);
    const text = answersOf('e1');
    expect(text).not.toBeNull();
    expect(text).toContain('Answers');
    expect(text).toContain('Open lane: outcome-measured releases');
  });

  it('an epic with no answers line shows no Answers', () => {
    cards([
      withAnswers(epic('e1', 'Release outcomes', null, 0, 1, null), 'Open lane: outcome-measured releases'),
      withAnswers(epic('e2', 'Older epic', null, 0, 1, null), ''),
      withAnswers(epic('e3', 'Oldest epic', null, 0, 1, null), undefined),
    ]);
    expect(answersOf('e2')).toBeNull();
    expect(answersOf('e3')).toBeNull();
    expect(answersOf('e1')).not.toBeNull();
  });
});
