/**
 * Colour scales the lenses use, chosen to be readable by colour-blind people and in both themes
 * (docs/codeatlas-starmap/eng-review.md §3; luminance checked with the WCAG formula):
 *   ordered metrics   viridis and cividis — perceptually uniform, lightness rises with the value
 *   hotspots          pale → deep red, lightness FALLS as heat rises, so red is never the only cue
 *   authors           Okabe–Ito (without black, which vanishes on the dark ground), grey for the rest
 */
export const VIRIDIS = ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'];
export const CIVIDIS = ['#00204d', '#414d6b', '#7c7b78', '#bcaf6f', '#ffea46'];
export const HEAT = ['#fff5cc', '#fdae61', '#f46d43', '#d73027', '#a50026'];
export const OKABE_ITO = ['#e69f00', '#56b4e9', '#009e73', '#f0e442', '#0072b2', '#d55e00', '#cc79a7'];
export const OTHER_AUTHOR = '#999999';

const hex2 = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');

/** The colour at t ∈ [0, 1] along a scale: the ends are the scale's own first and last stops. */
export function along(scale: string[], t: number): string {
  if (!(t > 0)) return scale[0];
  if (t >= 1) return scale[scale.length - 1];
  const x = t * (scale.length - 1); const i = Math.floor(x); const k = x - i;
  const a = scale[i]; const b = scale[i + 1];
  const ch = (h: string, j: number) => parseInt(h.slice(1 + j * 2, 3 + j * 2), 16);
  return `#${[0, 1, 2].map((j) => hex2(ch(a, j) + (ch(b, j) - ch(a, j)) * k)).join('')}`;
}
