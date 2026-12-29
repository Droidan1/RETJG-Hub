// Bargain Lane business-grant enforcement for duplicate-receiving approval PINs.
//
// Verifies that truck-approvers, verifyApproval (via truck-open, truck-pallet-log,
// and truck-pallet-update), set-user-grants, and set-approval-pin enforce active
// Bargain Lane ('bl') grants rather than falling back to raw users.role / users.stores.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  loadWorker, makeEnv, applyMigrationAlters, ctx, req,
  recordStatements, nestedScans, blockNetwork,
} from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

blockNetwork();
const worker = await loadWorker(repo);

const PEPPER = 'test-pepper-bl-grants';
const hashPin = (pin) => crypto.createHmac('sha256', PEPPER).update(String(pin)).digest('hex');

function setupEnv() {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-031.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(repo, 'migration-065.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(repo, 'migration-118.sql'), 'utf8'));
  applyMigrationAlters(db, repo);
  env.PIN_PEPPER = PEPPER;

  // Give u-staff inventory-receiver edit page access so a dock associate can drive requests.
  db.prepare(`UPDATE users SET name = 'Dock Staff', pages = '{"inventory-receiver":"edit"}' WHERE id = 'u-staff'`).run();

  // Active superuser (no user_grants rows by design) with an approval PIN.
  db.prepare(`UPDATE users SET name = 'Super User', approval_pin_hash = ? WHERE id = 'u-su'`)
    .run(hashPin('246813'));

  // Active BL admin with an approval PIN.
  db.prepare(`UPDATE users SET name = 'BL Admin', approval_pin_hash = ? WHERE id = 'u-admin'`)
    .run(hashPin('357924'));

  // Active BL1 manager with an approval PIN.
  db.prepare(`UPDATE users SET name = 'BL1 Mgr', approval_pin_hash = ? WHERE id = 'u-mgr1'`)
    .run(hashPin('619283'));

  // E-Commerce-only admin: users.role = 'admin', NO 'bl' grant, pre-existing approval PIN.
  db.prepare(
    `INSERT INTO users (id, email, role, stores, status, created_at, name, approval_pin_hash)
     VALUES ('u-ecom-admin', 'ecom-admin@retjg.com', 'admin', NULL, 'active', '2026-01-01', 'Ecom Admin', ?)`
  ).run(hashPin('482917'));
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-ecom-admin', 'ecom', 'admin', NULL)`).run();
  db.prepare(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('sess-u-ecom-admin', 'u-ecom-admin', '2099-01-01T00:00:00.000Z', '2026-01-01')`).run();

  // Manager who starts with BL1 + ecom and an approval PIN; BL grant will be revoked via set-user-grants.
  db.prepare(
    `INSERT INTO users (id, email, role, stores, status, created_at, name, approval_pin_hash)
     VALUES ('u-revoked-mgr', 'revoked-mgr@retjg.com', 'manager', '["BL1"]', 'active', '2026-01-01', 'Revoked Mgr', ?)`
  ).run(hashPin('739154'));
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-revoked-mgr', 'bl', 'manager', '["BL1"]')`).run();
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-revoked-mgr', 'ecom', 'manager', NULL)`).run();

  // Pre-existing revoked manager whose legacy users.stores is still stale '["BL1"]' (no 'bl' grant row).
  db.prepare(
    `INSERT INTO users (id, email, role, stores, status, created_at, name, approval_pin_hash)
     VALUES ('u-stale-revoked', 'stale-revoked@retjg.com', 'manager', '["BL1"]', 'active', '2026-01-01', 'Stale Revoked Mgr', ?)`
  ).run(hashPin('814629'));
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-stale-revoked', 'ecom', 'manager', NULL)`).run();

  // Hybrid user: users.role = 'admin' (from ecom) + BL manager scoped ONLY to BL4.
  // Must NOT approve at BL1 even though users.role is 'admin'.
  db.prepare(
    `INSERT INTO users (id, email, role, stores, status, created_at, name, approval_pin_hash)
     VALUES ('u-hybrid-bl4', 'hybrid-bl4@retjg.com', 'admin', '["BL4"]', 'active', '2026-01-01', 'Hybrid BL4 Mgr', ?)`
  ).run(hashPin('529418'));
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-hybrid-bl4', 'ecom', 'admin', NULL)`).run();
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-hybrid-bl4', 'bl', 'manager', '["BL4"]')`).run();

  // Hybrid user: users.role = 'admin' (from ecom) + BL staff at BL1.
  // Must NOT approve at BL1 or receive a BL approval PIN.
  db.prepare(
    `INSERT INTO users (id, email, role, stores, status, created_at, name, approval_pin_hash)
     VALUES ('u-hybrid-staff', 'hybrid-staff@retjg.com', 'admin', '["BL1"]', 'active', '2026-01-01', 'Hybrid BL Staff', ?)`
  ).run(hashPin('963852'));
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-hybrid-staff', 'ecom', 'admin', NULL)`).run();
  db.prepare(`INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-hybrid-staff', 'bl', 'staff', '["BL1"]')`).run();

  const call = async (url, { user, method = 'GET', body } = {}) => {
    const res = await worker.fetch(req(url, { user, method, body }), env, ctx);
    let json = null;
    try { json = await res.json(); } catch (_) {}
    return { status: res.status, json };
  };

  return { db, env, call };
}

// ── 1. set-user-grants clears users.stores when 'bl' grant is revoked ────────
{
  const { db, call } = setupEnv();

  // An ecom-only admin editing ecom grants (without 'bl' in grantable) must NOT wipe users.stores.
  const ecomEdit = await call('/?action=set-user-grants', {
    user: 'u-ecom-admin', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });
  eq(ecomEdit.status, 200, 'ecom-only admin may update ecom grant');
  eq(db.prepare(`SELECT stores FROM users WHERE id = 'u-revoked-mgr'`).get().stores, '["BL1"]',
     'ecom-only admin does not clear legacy users.stores when bl is not grantable');

  // Superuser revoking 'bl' (leaving only 'ecom') clears users.stores to NULL.
  const revoke = await call('/?action=set-user-grants', {
    user: 'u-su', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });
  eq(revoke.status, 200, 'superuser revokes bl grant');
  eq(db.prepare(`SELECT stores FROM users WHERE id = 'u-revoked-mgr'`).get().stores, null,
     'revoking bl grant clears legacy users.stores to NULL');
}

// ── 2. set-approval-pin rejects non-BL and non-approving-BL accounts ─────────
{
  const { db, call } = setupEnv();
  await call('/?action=set-user-grants', {
    user: 'u-su', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });

  // Clear existing hashes to verify failed attempts write nothing.
  db.prepare(`UPDATE users SET approval_pin_hash = NULL WHERE id IN ('u-ecom-admin', 'u-hybrid-staff')`).run();

  const rEcom = await call('/?action=set-approval-pin', {
    user: 'u-su', method: 'POST', body: { id: 'u-ecom-admin', pin: '482917' },
  });
  eq(rEcom.status, 400, 'set-approval-pin rejects ecom-only admin');
  eq(rEcom.json?.code, 'NOT_AN_APPROVER', 'ecom-only admin rejected as NOT_AN_APPROVER');
  eq(db.prepare(`SELECT approval_pin_hash AS h FROM users WHERE id = 'u-ecom-admin'`).get().h, null,
     'ecom-only admin hash remains NULL');

  const rRevoked = await call('/?action=set-approval-pin', {
    user: 'u-su', method: 'POST', body: { id: 'u-revoked-mgr', pin: '739154' },
  });
  eq(rRevoked.status, 400, 'set-approval-pin rejects revoked-bl manager');
  eq(rRevoked.json?.code, 'NOT_AN_APPROVER', 'revoked-bl manager rejected as NOT_AN_APPROVER');

  // Revoking (pin: null) a stale PIN on a revoked-bl manager is still allowed.
  const rClear = await call('/?action=set-approval-pin', {
    user: 'u-su', method: 'POST', body: { id: 'u-revoked-mgr', pin: null },
  });
  eq(rClear.status, 200, 'set-approval-pin still allows revoking a stale PIN with pin: null');
  eq(db.prepare(`SELECT approval_pin_hash AS h FROM users WHERE id = 'u-revoked-mgr'`).get().h, null,
     'stale PIN hash is cleared');

  // Hybrid ecom admin + BL staff is rejected because BL role is staff.
  const rHybridStaff = await call('/?action=set-approval-pin', {
    user: 'u-su', method: 'POST', body: { id: 'u-hybrid-staff', pin: '963852' },
  });
  eq(rHybridStaff.status, 400, 'set-approval-pin rejects ecom admin whose BL role is staff');
  eq(rHybridStaff.json?.code, 'NOT_AN_APPROVER', 'BL staff rejected as NOT_AN_APPROVER');

  // Active superuser, BL admin, and BL manager are allowed.
  eq((await call('/?action=set-approval-pin', { user: 'u-su', method: 'POST', body: { id: 'u-su', pin: '246813' } })).status, 200,
     'set-approval-pin allows active superuser');
  eq((await call('/?action=set-approval-pin', { user: 'u-su', method: 'POST', body: { id: 'u-admin', pin: '357924' } })).status, 200,
     'set-approval-pin allows BL admin');
  eq((await call('/?action=set-approval-pin', { user: 'u-admin', method: 'POST', body: { id: 'u-mgr1', pin: '619283' } })).status, 200,
     'set-approval-pin allows BL manager');
}

// ── 3. truck-approvers filters by BL grants, role, and store (no nested scans)
{
  const { db, env, call } = setupEnv();
  await call('/?action=set-user-grants', {
    user: 'u-su', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });

  const sqls = recordStatements(env);
  const approvers = await call('/?action=truck-approvers&store=BL1', { user: 'u-staff', method: 'GET' });
  eq(approvers.status, 200, 'truck-approvers returns 200');
  const names = approvers.json?.names || [];

  ok(!names.includes('Ecom Admin'), 'truck-approvers excludes ecom-only admin');
  ok(!names.includes('Revoked Mgr'), 'truck-approvers excludes revoked-bl manager');
  ok(!names.includes('Stale Revoked Mgr'), 'truck-approvers excludes stale-stores revoked-bl manager');
  ok(!names.includes('Hybrid BL4 Mgr'), 'truck-approvers excludes BL4 manager with users.role=admin at BL1');
  ok(!names.includes('Hybrid BL Staff'), 'truck-approvers excludes BL staff with users.role=admin');

  ok(names.includes('Super User'), 'truck-approvers includes active superuser');
  ok(names.includes('BL Admin'), 'truck-approvers includes active BL admin');
  ok(names.includes('BL1 Mgr'), 'truck-approvers includes BL1-scoped BL manager');

  // Hybrid BL4 manager SHOULD appear at BL4.
  const bl4 = await call('/?action=truck-approvers&store=BL4', { user: 'u-su', method: 'GET' });
  ok((bl4.json?.names || []).includes('Hybrid BL4 Mgr'), 'truck-approvers includes Hybrid BL4 Mgr at BL4');

  const badPlans = nestedScans(db, sqls);
  eq(badPlans.length, 0, `truck-approvers query has no nested scans (${badPlans.join('; ')})`);
}

// ── 4. truck-open rejects non-BL / revoked-BL approvers, accepts valid BL ones
{
  const { db, call } = setupEnv();
  await call('/?action=set-user-grants', {
    user: 'u-su', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });

  // Seed a closed truck with BOL-TEST-001 at BL1 so opening another triggers DUPLICATE_BOL.
  db.prepare(
    `INSERT INTO trucks (store, bol_no, ship_from, opened_by, opened_at, closed_at)
     VALUES ('BL1', 'BOL-TEST-001', 'RM1', 'tester', '2026-10-01T00:00:00Z', '2026-10-01T01:00:00Z')`
  ).run();

  for (const [label, name, pin] of [
    ['ecom-only admin', 'Ecom Admin', '482917'],
    ['revoked-bl manager', 'Revoked Mgr', '739154'],
    ['stale-stores revoked-bl manager', 'Stale Revoked Mgr', '814629'],
    ['BL4 manager with users.role=admin', 'Hybrid BL4 Mgr', '529418'],
    ['BL staff with users.role=admin', 'Hybrid BL Staff', '963852'],
  ]) {
    const dup = await call('/?action=truck-open', {
      user: 'u-staff', method: 'POST',
      body: { store: 'BL1', bol_no: 'BOL-TEST-001', ship_from: 'RM1', approval: { name, pin, reason: 'test' } },
    });
    eq(dup.status, 409, `truck-open rejects ${label}`);
    eq(dup.json?.code, 'DUPLICATE_BOL', `truck-open returns DUPLICATE_BOL for ${label}`);
    eq(dup.json?.approval?.code, 'BAD_APPROVAL', `truck-open returns BAD_APPROVAL for ${label}`);
  }

  // Valid approvers succeed (close truck between each open).
  for (const [label, name, pin] of [
    ['active superuser', 'Super User', '246813'],
    ['BL admin', 'BL Admin', '357924'],
    ['BL1 manager', 'BL1 Mgr', '619283'],
  ]) {
    const open = await call('/?action=truck-open', {
      user: 'u-staff', method: 'POST',
      body: { store: 'BL1', bol_no: 'BOL-TEST-001', ship_from: 'RM1', approval: { name, pin, reason: label } },
    });
    eq(open.status, 200, `truck-open accepts ${label}`);
    db.prepare(`UPDATE trucks SET closed_at = '2026-10-01T02:00:00Z' WHERE id = ?`).run(open.json.id);
  }
}

// ── 5. truck-pallet-log & truck-pallet-update enforce BL grants ──────────────
{
  const { db, call } = setupEnv();
  await call('/?action=set-user-grants', {
    user: 'u-su', method: 'POST',
    body: { id: 'u-revoked-mgr', grants: [{ business_id: 'ecom', role: 'manager', units: null }] },
  });

  db.prepare(
    `INSERT INTO trucks (store, bol_no, ship_from, opened_by, opened_at, closed_at)
     VALUES ('BL1', 'BOL-PALLET-1', 'RM1', 'tester', '2026-10-01T00:00:00Z', NULL)`
  ).run();
  const truckId = db.prepare('SELECT last_insert_rowid() AS id').get().id;

  const first = await call('/?action=truck-pallet-log', {
    user: 'u-staff', method: 'POST',
    body: { truck_id: truckId, barcode: 'BC-DUP-001', item_no: '50201', pallet_name: 'TEST PALLET', units: 10 },
  });
  eq(first.status, 200, 'initial pallet logs cleanly');

  const second = await call('/?action=truck-pallet-log', {
    user: 'u-staff', method: 'POST',
    body: { truck_id: truckId, barcode: 'BC-OTHER-002', item_no: '50202', pallet_name: 'OTHER PALLET', units: 5 },
  });
  eq(second.status, 200, 'second distinct pallet logs cleanly');

  // truck-pallet-log duplicate barcode checks
  for (const [label, name, pin] of [
    ['ecom-only admin', 'Ecom Admin', '482917'],
    ['revoked-bl manager', 'Revoked Mgr', '739154'],
    ['stale-stores revoked-bl manager', 'Stale Revoked Mgr', '814629'],
  ]) {
    const r = await call('/?action=truck-pallet-log', {
      user: 'u-staff', method: 'POST',
      body: {
        truck_id: truckId, barcode: 'BC-DUP-001', item_no: '50201', pallet_name: 'TEST PALLET', units: 10,
        approval: { name, pin, reason: 'test' },
      },
    });
    eq(r.status, 409, `truck-pallet-log rejects ${label}`);
    eq(r.json?.code, 'DUPLICATE_BARCODE', `truck-pallet-log returns DUPLICATE_BARCODE for ${label}`);
    eq(r.json?.approval?.code, 'BAD_APPROVAL', `truck-pallet-log returns BAD_APPROVAL for ${label}`);
  }

  const okLog = await call('/?action=truck-pallet-log', {
    user: 'u-staff', method: 'POST',
    body: {
      truck_id: truckId, barcode: 'BC-DUP-001', item_no: '50201', pallet_name: 'TEST PALLET', units: 10,
      approval: { name: 'BL1 Mgr', pin: '619283', reason: 'verified' },
    },
  });
  eq(okLog.status, 200, 'truck-pallet-log accepts BL1-scoped BL manager');

  // truck-pallet-update duplicate barcode checks (editing second pallet to collide with BC-DUP-001)
  for (const [label, name, pin] of [
    ['ecom-only admin', 'Ecom Admin', '482917'],
    ['revoked-bl manager', 'Revoked Mgr', '739154'],
    ['stale-stores revoked-bl manager', 'Stale Revoked Mgr', '814629'],
  ]) {
    const r = await call('/?action=truck-pallet-update', {
      user: 'u-staff', method: 'POST',
      body: {
        id: second.json.id, barcode: 'BC-DUP-001', item_no: '50202', pallet_name: 'OTHER PALLET', units: 5,
        approval: { name, pin, reason: 'test' },
      },
    });
    eq(r.status, 409, `truck-pallet-update rejects ${label}`);
    eq(r.json?.code, 'DUPLICATE_BARCODE', `truck-pallet-update returns DUPLICATE_BARCODE for ${label}`);
    eq(r.json?.approval?.code, 'BAD_APPROVAL', `truck-pallet-update returns BAD_APPROVAL for ${label}`);
  }

  const okUpdate = await call('/?action=truck-pallet-update', {
    user: 'u-staff', method: 'POST',
    body: {
      id: second.json.id, barcode: 'BC-DUP-001', item_no: '50202', pallet_name: 'OTHER PALLET', units: 5,
      approval: { name: 'BL Admin', pin: '357924', reason: 'verified' },
    },
  });
  eq(okUpdate.status, 200, 'truck-pallet-update accepts BL admin');
}

// ── 6. verifyApproval fails closed on D1 error in loadGrants ─────────────────
{
  const { db, env, call } = setupEnv();
  db.prepare(
    `INSERT INTO trucks (store, bol_no, ship_from, opened_by, opened_at, closed_at)
     VALUES ('BL1', 'BOL-ERR-001', 'RM1', 'tester', '2026-10-01T00:00:00Z', '2026-10-01T01:00:00Z')`
  ).run();

  // Simulate a transient D1 failure when loadGrants queries user_grants for the approver
  // (after auth for u-staff has already succeeded).
  const origPrepare = env.DB.prepare.bind(env.DB);
  let grantQueries = 0;
  env.DB.prepare = (sql) => {
    if (/FROM user_grants g JOIN businesses b/i.test(sql)) {
      grantQueries++;
      if (grantQueries >= 2) {
        return {
          bind: () => ({
            all: async () => { throw new Error('D1 transient failure'); },
          }),
        };
      }
    }
    return origPrepare(sql);
  };

  const r = await call('/?action=truck-open', {
    user: 'u-staff', method: 'POST',
    body: {
      store: 'BL1', bol_no: 'BOL-ERR-001', ship_from: 'RM1',
      approval: { name: 'BL1 Mgr', pin: '619283', reason: 'db error test' },
    },
  });
  eq(r.status, 500, 'verifyApproval fails closed (500) when loadGrants hits a D1 error');
}

console.log(`\n  ${pass} passed, ${fail} failed`);
if (fail || pass === 0) process.exit(1);
