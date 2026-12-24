/**
 * The tester loop's clock: every 15 s, new feedback gets its classify request and queued requests
 * go when their cartridge is free; every hour, finished items get their close date and screenshots
 * older than 90 days after close are deleted. Every minute, phones nobody is using are shut down.
 */
import { sweepTesterRequests } from './classify.js';
import { sweepBriefs } from './briefs.js';
import { markClosed } from './groups.js';
import { sweepRetention } from './store.js';
import { sweepPreviews } from './previews.js';
import { sweepSims, cleanupSimsOnBoot } from './sims.js';
import { getPilot } from '../goal-pilot.js';
import { deliverFeatureToTesters, sweepEpicDeliveries } from './epic-delivery.js';
import { heldForEpic, epicOfGoal } from './epic-gate.js';
import { onFeatureDelivered } from '../goal-pilot-runner.js';

let hooked = false;
/**
 * A feature finished (its branch pushed) and its QA passed (lib/qa/delivery-gate.ts holds it until
 * then): its preview starts here, or on the project's hub. A feature of an epic the testers do not
 * have yet starts nothing: the epic goes as one version when it is whole (epic-gate.ts).
 */
export function hookPreviews(): void {
  if (hooked) return;
  hooked = true;
  onFeatureDelivered((pilotId) => {
    const goalId = getPilot(pilotId)?.goalId ?? '';
    const epic = heldForEpic(goalId) ? epicOfGoal(goalId) : null;
    const what = epic ? `epic "${epic.name}"` : `feature ${goalId.slice(0, 8)}`;
    void deliverFeatureToTesters(pilotId).then((out) => {
      if (epic && !out.length) console.log(`[tester] ${what} is not whole yet: nothing is sent to testers`);
      for (const o of out) {
        if (o.where === 'none') continue;
        if (o.error) console.warn(`[tester] preview of ${what} (${o.where}): ${o.error}`);
        else console.log(`[tester] preview of ${what} started ${o.where === 'hub' ? 'on the hub' : 'here'}`);
      }
    }).catch((err) => console.warn(`[tester] sending ${what}:`, err instanceof Error ? err.message : err));
  });
}

let timers: NodeJS.Timeout[] = [];

export function startTesterEngine(): void {
  if (timers.length) return;
  const tick = () => {
    // A feature that reached the testers gets its test brief (lib/tester/briefs.ts) before its requests go out.
    try { sweepBriefs(); } catch (err) { console.warn('[tester] briefs:', err instanceof Error ? err.message : err); }
    try { sweepTesterRequests(); } catch (err) { console.warn('[tester] sweep:', err instanceof Error ? err.message : err); }
  };
  const hourly = () => {
    try {
      markClosed();
      const n = sweepRetention();
      if (n) console.log(`[tester] deleted ${n} screenshot(s) of items closed over 90 days ago`);
    } catch (err) { console.warn('[tester] retention:', err instanceof Error ? err.message : err); }
  };
  // An epic that became whole without a feature finishing just now: QA passed later, a branch got merged.
  const epics = () => { sweepEpicDeliveries().catch((err) => console.warn('[tester] epics:', err instanceof Error ? err.message : err)); };
  const previews = () => { sweepPreviews().catch((err) => console.warn('[tester] previews:', err instanceof Error ? err.message : err)); };
  const phones = () => { sweepSims().catch((err) => console.warn('[tester] phones:', err instanceof Error ? err.message : err)); };
  hookPreviews();
  // Phones a previous run of the hub left behind are not anyone's any more.
  cleanupSimsOnBoot().catch((err) => console.warn('[tester] phones cleanup:', err instanceof Error ? err.message : err));
  timers = [setInterval(tick, 15_000), setInterval(hourly, 3_600_000), setInterval(previews, 5 * 60_000), setInterval(phones, 60_000), setInterval(epics, 60_000)];
  for (const t of timers) t.unref?.();
  // Previews first: until they are adopted, their gates (part of NeonCore) do not answer testers.
  setTimeout(previews, 500).unref?.();
  setTimeout(() => { tick(); hourly(); previews(); epics(); }, 5_000).unref?.();
}

export function stopTesterEngine(): void { for (const t of timers) clearInterval(t); timers = []; }
