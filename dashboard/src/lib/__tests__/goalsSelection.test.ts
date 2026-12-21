import { describe, it, expect } from 'vitest';
import { goalsHash, isGoalsHash, parseGoalsHash, type GoalsRoute } from '../goalsSelection';
import { isProjectsHash, parseProjectHash } from '../projectSelection';

/** Every screen of the Goals section, once. A new screen with no address fails the round trip below. */
const ROUTES: GoalsRoute[] = [
  { screen: 'deck' },
  { screen: 'new' },
  { screen: 'briefing', briefingId: 'b 1/x' },
  { screen: 'goal', goalId: 'g-1' },
  { screen: 'reopen', goalId: 'g-1' },
  { screen: 'reports', goalId: 'g 1' },
];

describe('the Goals section\'s addresses', () => {
  it('covers the six screens', () => {
    expect(ROUTES.map((r) => r.screen).sort()).toEqual(['briefing', 'deck', 'goal', 'new', 'reopen', 'reports']);
  });

  it.each(ROUTES.map((route) => ({ screen: route.screen, route })))('$screen: its address reads back as itself, and is a Goals address', ({ route }) => {
    const hash = goalsHash(route);
    expect(hash.startsWith('#goals')).toBe(true);
    expect(parseGoalsHash(hash)).toEqual(route);
    expect(isGoalsHash(hash)).toBe(true);
    // With a trailing slash too.
    expect(parseGoalsHash(`${hash}/`)).toEqual(route);
  });

  it.each(['', '#', '#goal/abc', '#goal=abc', '#project/p1', '#project/p1/tab/testers', '#goals/a/b/c', '#goals/g1/unknown', '#goalsX', '#goals/%E0%A4%A'].map((hash) => ({ hash })))(
    '"$hash" is not a Goals address', ({ hash }) => {
      expect(parseGoalsHash(hash)).toBeNull();
      expect(isGoalsHash(hash)).toBe(false);
    });

  it.each(ROUTES.map((route) => ({ screen: route.screen, route })))('$screen: the Projects view does not also answer it', ({ route }) => {
    const hash = goalsHash(route);
    expect(isProjectsHash(hash)).toBe(false);
    expect(parseProjectHash(hash)).toBeNull();
  });
});
