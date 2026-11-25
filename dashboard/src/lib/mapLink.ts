/**
 * A link to one CodeAtlas map: `#map/<id>`. "Map this repo" sets it; App switches to the Maps view
 * for it (on load and on hashchange, like the project links); the Maps panel focuses that map.
 */
export const mapHash = (id: string): string => `#map/${encodeURIComponent(id)}`;

export function mapIdFromHash(hash: string): string | null {
  const m = /^#map\/(.+)$/.exec(hash ?? '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/** A link to one map in the Atlas (the starmap): `#atlas/<id>`. */
export const atlasHash = (id: string): string => `#atlas/${encodeURIComponent(id)}`;

export function atlasIdFromHash(hash: string): string | null {
  const m = /^#atlas\/(.+)$/.exec(hash ?? '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}
