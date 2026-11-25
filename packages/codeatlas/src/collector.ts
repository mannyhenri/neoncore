/**
 * THE RUNNER'S COLLECTOR — what a runner on another machine runs (scripts/build-codeatlas-runner.mjs
 * bundles this file into agent/runner/codeatlas/collector.mjs). Collection and fingerprinting only:
 * no store, no SQLite, nothing native. The runner sends back the records; the server writes them.
 */
export { collect, type Collected } from './collect.ts';
export { fingerprint, fingerprintKey, type Fingerprint } from './fingerprint.ts';
export { setGrammarDir } from './parser.ts';
export { SCHEMA_VERSION, type AtlasRecords } from './records.ts';
