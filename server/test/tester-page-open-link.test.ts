/**
 * THE TESTER PAGE NEVER OFFERS A LINK THAT ONLY WORKS ON THE OWNER'S MAC.
 *
 * "Open the app" used the project's app address as it was typed — for Gridlight Work that was
 * http://127.0.0.1:7400, the owner's dev server. On a tester's machine (or with that server off)
 * the button opened "This site can't be reached". The working links are the ones the page loads
 * itself: "Open it to test" on a round and "Try it" on a preview.
 *
 *   7 addresses that mean "this machine"   no button
 *   3 addresses a tester can reach          the button, with their token
 */
import './helpers/isolated-db.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testerPage } from '../src/lib/tester/page.ts';

const page = (appUrl: string) => testerPage({ projectName: 'App', testerName: 'Rae', appUrl, token: 'tok-1' });

test('open link: an address on the owner\'s own machine is not offered to a tester', () => {
  const LOCAL = ['http://127.0.0.1:7400', 'http://localhost:5173/work', 'http://127.0.0.2/', 'http://[::1]:3000', 'http://0.0.0.0:8080', 'https://LOCALHOST', 'not a url'];
  assert.equal(LOCAL.length, 7);
  for (const u of LOCAL) assert.doesNotMatch(page(u), />Open the app</, u);

  const REACHABLE = ['https://app.example.com', 'http://192.168.2.14:7400/work', 'https://x.trycloudflare.com/?a=1'];
  for (const u of REACHABLE) {
    const html = page(u);
    assert.match(html, />Open the app</, u);
    assert.match(html, /nc_tester=tok-1/, u);
  }
  assert.doesNotMatch(page(''), />Open the app</);
});
