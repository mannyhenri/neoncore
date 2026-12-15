/**
 * The tester loop's clock: every 15 s, new feedback gets its classify request and queued requests
 * go when their cartridge is free; every hour, finished items get their close date and screenshots
 * older than 90 days after close are deleted.
 */
import { sweepTesterRequests } from './classify.js';
import { markClosed } from './groups.js';
import { sweepRetention } from './store.js';
import { sweepPreviews } from './previews.js';
import { deliveryOf, deliverPreview } from './hub.js';
import { onFeatureDelivered } from '../goal-pilot-runner.js';

let hooked = false;
/** A feature finished (its branch pushed): its preview starts here, or on the project's hub. */
export function hookPreviews(): void {
  if (hooked) return;
  hooked = true;
  onFeatureDelivered((pilotId) => {
    const d = deliveryOf(pilotId);
    if (!d) return;
    void deliverPreview(d).then((out) => {
      for (const o of out) {
        if (o.where === 'none') continue;
        if (o.error) console.warn(`[tester] preview of "${d.featureName}" (${o.where}): ${o.error}`);
        else console.log(`[tester] preview of "${d.featureName}" started ${o.where === 'hub' ? 'on the hub' : 'here'}`);
      }
    });
  });
}

let timers: NodeJS.Timeout[] = [];

export function startTesterEngine(): void {
  if (timers.length) return;
  const tick = () => { try { sweepTesterRequests(); } catch (err) { console.warn('[tester] sweep:', err instanceof Error ? err.message : err); } };
  const hourly = () => {
    try {
      markClosed();
      const n = sweepRetention();
      if (n) console.log(`[tester] deleted ${n} screenshot(s) of items closed over 90 days ago`);
    } catch (err) { console.warn('[tester] retention:', err instanceof Error ? err.message : err); }
  };
  const previews = () => { sweepPreviews().catch((err) => console.warn('[tester] previews:', err instanceof Error ? err.message : err)); };
  hookPreviews();
  timers = [setInterval(tick, 15_000), setInterval(hourly, 3_600_000), setInterval(previews, 5 * 60_000)];
  for (const t of timers) t.unref?.();
  setTimeout(() => { tick(); hourly(); previews(); }, 5_000).unref?.();
}

export function stopTesterEngine(): void { for (const t of timers) clearInterval(t); timers = []; }
