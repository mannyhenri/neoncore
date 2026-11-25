/**
 * One CodeAtlas collect, in a worker thread of the runner (repo-ops.js atlasOp), so a repo that takes
 * too long can be stopped: the runner terminates this thread when its time limit passes. Answers the
 * records as JSON text, or the error.
 */
import { parentPort, workerData } from 'node:worker_threads';

try {
  const m = await import('./codeatlas/collector.mjs');
  m.setGrammarDir(workerData.grammarDir);
  const { records } = await m.collect(workerData.repoPath);
  parentPort.postMessage({ ok: true, text: JSON.stringify(records), schemaVersion: records.schemaVersion });
} catch (err) {
  parentPort.postMessage({ ok: false, error: String((err && err.message) || err) });
}
