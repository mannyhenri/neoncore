// Written by scripts/world/build_poses.py — do not edit by hand.
// The crew's second sheet, one per character: the cycles of anim.ts OPTIONAL_ANIMATIONS, laid out like the first.
export const CREW_POSES: { cell: number; frames: number; rows: readonly string[]; characters: Record<string, { src: string; tops: Record<string, number> }> } = {
  cell: 256,
  frames: 4,
  rows: [],
  characters: {},
};
