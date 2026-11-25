/**
 * CodeAtlas acceptance tests: a throwaway world. IMPORT THIS FIRST in every test file, before
 * anything that opens the NeonCore database or the atlas store (ESM imports run in order).
 *
 *   NEONCORE_DB_PATH    the server's SQLite database (as server/test/helpers/isolated-db.ts does)
 *   NEONCORE_ATLAS_DIR  where atlases and git-URL clones live. The default is ~/.neoncore/atlas;
 *                       the product MUST honour this variable, so tests never touch the real home.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ACC_BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codeatlas-acc-')));
process.env.NEONCORE_DB_PATH = path.join(ACC_BASE, 'neoncore-test.db');
process.env.NEONCORE_ATLAS_DIR = path.join(ACC_BASE, 'atlas');
process.env.NODE_ENV = 'test';
