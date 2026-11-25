/**
 * Symbol names never carry source text (review P1: no source text leaves a remote machine, and every
 * symbol id goes into the records a runner sends). SET-BASED over every form a class member's name can
 * take, plus the other declared names: a name is kept only in the form the resolver can name too.
 *   identifier / #private  kept as written
 *   'string'               its value, without the quotes (the resolver names it the same way)
 *   [computed] / 42        no symbol: an expression is code, not a name, and the resolver cannot name it
 * Every symbol id is checked for the planted secret, and so is the whole collected record.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProject } from '../src/project.ts';
import { collect } from '../src/collect.ts';

const SECRET = 'SYMBOL_NAME_SECRET_c41e';
const SOURCE = `export class Vault {
  plain(): number { return 1; }
  #priv(): number { return 2; }
  'quoted name'(): number { return 3; }
  [(() => { /* ${SECRET} */ return 'open'; })()](): number { return 4; }
  get [\`k\${'${SECRET}'}\`](): number { return 5; }
  42(): number { return 6; }
}
const o = { a: 1 };
export const { a = (() => '${SECRET}')() } = o;
export function free(): number { return new Vault().plain(); }
`;

describe('symbol names carry no source text', () => {
  const MEMBER_FORMS: [string, string | null][] = [
    ['identifier', 'Vault.plain'],
    ['#private', 'Vault.#priv'],
    ['string literal', 'Vault.quoted name'],
    ['computed', null],
    ['computed accessor', null],
    ['number', null],
  ];

  it('every member-name form: kept as the resolver names it, or no symbol at all', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-names-')));
    fs.writeFileSync(path.join(root, 'v.ts'), SOURCE);
    const project = await loadProject(root);
    const ids = project.facts('v.ts')!.symbols.map((s) => s.id.slice('v.ts#'.length)).sort();
    const expected = ['Vault', 'free', ...MEMBER_FORMS.map(([, id]) => id).filter((id): id is string => id !== null)].sort();
    expect(ids).toEqual(expected);
    for (const id of ids) expect(id, id).not.toMatch(new RegExp(`${SECRET}|[()\\[\\]{}'"\`]|/\\*`));
  });

  it('the collected records (what a runner sends) never contain the planted source text', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-names-')));
    fs.writeFileSync(path.join(root, 'v.ts'), SOURCE);
    const { records } = await collect(root);
    expect(JSON.stringify(records)).not.toContain(SECRET);
    expect(records.symbols.length).toBeGreaterThan(0);
  });
});
