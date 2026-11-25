/**
 * The two ranking rules every reader of a map agrees on — the history miner and the atlas store use
 * these, so the rule lives in one place.
 *   hotspots      commits × complexity, highest first, files that never changed left out
 *   single-author files with exactly one distinct author
 */
export function rankHotspots(files: { file: string; commits: number; complexity: number }[]): { file: string; score: number }[] {
  return files
    .map((f) => ({ file: f.file, score: f.commits * f.complexity }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}

export function singleAuthorFiles(files: { file: string; authors: number }[]): string[] {
  return files.filter((f) => f.authors === 1).map((f) => f.file);
}
