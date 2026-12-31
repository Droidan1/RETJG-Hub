// retjg-paisley: a read-only door to three tables in Paisley's database, for the Hub's ATS page: GET /committed (what SAP
// has committed in RM1) and GET /types?items=1,2,3 (those items' WMS types).
// It has no public address (workers_dev and preview_urls are off, no route): only the Hub's worker reaches it, through
// its PAISLEY service binding. Separate from the Hub's worker because a Postgres driver needs nodejs_compat, and
// turning that on there would change the runtime under everything else.
import { Client } from 'pg';
import { readCommitted, readTypes, itemList } from './read.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url), types = url.pathname === '/types', ids = types && itemList(url.searchParams.get('items'));
    if (request.method !== 'GET' || (!types && url.pathname !== '/committed')) return json({ ok: false, error: 'Not found' }, 404);
    if (types && !ids) return json({ ok: false, error: 'Bad item list' }, 400);
    const db = new Client({ connectionString: env.PAISLEY_DB.connectionString, connectionTimeoutMillis: 10000, query_timeout: 15000 });
    db.on('error', () => {});
    try {
      await db.connect();
      return json(await (types ? readTypes(db, ids) : readCommitted(db)));
    } catch (e) {
      // The code only: a Postgres message can name the user and the host.
      console.error('paisley read failed:', (e && e.code) || 'no code', String((e && e.message) || e).slice(0, 200));
      return json({ ok: false, error: `Paisley's database didn't answer (${(e && e.code) || 'no reply'})` }, 502);
    } finally { await db.end().catch(() => {}); }
  },
};
