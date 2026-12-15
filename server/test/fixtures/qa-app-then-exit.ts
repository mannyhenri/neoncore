/** A server process that has QA start an app, then exits the way SIGTERM's handler does (process.exit). */
import '../helpers/isolated-db.js';
import { ensureApp } from '../../src/lib/qa/app-start.js';

const [port, dir] = process.argv.slice(2);
await ensureApp({
  id: 't-exit', name: 'x', baseUrl: `http://127.0.0.1:${port}`, startCommand: `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(${port})"`,
  startDir: dir, startWaitSec: 20, projectId: '',
} as never);
console.log('APP-UP');
process.exit(0);
