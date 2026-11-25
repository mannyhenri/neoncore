/**
 * THE WORKER — the child process the NeonCore server spawns, one per map job, so a huge or hostile repo
 * can be timed out and killed without taking the server with it.
 *   in   ONE JSON object on stdin: { repoPath, atlasPath } maps that folder (incrementally, indexRepo);
 *        { records, atlasPath } writes records a runner collected on another machine (no repo is read);
 *        { fingerprint: repoPath } answers that repo's current fingerprint key and maps nothing (the
 *        server compares it with the map's row before deciding to re-map on open)
 *   out  ONE JSON line on stdout — { ok: true, status, parsed, ...the summary the server keeps in its
 *        row } or { ok: false, error } with exit code 1. Nothing else ever goes to stdout.
 * Run as `node dist/worker.js`, or `node --import tsx src/worker.ts` in development.
 */
import { pathToFileURL } from 'node:url';
// Only the light modules are imported up front: a fingerprint job (every map open) must not load the
// engine (typescript, tree-sitter, SQLite). Map and records jobs import it when they run.
import { fingerprint, fingerprintKey } from './fingerprint.ts';
import { SCHEMA_VERSION, type AtlasRecords } from './records.ts';

/** `source` (what the server maps) is written into the atlas meta for both job kinds. */
export interface WorkerJob { repoPath?: string; records?: AtlasRecords; atlasPath: string; fingerprint?: string; source?: unknown }
export interface WorkerResult {
  ok: true; status: 'ready' | 'up-to-date'; parsed: string[];
  summary: { files: number; symbols: number; connections: number };
  builtFrom: { commit: string | null }; fingerprint: string; warnings: string[];
  cycles: string[][]; hotspots: { file: string; score: number }[];
  hiddenCoupling: { a: string; b: string; support: number; together: number }[]; singleAuthor: string[];
}

const HOTSPOTS_KEPT = 20;

function checkRecords(r: unknown): AtlasRecords {
  const rec = r as Partial<AtlasRecords> | null;
  if (!rec || typeof rec !== 'object') throw new Error('records must be an object');
  if (rec.schemaVersion !== SCHEMA_VERSION) throw new Error(`records have schema version ${rec.schemaVersion}; this CodeAtlas writes version ${SCHEMA_VERSION}: update the runner`);
  for (const k of ['files', 'symbols', 'edges', 'commits', 'changes', 'coupling'] as const) if (!Array.isArray(rec[k])) throw new Error(`records.${k} must be a list`);
  if (!rec.meta || typeof rec.meta !== 'object') throw new Error('records.meta is missing');
  return rec as AtlasRecords;
}

export async function runJob(job: WorkerJob): Promise<WorkerResult> {
  if (!job || typeof job !== 'object') throw new Error('the job must be a JSON object');
  if (typeof job.atlasPath !== 'string' || !job.atlasPath) throw new Error('the job has no atlasPath');
  const hasRepo = typeof job.repoPath === 'string' && !!job.repoPath;
  if (hasRepo && job.records !== undefined) throw new Error('give repoPath or records, not both');
  if (!hasRepo && job.records === undefined) throw new Error('the job needs repoPath or records');

  const { indexRepo, readAtlas, writeRecords } = await import('./index.ts');
  let status: WorkerResult['status'] = 'ready';
  let parsed: string[] = [];
  if (hasRepo) ({ status, parsed } = await indexRepo(job.repoPath!, job.atlasPath, { source: job.source }));
  else {
    const records = checkRecords(job.records);
    if (job.source !== undefined) records.meta = { ...records.meta, source: job.source };
    writeRecords(job.atlasPath, records);
  }

  const a = readAtlas(job.atlasPath);
  return {
    ok: true, status, parsed, summary: a.summary, builtFrom: a.builtFrom, fingerprint: a.fingerprint, warnings: a.warnings,
    cycles: a.cycles, hotspots: a.hotspots.slice(0, HOTSPOTS_KEPT), hiddenCoupling: a.hiddenCoupling, singleAuthor: a.singleAuthor,
  };
}

async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let out: WorkerResult | { ok: true; fingerprint: string } | { ok: false; error: string };
  try {
    let job: WorkerJob;
    try { job = JSON.parse(input); } catch { throw new Error('the job on stdin is not valid JSON'); }
    out = typeof job?.fingerprint === 'string'
      ? { ok: true, fingerprint: fingerprintKey(await fingerprint(job.fingerprint)) }
      : await runJob(job);
  } catch (err) {
    out = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(out.ok ? 0 : 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
