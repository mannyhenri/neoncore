/**
 * AC-6 — When the score is recomputed from the exported epic rows, it shall equal the figure shown.
 * The line offers the export of the period it shows, and the figures on screen are the server's own.
 * (The file and the recount: server/test/delivery-score-ac-6-export.test.ts)
 *
 *   cd dashboard && npx vitest run src/acceptance/delivery-score/ac-6-line-download.test.tsx
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';
import { cards, epic, line, reading, scored, finite, numbersIn, SENT_BACK } from './helpers';

afterEach(cleanup);

const round1 = (n: number): number => Math.round(n * 10) / 10;

describe('AC-6 · the export is offered on the line, and what the screen shows is what the rows recount to', () => {
  it('"Download CSV" asks for the export, once, and resets nothing', async () => {
    const l = await line(reading({ epics: [scored('a', 6), scored('b', 9), scored('c', 15)], median: { value: 9, allSentBack: false }, baseline: { value: 12, accepted: 7, resets: [] }, percent: 75 }));
    expect(l.button('csv')?.textContent).toContain('Download CSV');
    fireEvent.click(l.button('csv')!);
    expect(l.onDownload).toHaveBeenCalledTimes(1);
    expect(l.onReset).not.toHaveBeenCalled();
  });

  it('the export is offered for a period with no accepted epic too', async () => {
    const l = await line(reading());
    expect(l.button('csv')).not.toBeNull();
  });

  it('the card shows the figure of its row: days / (first-time count / feature count), to one decimal', () => {
    // The rows of the export for these three epics: days, first-time count, feature count.
    const rows = [{ id: 'e1', days: 3, first: 1, total: 2 }, { id: 'e2', days: 6, first: 2, total: 3 }, { id: 'e3', days: 5, first: 1, total: 3 }];
    const { score } = cards(rows.map((r) => epic(r.id, `Epic ${r.id}`, r.days, r.first, r.total, finite(round1(r.days / (r.first / r.total))))));
    expect(rows.map((r) => numbersIn(score(r.id)!))).toEqual([[6], [9], [15]]);
  });

  it('a row with first-time count 0 is "all sent back" on its card', () => {
    const { score } = cards([epic('e1', 'None', 4, 0, 2, SENT_BACK)]);
    expect(score('e1')).toContain('all sent back');
  });
});
