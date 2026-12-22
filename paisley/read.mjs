// What the Hub takes from Paisley: SAP's committed quantity per item in RM1. Nothing else leaves this worker.
//
// `item_inventory` is a copy of SAP's stock, one row per item per warehouse. Paisley empties it and refills it row
// by row every 15 minutes (:00, :15, :30, :45, done about two minutes later), so `loadedAt` and `rows` go along
// with the numbers and the Hub decides whether it caught a half-filled table (worker.js syncAtsCommitted).
// 🔑 The column really is spelled `commited`. 🛑 `on_hand` is left out on purpose: SAP's on-hand disagrees with
// SkuStack, which is what the ATS page counts.
export const SAP_WAREHOUSE = 'RM1';
// One statement, so it is one moment in time. now() also keeps Hyperdrive from answering out of its cache.
export const SQL = 'SELECT now() AS read_at, item_code, whs_code, commited, uom, created_at FROM item_inventory WHERE deleted_at IS NULL';

export async function readCommitted(db) {
  await db.query('BEGIN TRANSACTION READ ONLY');
  try {
    // The login cannot write either; this is a second lock on the same door.
    const ro = (await db.query('SHOW transaction_read_only')).rows[0];
    if (!ro || ro.transaction_read_only !== 'on') throw Object.assign(new Error('not read-only'), { code: 'NOT_READ_ONLY' });
    await db.query("SET LOCAL statement_timeout = '10s'");
    const { rows } = await db.query(SQL);
    const items = {};
    let loaded = 0;
    for (const r of rows) {
      loaded = Math.max(loaded, new Date(r.created_at).getTime());
      const id = String(r.item_code ?? '').trim();
      if (!id || r.whs_code !== SAP_WAREHOUSE) continue;
      const it = items[id] || (items[id] = { committed: 0, uom: String(r.uom ?? '').trim() });
      it.committed += Number(r.commited) || 0;
    }
    return { ok: true, readAt: rows.length ? new Date(rows[0].read_at).toISOString() : null, loadedAt: loaded ? new Date(loaded).toISOString() : null, rows: rows.length, items };
  } finally { await db.query('ROLLBACK').catch(() => {}); }
}
