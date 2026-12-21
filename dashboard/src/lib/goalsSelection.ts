/**
 * What the Goals view is showing, kept in the URL so a goal, its briefing and its scout reports
 * are addressable and survive a refresh:
 *
 *   #goals                         the deck: every goal, its measure and whether it is moving
 *   #goals/new                     a new goal: the briefing with the captain
 *   #goals/briefing/<briefingId>   a goal briefing in progress
 *   #goals/<goalId>                one goal's page
 *   #goals/<goalId>/briefing       the briefing reopened for a goal that exists
 *   #goals/<goalId>/reports        its scout reports
 *
 * `#goal/<id>` and `#goal=<id>` are older links to a FEATURE (lib/projectSelection.ts), so this
 * view answers only the plural.
 */
export type GoalsRoute =
  | { screen: 'deck' }
  | { screen: 'new' }
  | { screen: 'briefing'; briefingId: string }
  | { screen: 'goal'; goalId: string }
  | { screen: 'reopen'; goalId: string }
  | { screen: 'reports'; goalId: string };

function decode(raw: string): string | null {
  try { return decodeURIComponent(raw) || null; } catch { return null; }
}

/** Read a route out of `location.hash`. Null for anything that is not a goals link. */
export function parseGoalsHash(hash: string): GoalsRoute | null {
  if (/^#goals\/?$/.test(hash)) return { screen: 'deck' };
  if (/^#goals\/new\/?$/.test(hash)) return { screen: 'new' };
  const b = hash.match(/^#goals\/briefing\/([^/]+)\/?$/);
  if (b) { const id = decode(b[1]); return id ? { screen: 'briefing', briefingId: id } : null; }
  const m = hash.match(/^#goals\/([^/]+)(?:\/(briefing|reports))?\/?$/);
  if (!m) return null;
  const goalId = decode(m[1]);
  if (!goalId) return null;
  return m[2] === 'briefing' ? { screen: 'reopen', goalId } : m[2] === 'reports' ? { screen: 'reports', goalId } : { screen: 'goal', goalId };
}

export function goalsHash(route: GoalsRoute = { screen: 'deck' }): string {
  switch (route.screen) {
    case 'deck': return '#goals';
    case 'new': return '#goals/new';
    case 'briefing': return `#goals/briefing/${encodeURIComponent(route.briefingId)}`;
    case 'goal': return `#goals/${encodeURIComponent(route.goalId)}`;
    case 'reopen': return `#goals/${encodeURIComponent(route.goalId)}/briefing`;
    case 'reports': return `#goals/${encodeURIComponent(route.goalId)}/reports`;
  }
}

/** Is this hash something the Goals view answers? (App switches to the view for it.) */
export const isGoalsHash = (hash: string): boolean => parseGoalsHash(hash) !== null;
