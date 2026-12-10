import assert from 'node:assert/strict';
import { readPublicPage } from '../src/lib/buzzy/pageShare';
const snapshot = {v: 1, title: 'Secret', cards: [], messages: []};
let mode = 'open';
const sql = (async (strings: TemplateStringsArray) => {
  const query = strings.join('?');
  if (query.includes('buzzy_page_shares')) return [{ snapshot, search_blocked: false, revoked_at: null, user_id: 'owner', mode }];
  if (query.includes('buzzy_privacy_mode')) return [{mode}];
  throw new Error(query);
}) as any;
async function main() {
  const token = 'ps_' + 'a'.repeat(43);
  assert.equal((await readPublicPage(sql, token)).status, 200);
  for (mode of ['advocate', 'lockdown']) assert.equal((await readPublicPage(sql, token)).status, 410);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
