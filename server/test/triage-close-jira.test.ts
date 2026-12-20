/**
 * CLOSE IN NEONCORE CLOSES THE TICKET IN JIRA. Requested (the owner, 2026-12-17): "we should be
 * closing the bug on jira too when we click close."
 *
 * SCOPE — what Jira offers from where the ticket stands (6 shapes); JiraClient.close picks one move
 * or none, and never posts a move it was not offered:
 *   1 the source names its done status, and it is offered         that one
 *   2 the source names one that is not offered                    a status in Jira's Done category instead
 *   3 no name; one status in the Done category                    it
 *   4 no name; several in the Done category                       Done, then Closed, then Resolved, before any other
 *   5 no name; several, none with a usual name                    the first offered
 *   6 nothing in the Done category                                no move, answers ''
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { JiraClient } from '../src/lib/triage/jira.ts';

type T = { id: string; name: string; to: { name: string; statusCategory: { key: string } } };
const t = (id: string, name: string, to: string, cat: 'new' | 'indeterminate' | 'done'): T => ({ id, name, to: { name: to, statusCategory: { key: cat } } });
const START = t('11', 'Start', 'In Progress', 'indeterminate');

const SHAPES: { name: string; offered: T[]; preferred?: string; moved: string; id?: string }[] = [
  { name: '1 named and offered', offered: [START, t('21', 'Finish', 'Done', 'done'), t('22', 'Reject', 'Shipped', 'done')], preferred: 'Shipped', moved: 'Shipped', id: '22' },
  { name: '2 named but not offered', offered: [START, t('21', 'Finish', 'Done', 'done')], preferred: 'Shipped', moved: 'Done', id: '21' },
  { name: '3 one done status', offered: [START, t('31', 'Close it', 'Completed', 'done')], moved: 'Completed', id: '31' },
  { name: '4 several: Done first', offered: [START, t('41', 'Reject', "Won't Do", 'done'), t('42', 'Resolve', 'Resolved', 'done'), t('43', 'Finish', 'Done', 'done')], moved: 'Done', id: '43' },
  { name: '5 several, unusual names', offered: [START, t('51', 'Ship', 'Shipped', 'done'), t('52', 'Drop', 'Dropped', 'done')], moved: 'Shipped', id: '51' },
  { name: '6 nothing closes it', offered: [START, t('61', 'Park', 'Backlog', 'new')], moved: '' },
];

test('the scope is 6 shapes', () => assert.equal(SHAPES.length, 6));

for (const shape of SHAPES) {
  test(shape.name, async () => {
    const posted: unknown[] = [];
    const fake = http.createServer((req, res) => {
      let data = ''; req.on('data', (c) => { data += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST') { posted.push(JSON.parse(data)); return res.end(''); }
        res.end(JSON.stringify({ transitions: shape.offered }));
      });
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
    process.env.C_JIRA_EMAIL = 'bot@acme.com'; process.env.C_JIRA_TOKEN = 'x';
    const jira = new JiraClient({ jiraBaseUrl: `http://127.0.0.1:${(fake.address() as { port: number }).port}`, authEnv: { email: 'C_JIRA_EMAIL', token: 'C_JIRA_TOKEN' } });
    try {
      assert.equal(await jira.close('WEB-1', shape.preferred), shape.moved);
      assert.deepEqual(posted, shape.id ? [{ transition: { id: shape.id } }] : []);
    } finally { fake.close(); }
  });
}
