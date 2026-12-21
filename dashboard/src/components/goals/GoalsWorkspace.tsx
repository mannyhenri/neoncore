/**
 * THE GOALS SECTION — above Projects in the left bar. Which screen is up is the address
 * (lib/goalsSelection.ts): the deck, a goal briefing, a goal's page, its scout reports.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Agent, ObjectiveCard, ObjectivePage } from '../../types';
import { api } from '../../lib/api';
import { goalsHash, parseGoalsHash, type GoalsRoute } from '../../lib/goalsSelection';
import { AiWorkingBar } from '../SectionTitle';
import { GoalBriefing } from './GoalBriefing';
import { GoalPage } from './GoalPage';
import { GoalsDeck } from './GoalsDeck';
import { GoalsStage, errText, label, quietBtn } from './GoalsShell';
import { ScoutReportsScreen } from './ScoutReports';

const DECK_POLL_MS = 15_000;
const PAGE_POLL_MS = 8_000;
type Unattached = { id: string; name: string; color: string };

function useGoalsRoute(): GoalsRoute {
  const [route, setRoute] = useState<GoalsRoute>(() => parseGoalsHash(window.location.hash) ?? { screen: 'deck' });
  useEffect(() => {
    const on = () => { const r = parseGoalsHash(window.location.hash); if (r) setRoute(r); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function GoalsWorkspace({ agents }: { agents: Agent[] }) {
  const route = useGoalsRoute();
  const [goals, setGoals] = useState<ObjectiveCard[]>([]);
  const [unattached, setUnattached] = useState<Unattached[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState<ObjectivePage | null>(null);
  const [pageError, setPageError] = useState('');

  const loadDeck = useCallback(async () => {
    try { const r = await api.getObjectives(); setGoals(r.objectives); setUnattached(r.unattached); setError(''); }
    catch (e) { setError(errText(e)); }
    finally { setLoaded(true); }
  }, []);
  useEffect(() => {
    void loadDeck();
    const t = setInterval(() => { void loadDeck(); }, DECK_POLL_MS);
    return () => clearInterval(t);
  }, [loadDeck]);

  const goalId = 'goalId' in route ? route.goalId : null;
  const loadPage = useCallback(async () => {
    if (!goalId) return;
    try { setPage(await api.getObjective(goalId)); setPageError(''); }
    catch (e) { setPageError(errText(e)); }
  }, [goalId]);
  useEffect(() => {
    setPage(null); setPageError('');
    if (!goalId) return;
    void loadPage();
    const t = setInterval(() => { void loadPage(); }, PAGE_POLL_MS);
    return () => clearInterval(t);
  }, [goalId, loadPage]);
  const reload = useCallback(() => { void loadDeck(); void loadPage(); }, [loadDeck, loadPage]);

  if (route.screen === 'deck') return <GoalsDeck goals={goals} unattached={unattached} error={error} loaded={loaded} />;
  if (route.screen === 'new') return <GoalBriefing briefingId={null} agents={agents} onChanged={reload} />;
  if (route.screen === 'briefing') return <GoalBriefing briefingId={route.briefingId} agents={agents} onChanged={reload} />;

  const current = page && page.objective.id === goalId ? page : null;
  if (!current) {
    return (
      <GoalsStage screen="loading" captain={{ anim: 'idle', line: pageError ? 'I cannot find that goal' : 'Reading the chart' }}
        bar={<><button type="button" className={quietBtn} onClick={() => { window.location.hash = goalsHash(); }}>‹ Goals</button><div className={label}>Goal</div></>}>
        {pageError ? <p role="alert" className="text-[13px] text-ember-300">{pageError}</p> : <AiWorkingBar label="Reading the goal" />}
      </GoalsStage>
    );
  }
  if (route.screen === 'reopen') return <GoalBriefing briefingId={null} goal={current.objective} agents={agents} onChanged={reload} />;
  if (route.screen === 'reports') return <ScoutReportsScreen page={current} agents={agents} reload={reload} />;
  return <GoalPage key={current.objective.id} page={current} goals={goals} unattached={unattached} agents={agents} reload={reload} />;
}
