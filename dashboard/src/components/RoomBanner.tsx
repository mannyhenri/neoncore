/**
 * A DRAWN ROOM at the head of a window that has no figure of its own: the Guide's archive, the switch room of
 * Settings, the new ground of New Repo (art: scripts/world/build_props.py → public/world/rooms). It fades into
 * the window under it, and what is written on it stands on its darkest part.
 */
import type { ReactNode } from 'react';

export const ROOM_BANNERS = ['guide', 'settings', 'newrepo'] as const;

export function RoomBanner({ room, height, focus = '50% 50%', children }: { room: (typeof ROOM_BANNERS)[number]; height: number; /** Which part shows when it is cropped (CSS object-position). */ focus?: string; children?: ReactNode }) {
  return (
    <div data-room-banner={room} className="relative shrink-0 overflow-hidden" style={{ height }}>
      <img src={`/world/rooms/${room}.jpg`} alt="" draggable={false} className="absolute inset-0 w-full h-full object-cover select-none" style={{ objectPosition: focus }} />
      <div aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(9,14,28,0.15) 0%, rgba(9,14,28,0) 35%, rgba(9,14,28,0.72) 78%, rgb(12,17,32) 100%)' }} />
      {children && <div className="absolute inset-x-0 bottom-0">{children}</div>}
    </div>
  );
}
