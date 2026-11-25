/** Ownership: each file in its main author's colour, brighter the more of it they wrote. */
import type { Lens } from './lens';
import { rankBy } from './lens';
import { OKABE_ITO, OTHER_AUTHOR } from './palettes';
import type { StarmapPayload } from '@neoncore/client';

/** Authors by how many files they own (then by email): the first seven get Okabe–Ito colours. */
export function authorColours(payload: StarmapPayload): Map<string, string> {
  const owned = new Map<string, number>();
  for (const f of payload.files) if (f.mainAuthor) owned.set(f.mainAuthor, (owned.get(f.mainAuthor) ?? 0) + 1);
  const order = [...owned].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([a]) => a);
  return new Map(order.map((a, i) => [a, OKABE_ITO[i] ?? OTHER_AUTHOR]));
}

export const ownership: Lens = {
  id: 'ownership',
  label: 'Ownership',
  explain: "Each colour is a main author; brighter means more of the file is theirs.",
  kind: 'categorical',
  scale: [...OKABE_ITO, OTHER_AUTHOR],
  value: (f) => f.mainAuthorShare,
  colours(payload) {
    const colourOf = authorColours(payload);
    return {
      colours: payload.files.map((f) => (f.mainAuthor ? colourOf.get(f.mainAuthor)! : OTHER_AUTHOR)),
      brightness: payload.files.map((f) => 0.35 + 0.65 * f.mainAuthorShare),
    };
  },
  ranked: (payload) => rankBy(payload, (f) => (f.mainAuthor ? f.mainAuthorShare : null)),
  arcs: () => [],
  format: (v) => `${Math.round(v * 100)}%`,
  legend: (payload) => [...authorColours(payload)].slice(0, 8).map(([label, colour]) => ({ label, colour })),
};
