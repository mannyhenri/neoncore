/** An agent's face: the head and shoulders of the character it has on the map (sheets.ts castCrew), cut from the same sheet. */
import { sheetFor } from './sheets';

const HEAD = 84;   // how much of the drawn cell the portrait shows, in the sheet's pixels

export function AgentPortrait({ character, size = 54 }: { character: string | undefined; size?: number }) {
  const sheet = character ? sheetFor(character) : null;
  const idle = sheet?.rows.idle;
  if (!sheet || !idle) return null;
  const k = size / HEAD;
  const rows = Math.max(...Object.values(sheet.rows).map((r) => r?.row ?? 0)) + 1;
  return (
    <span data-agent-portrait={character} aria-hidden="true" className="block shrink-0 rounded-[10px] border border-white/[0.14] bg-[radial-gradient(circle_at_50%_30%,#22324f,#0b1322)]"
      style={{
        width: size, height: size, backgroundImage: `url(${sheet.src}), radial-gradient(circle at 50% 30%, #2A3C5E, #0B1322)`, backgroundRepeat: 'no-repeat',
        backgroundSize: `${sheet.frameW * idle.frames * k}px ${sheet.frameH * rows * k}px, 100% 100%`,
        backgroundPosition: `${-(sheet.frameW - HEAD) / 2 * k}px ${-((idle.row + idle.top) * sheet.frameH - 6) * k}px, 0 0`,
      }} />
  );
}
