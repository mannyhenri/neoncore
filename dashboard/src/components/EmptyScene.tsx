/**
 * NOTHING HERE YET, DRAWN: a small still life over the words that say what would be here
 * (art: scripts/world/build_medals.py → public/world/empty). It never replaces the words.
 */
import type { ReactNode } from 'react';

export const EMPTY_SCENES = ['log', 'cargo', 'drawing', 'launch', 'journey', 'specimen', 'gauge'] as const;
export type EmptySceneId = (typeof EMPTY_SCENES)[number];

export function EmptyScene({ scene, size = 120, children }: { scene: EmptySceneId; size?: number; children: ReactNode }) {
  return (
    <div data-empty-scene={scene} className="flex flex-col items-center text-center gap-3 py-5">
      <img src={`/world/empty/${scene}.png`} alt="" draggable={false} className="w-auto max-w-none select-none opacity-90" style={{ height: size }} />
      <div className="max-w-[560px]">{children}</div>
    </div>
  );
}
