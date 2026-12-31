// The Sellercloud probe (E-Commerce, 2026-11-18): ?action=sellercloud-probe.
//
// WHAT THIS PROTECTS.
//   - Only a signed-in superuser reaches Sellercloud: not an admin who holds E-Commerce, not a
//     Bargain-Lane-only manager, and never the public X-Snapshot-Secret bypass. None of those
//     makes a single call out.
//   - With no login set, nothing is called and the answer says so.
//   - The probe pages correctly (50 a page, stops on a short page / TotalResults), sends the
//     company and date filters, and reports — rather than trusts — whether the company filter
//     held.
//   - A throttle BODY (Sellercloud's only throttle signal) and an expired token are retried.
//   - Nothing about a buyer, the password, or the bearer token is ever in the response.
//   - images=1 (2026-11-18) checks whether this login sees product photos: the catalog's ImageUrl
//     and cost visibility, Sellercloud's image list, and whether a photo opens with NO login — and
//     it never sends the bearer token to a photo host, nor reads the day's orders.
//   - inventory=1 (2026-12-21, the ATS page) reads the RM1 warehouse's stock with GETs only: the
//     warehouses, the saved views (finding the ATS one), that view's products page by page, the
//     RM1/AD1 inventory lists, and per-SKU stock in every warehouse — and no orders.
//   - jobs=1 (2026-12-21) proves the login can list queued export jobs and download one's file
//     (the per-bin "Export Product Warehouse Bins" xlsx) with GETs only, and reports the file's
//     shape — header, row count, rows and quantity per warehouse — never its rows, names or bins,
//     nor who submitted a job.
// A stubbed Sellercloud stands in for jay.api.sellercloud.us; everything else is the real worker.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, blockNetwork, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(repo);
blockNetwork();
const blocked = globalThis.fetch;

const { db, env } = makeEnv(repo);
db.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('ecom','E-Commerce','storefront','sellercloud',1)").run();
db.prepare("INSERT INTO user_grants (user_id,business_id,role,units) VALUES ('u-admin','ecom','admin',NULL)").run();

const PASSWORD = 'pw-not-real-Zq9';
const USERNAME = 'probe-user@example.com';

// ── The fake Sellercloud account ────────────────────────────────────────────
// 163: 120 orders → pages of 50, 50, 20. 110 Completed, 5 Canceled, 5 InProcess; 100 eBay, 20 Amazon.
// 164: none. 165: 3. 166 and 167: 1 each. Every order carries a buyer the Hub must not return.
const buyer = { FirstName: 'Secretfirst', LastName: 'Secretlast', CustomerEmail: 'buyer-secret@example.com',
  ShippingAddress: { Address1: '123 Secretstreet', City: 'Nowhere' }, BillingAddress: { Address1: '9 Billingsecret' } };
const ORDERS = [];
const add = (company, n, extra = {}) => ORDERS.push({ ID: 900000 + ORDERS.length, CompanyID: company,
  TimeOfOrder: `2026-11-17T${String(8 + (n % 12)).padStart(2, '0')}:15:00`, CreatedOn: '2026-11-17T09:00:00',
  StatusCode: 3, OrderSource: 1, GrandTotal: 12.34, TaxTotal: 0.8, ShippingTotal: 5,
  Items: [{ Qty: 2, QtyReturned: n % 40 === 0 ? 1 : 0, TotalRefunded: n % 40 === 0 ? 6 : 0,
    ProductID: 'SKU-' + n, DisplayName: 'Item ' + n, LineTotal: 10, SiteCost: n % 2 ? 2.5 : 0, AverageCost: 2.4, LastCost: 0, ImageURL: n % 3 ? 'https://img.example/x.jpg' : '' }],
  ...buyer, ...extra });
for (let n = 1; n <= 120; n++) add(163, n, { StatusCode: n <= 5 ? -1 : n <= 10 ? 2 : 3, OrderSource: n <= 100 ? 1 : 4 });
for (let n = 1; n <= 3; n++) add(165, n, { GrandTotal: 40 });
add(166, 1, { GrandTotal: 99.99, OrderSource: 42 });
add(167, 1, { GrandTotal: 7.5, OrderSource: 77 });
const COMPANIES = [163, 164, 165, 166, 167, 168, 169].map(id => ({ ID: id, CompanyName: 'Co ' + id, IsDisabled: id > 167 }));

let calls = [], tokenCalls = 0, issued = 0;
const fail401 = { n: 0 }, throttle = { n: 0 };
let ignoreCompanyFilter = false, plRefused = false, plBodies = [], catalogRefused = false, imgFetches = [];
let invViewsRefused = false, methods = [], outputRefused = false;
// A minimal xlsx (a zip): sharedStrings STORED, the sheet DEFLATED, so both methods are read.
function zipOf(files) {
  const locals = [], centrals = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), raw = Buffer.from(f.data), comp = f.deflate ? zlib.deflateRawSync(raw) : raw, method = f.deflate ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const HEAD = ['WarehouseName', 'RegionName', 'BinName', 'LastUpdatedOn', 'ProductID', 'QtyAvailable', 'ProductName', 'IsPrimary', 'UnitCapacity', 'LastUpdatedBy', 'LocationType'];
const SST = [...HEAD, 'RM1-Wholesale', 'AD1', 'Room 2', '50353'];
const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="x" count="${SST.length + 1}">${SST.map(t => `<si><t xml:space="preserve">${t}</t></si>`).join('')}<si><r><t>FG SECRET </t></r><r><t>NAME &amp; CO</t></r></si></sst>`;
const c = (ref, v, t) => t === 'inline' ? `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>` : `<c r="${ref}"${t ? ` t="${t}"` : ''}><v>${v}</v></c>`;
const dataRow = (n, wh, qty, emptyId = false) => `<row r="${n}">${c('A' + n, wh, 's')}${c('B' + n, 13, 's')}${c('C' + n, '1A2' + n, 'inline')}${c('D' + n, 46372.67)}`
  + (emptyId ? `<c r="E${n}" s="2"/>` : c('E' + n, 14, 's')) + `${c('F' + n, qty)}${c('G' + n, SST.length, 's')}</row>`;
const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="x"><sheetData><row r="1" spans="1:11">${HEAD.map((h, i) => c(String.fromCharCode(65 + i) + '1', i, 's')).join('')}</row>`
  + dataRow(2, 11, 10) + dataRow(3, 11, 20) + dataRow(4, 11, 30) + dataRow(5, 12, 5, true) + `</sheetData></worksheet>`;
const XLSX = zipOf([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'xl/sharedStrings.xml', data: sstXml },
  { name: 'xl/worksheets/sheet1.xml', data: sheetXml, deflate: true }]);
const JOBS = [
  { ID: 941472, QueuedJobType: 77, QueuedJobStatus: 3, SubmittedOn: '2026-12-21T07:14:00', CompletedOn: '2026-12-21T07:15:00', OutputFile: '941472.xlsx', SubmittedBy: 'secret-submitter@example.com', UserID: 80245, CompanyID: '168', RelatedTaskID: 0 },
  { ID: 941469, QueuedJobType: 77, QueuedJobStatus: 3, SubmittedOn: '2026-12-21T06:54:00', CompletedOn: '2026-12-21T06:54:00', OutputFile: '941469.xlsx', SubmittedBy: 'secret-submitter@example.com', UserID: 80245, CompanyID: '168', RelatedTaskID: 0 },
  { ID: 941533, QueuedJobType: 12, QueuedJobStatus: 3, SubmittedOn: '2026-12-21T12:42:00', CompletedOn: '2026-12-21T12:43:00', OutputFile: '', SubmittedBy: 'other-secret@example.com', UserID: 1, CompanyID: '168', RelatedTaskID: 0 },
];

// The RM1 side (inventory=1): four warehouses, the ATS view among the CATALOG views, 120 products in it.
const WAREHOUSES = [{ ID: 1, Name: 'Default', IsDefault: true, IsSellAble: true, WarehouseType: 0, EnforceBins: false },
  { ID: 7, Name: 'RM1-Wholesale', IsDefault: false, IsSellAble: true, WarehouseType: 1, EnforceBins: true },
  { ID: 5, Name: 'RM1-eCommerce', IsDefault: false, IsSellAble: true, WarehouseType: 1, EnforceBins: true },
  { ID: 6, Name: 'RM1-NotPickedOrders', IsDefault: false, IsSellAble: true, WarehouseType: 1, EnforceBins: false },
  { ID: 9, Name: 'AD1', IsDefault: false, IsSellAble: true, WarehouseType: 1, EnforceBins: true },
  { ID: 12, Name: 'FW2', IsDefault: false, IsSellAble: false, WarehouseType: 1, EnforceBins: false }];
const ATS = Array.from({ length: 120 }, (_, i) => ({ ID: String(50000 + i), ProductName: 'FG ITEM ' + i, CompanyID: 168, CompanyName: 'The Jay Group (Wholesale)',
  PhysicalQty: 100 + i, InventoryAvailableQty: 90 + i, AggregateQty: 90 + i, ProductUnitOfMeasure: i % 4 ? 'Each' : 'Pallet', SiteCost: 9.99, CustomColumns: [{ ColumnName: 'secret-col' }] }));

// The catalog and image list for SKU-1..SKU-12. SKU-3 has no photo; SKU-2's default is the second image.
const CATALOG = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['SKU-' + (i + 1), { ID: 'SKU-' + (i + 1), ProductName: 'Item ' + (i + 1), CompanyID: 163,
  ImageUrl: i === 2 ? '' : `https://img.sc-cdn.example/p/${i + 1}.jpg`, SiteCost: 0, SiteCostVisible: false, LastCost: 0, LastCostVisible: false, AverageCost: 0 }]));
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u));
  if (url.host === 'img.sc-cdn.example' || url.host === 'private.sc.example') {
    imgFetches.push({ url: String(u), auth: (init.headers && (init.headers.Authorization || init.headers.authorization)) || null });
    return url.host === 'private.sc.example' ? new Response('no', { status: 403 }) : new Response(new Uint8Array(1024), { status: 206, headers: { 'content-type': 'image/jpeg' } });
  }
  if (url.host !== 'jay.api.sellercloud.us') return blocked(u);
  calls.push(url);
  if (url.pathname === '/rest/api/token') {
    tokenCalls++;
    const b = JSON.parse(init.body || '{}');
    if ((init.method || 'GET') !== 'POST' || b.Username !== USERNAME || b.Password !== PASSWORD) return json({ Message: 'invalid credentials' }, 400);
    issued++;
    return json({ access_token: 'tok-secret-' + issued, token_type: 'bearer', expires_in: 1800, '.expires': 'Tue, 18 Nov 2026 15:00:00 GMT' });
  }
  const auth = (init.headers && init.headers.Authorization) || '';
  if (!/^Bearer tok-secret-\d+$/.test(auth)) return json({ Message: 'no token' }, 401);
  if (fail401.n > 0) { fail401.n--; return json({ Message: 'token expired' }, 401); }
  if (throttle.n > 0) { throttle.n--; return json({ Error: 'Too many requests.', RateLimitResetTime: new Date(Date.now() + 200).toISOString() }, 200); }
  if (url.pathname === '/rest/api/Companies') return json({ Items: COMPANIES, TotalResults: COMPANIES.length });
  if (url.pathname === '/rest/api/Orders/ProfitAndLoss') {
    plBodies.push({ method: init.method, body: JSON.parse(init.body || '{}') });
    if (plRefused) return json({ Message: 'Authorization has been denied for this request.' }, 403);
    return json(JSON.parse(init.body).Orders.map(id => ({ OrderID: id, CustomerID: 424242, ItemCost: '5.00', OrderCost: '5.00', Comission: '1.20', TransactionFee: '0.30',
      ShippingCost: '4.00', ProfitLoss: '2.84', ProfitLossPercentage: '23%', OrderItems: [{ ProductID: 'SKU-x', QtySold: 2, OrderUnitSiteCost: 2.5, ProductUnitSiteCost: 2.5,
      SellingPrice: 12.34, ChannelCommission: 1.2, TransactionFee: 0.3, FinalCostTotal: 9.5, Profit: 2.84, ProfitPercent: 23 }] })));
  }
  if (url.pathname === '/rest/api/Catalog') {
    if (catalogRefused) return json({ Message: 'Authorization has been denied for this request.' }, 403);
    const want = (url.searchParams.get('sKU') || '').split(',');
    const rows = want.map(k => CATALOG[k]).filter(Boolean);
    return json({ Items: rows, TotalResults: rows.length });
  }
  if (url.pathname === '/rest/api/ProductImage/GetProductsImages') {
    return json(JSON.parse(init.body).ProductsIDs.map(id => ({ ProductID: id, Images: id === 'SKU-3' ? [] : id === 'SKU-2'
      ? [{ ImageID: 1, Url: 'https://private.sc.example/2a.jpg', IsDefault: false }, { ImageID: 2, Url: 'https://private.sc.example/2b.jpg', IsDefault: true }]
      : [{ ImageID: 3, Url: CATALOG[id] ? CATALOG[id].ImageUrl : null, IsDefault: true }] })));
  }
  methods.push(init.method || 'GET');
  if (url.pathname === '/rest/api/Warehouses') return json({ Items: WAREHOUSES, TotalResults: WAREHOUSES.length });
  if (url.pathname === '/rest/api/QueuedJobs') {
    const types = url.searchParams.getAll('jobType').map(Number), cos = url.searchParams.getAll('companyIDList');
    const rows = JOBS.filter(j => (!types.length || types.includes(j.QueuedJobType)) && (!cos.length || cos.includes(j.CompanyID)));
    return json({ Items: rows, TotalResults: rows.length });
  }
  if (url.pathname === '/rest/api/QueuedJobs/OutputFile') {
    if (outputRefused) return json({ Message: 'Authorization has been denied for this request.' }, 403);
    const id = url.searchParams.get('id');
    // 941469 answers a JSON string; 941472 answers the bare base64 text — both shapes are read.
    if (id === '941469') return json(XLSX.toString('base64'));
    if (id === '941472') return new Response(XLSX.toString('base64'), { status: 200, headers: { 'Content-Type': 'text/plain' } });
    return json({ Message: 'not found' }, 404);
  }
  const jm = url.pathname.match(/^\/rest\/api\/QueuedJobs\/(\d+)$/);
  if (jm) {
    const j = JOBS.find(x => String(x.ID) === jm[1]);
    if (!j) return json({ Message: 'not found' }, 404);
    return json({ Basic: { ID: j.ID, CompanyID: 168, CompanyName: 'The Jay Group (Wholesale)', JobType: j.QueuedJobType, Status: j.QueuedJobStatus,
      SubmittedOn: j.SubmittedOn, CompletedOn: j.CompletedOn, SubmittedBy: j.UserID, SubmittedByEmail: j.SubmittedBy, ScheduleTaskID: 0, ScheduleTaskName: '',
      ItemIDsList: ['secret-item-1'], ItemIDsListString: 'secret-item-1' }, OutputFile: j.OutputFile, TotalRecords: 4, TotalProcessed: 4, TotalSucceeded: 4, TotalFailure: 0, Parameters: [] });
  }
  if (url.pathname === '/rest/api/Inventory/Views') return invViewsRefused ? json({ Message: 'Authorization has been denied for this request.' }, 403) : json([{ ID: 3, Name: 'Low stock' }]);
  if (url.pathname === '/rest/api/Catalog/Views') return json([{ ID: 41, Name: 'Jessicas ATS Report' }, { ID: 42, Name: 'All products' }]);
  if (url.pathname === '/rest/api/Catalog/GetAllByView' || url.pathname === '/rest/api/Inventory/GetAllByView') {
    const size = Number(url.searchParams.get('pageSize')), page = Number(url.searchParams.get('pageNumber'));
    const rows = url.searchParams.get('viewID') === '41' ? ATS : url.searchParams.get('viewID') === '3' ? ATS.slice(0, 2) : [];
    return json({ Items: rows.slice((page - 1) * size, page * size), TotalResults: rows.length });
  }
  if (url.pathname === '/rest/api/Inventory') {
    const wh = url.searchParams.getAll('warehouse').map(Number);
    if (wh.length && !(url.searchParams.has('physicalQtyFrom') && url.searchParams.has('physicalQtyTo'))) return json({ Message: 'When selecting warehouse, you need to specify quantity range as well.' }, 500);
    const size = Number(url.searchParams.get('pageSize')), page = Number(url.searchParams.get('pageNumber'));
    const rows = wh.includes(7) ? ATS.slice(0, 70).map(r => ({ ...r, WarehouseName: 'RM1-Wholesale', WarehousePhysicalQty: r.PhysicalQty - 5 })) : wh.includes(9) ? ATS.slice(0, 2) : [];
    return json({ Items: rows.slice((page - 1) * size, page * size), TotalResults: rows.length });
  }
  if (url.pathname === '/rest/api/Inventory/Warehouses') {
    const id = url.searchParams.get('productID');
    return json([{ ProductID: id, WarehouseID: 7, AvailableQty: 40, PhysicalQty: 50 }, { ProductID: id, WarehouseID: 9, AvailableQty: 0, PhysicalQty: 0 },
      { ProductID: id, WarehouseID: 12, AvailableQty: 3, PhysicalQty: 3 }]);
  }
  if (url.pathname === '/rest/api/Inventory/Details') {
    return json({ General: { ProductName: 'FG ITEM', CompanyID: 168 }, Inventory: { AggregateQty: '90', PhysicalInventory: '100', NonSellableQty: '0',
      ReservedQtyTotal: 7, UnshippedQty: 4, PendingReservedQty: 1, OnOrderQty: 0, QtyPerCase: 0, QtyPerPallet: 40 }, Metrics: { UniOfMeasure: 'Each' },
      Pricing: { WholesalePrice: 1.5 }, CustomColumns: [{ ColumnName: 'secret-col' }] });
  }
  if (url.pathname === '/rest/api/Orders') {
    const ids = url.searchParams.getAll('companyID').map(Number);
    const size = Number(url.searchParams.get('pageSize') || 10), page = Number(url.searchParams.get('pageNumber') || 1);
    const rows = ORDERS.filter(o => ignoreCompanyFilter || ids.includes(o.CompanyID));
    return json({ Items: rows.slice((page - 1) * size, page * size), TotalResults: rows.length });
  }
  return json({ Message: 'not found' }, 404);
};

const probe = async (qs = '', opts = { user: 'u-su' }) => {
  const r = await worker.fetch(req('/?action=sellercloud-probe' + qs, opts), env, ctx);
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: r.status, body, text };
};

// ── 1. no login set: nothing is called ─────────────────────────────────────
{
  calls = [];
  const r = await probe();
  ok(r.status === 503 && r.body && r.body.connected === false, `no login → 503 connected:false, got ${r.status} ${r.text.slice(0, 120)}`);
  eq(calls.length, 0, 'no login → not one call to Sellercloud');
}

env.SELLERCLOUD_USERNAME = USERNAME;
env.SELLERCLOUD_PASSWORD = 'wrong-password';

// ── 2. who may NOT reach it — and none of them calls out ───────────────────
{
  calls = [];
  const mgr = await probe('', { user: 'u-mgr1' });
  ok(mgr.status === 403 && mgr.body.code === 'NO_BUSINESS_ACCESS', `a Bargain-Lane-only manager is refused by the business gate, got ${mgr.status} ${mgr.body && mgr.body.code}`);
  const adm = await probe('', { user: 'u-admin' });
  ok(adm.status === 403 && adm.body.code === 'SUPERUSER_ONLY', `an admin holding E-Commerce is still refused (superuser only), got ${adm.status} ${adm.body && adm.body.code}`);
  const sec = await probe('', { secret: env.SNAPSHOT_SECRET });
  ok(sec.status === 403, `the X-Snapshot-Secret bypass does not reach Sellercloud, got ${sec.status}`);
  const anon = await probe('', {});
  ok(anon.status === 401 || anon.status === 403, `signed out is refused, got ${anon.status}`);
  eq(calls.length, 0, 'none of the refused callers made a call to Sellercloud');
}

// ── 3. a wrong password: one token call, no orders, said plainly ──────────
{
  calls = [];
  const r = await probe();
  ok(r.status === 502 && r.body.ok === false, `bad login → 502 ok:false, got ${r.status}`);
  eq(r.body.errors.map(e => e.step), ['token'], 'the failure is named as the token step');
  eq(calls.filter(u => u.pathname !== '/rest/api/token').length, 0, 'no orders are asked for without a token');
  ok(!r.text.includes('wrong-password'), 'the password is not echoed in the error');
}

env.SELLERCLOUD_PASSWORD = PASSWORD;

// ── 4. the real thing ─────────────────────────────────────────────────────
let main;
{
  calls = [];
  main = await probe('&date=2026-11-17');
  const b = main.body;
  ok(main.status === 200 && b.ok === true, `superuser + login → 200 ok, got ${main.status} ${main.text.slice(0, 200)}`);
  eq(b.date, '2026-11-17', 'date echoed');
  eq(b.window, { from: '2026-11-17', to: '2026-11-18', by: 'order' }, 'window is the day to the next, by order date');
  eq(b.token, { expiresIn: 1800, expires: 'Tue, 18 Nov 2026 15:00:00 GMT' }, 'token lifetime reported from the live response');
  eq(b.companiesVisible.length, 7, 'every company the account can see is listed, not just the five');
  eq(b.companies.map(c => c.id), [163, 164, 165, 166, 167], 'the five companies, in order');
  const c = b.companies[0];
  eq([c.totalResults, c.fetched, c.pages, c.complete], [120, 120, 3, true], '163: 120 orders in 3 pages, complete');
  eq(c.byStatus.Completed && c.byStatus.Completed.orders, 110, '163: 110 Completed');
  eq(c.byStatus.Canceled && c.byStatus.Canceled.orders, 5, '163: 5 Canceled (StatusCode -1)');
  eq(c.byStatus.InProcess && c.byStatus.InProcess.orders, 5, '163: 5 InProcess');
  eq([c.bySource.eBay.orders, c.bySource.Amazon.orders], [100, 20], '163: 100 eBay, 20 Amazon');
  eq(c.grandTotal, 1480.8, '163: GrandTotal summed (120 × 12.34)');
  eq([c.taxTotal, c.shippingTotal], [96, 600], '163: tax and shipping summed');
  eq([c.units, c.unitsReturned, c.refunded], [240, 3, 18], '163: units, returned units, refunded');
  eq(c.otherCompanyIds, [], '163: the company filter held');
  eq(c.timeOfOrder.samples.length, 3, 'raw TimeOfOrder samples kept so the time zone can be read');
  eq([b.companies[1].fetched, b.companies[1].complete], [0, true], '164: an empty day is complete, not an error');
  eq(b.companies[3].bySource.Walmart.orders, 1, '166: OrderSource 42 named Walmart');
  ok(b.companies[4].bySource['source 77'], '167: an unnamed OrderSource is reported by number, not folded into a name');
  const o = calls.filter(u => u.pathname === '/rest/api/Orders');
  eq(o.length, 3 + 1 + 1 + 1 + 1, 'one Orders call per page: 3 + 1 + 1 + 1 + 1');
  const first = o[0].searchParams;
  eq([first.getAll('companyID'), first.get('orderFromDate'), first.get('orderToDate'), first.get('pageSize'), first.get('pageNumber')],
     [['163'], '2026-11-17', '2026-11-18', '50', '1'], 'the first Orders call carries company, dates and a full page');
  eq(o.slice(0, 3).map(u => u.searchParams.get('pageNumber')), ['1', '2', '3'], 'pages walked in order');
  eq(b.calls, 1 + 7, 'calls counted: Companies + 7 Orders pages (the token is not a data call)');
}

// ── 5. nothing private leaves ──────────────────────────────────────────────
{
  for (const s of ['Secretfirst', 'Secretlast', 'buyer-secret@example.com', 'Secretstreet', 'Billingsecret', PASSWORD, USERNAME, 'tok-secret'])
    ok(!main.text.includes(s), `the response does not contain "${s}"`);
}

// ── 6. by=created switches the filter ──────────────────────────────────────
{
  calls = [];
  const r = await probe('&date=2026-11-17&company=165&by=created');
  const p = calls.find(u => u.pathname === '/rest/api/Orders').searchParams;
  eq([p.get('createdOnFrom'), p.get('createdOnTo'), p.get('orderFromDate')], ['2026-11-17', '2026-11-18', null], 'by=created sends createdOn filters instead');
  eq(r.body.companies.map(c => [c.id, c.fetched, c.grandTotal]), [[165, 3, 120]], 'company=165 probes only 165');
}

// ── 7. the default day is yesterday, Eastern ───────────────────────────────
{
  const r = await probe('&company=164');
  const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - 864e5));
  eq(r.body.date, y, 'no date → yesterday in Eastern time');
}

// ── 8. a throttle body and an expired token are retried ────────────────────
{
  throttle.n = 1;
  const r = await probe('&date=2026-11-17&company=165');
  ok(r.status === 200 && r.body.throttled === 1 && r.body.companies[0].fetched === 3, `a "Too many requests." body is waited out and retried, got ${r.status} throttled=${r.body && r.body.throttled}`);
  const before = issued;
  fail401.n = 1;
  const r2 = await probe('&date=2026-11-17&company=165');
  ok(r2.status === 200 && r2.body.companies[0].fetched === 3, `a 401 mid-run gets one fresh token and carries on, got ${r2.status}`);
  eq(issued, before + 1, 'exactly one new token was issued for the 401');
  fail401.n = 5;
  const r3 = await probe('&date=2026-11-17&company=165');
  ok(r3.status === 502 && r3.body.errors.some(e => e.status === 401), `a second 401 is reported, not retried forever, got ${r3.status}`);
  fail401.n = 0;
}

// ── 9. a company filter Sellercloud ignored is REPORTED ────────────────────
{
  ignoreCompanyFilter = true;
  const r = await probe('&date=2026-11-17&company=166');
  const c = r.body.companies[0];
  ok(c.otherCompanyIds.length > 0 && c.otherCompanyIds.includes(163), `orders from other companies are flagged, got ${JSON.stringify(c.otherCompanyIds)}`);
  ignoreCompanyFilter = false;
}

// ── 9b. order-line cost, and Sellercloud's own profit and loss (2026-11-18) ──
{
  calls = []; plBodies = [];
  const plain = await probe('&date=2026-11-17&company=163');
  ok(!plain.body.companies[0].lineCost && !plain.body.profitAndLoss && plBodies.length === 0, 'without items=1 the probe reports no line cost and asks for no profit and loss');
  const r = await probe('&date=2026-11-17&company=163&items=1');
  const lc = r.body.companies[0].lineCost;
  eq([lc.lines, lc.withSiteCost, lc.withAverageCost, lc.withLastCost, lc.withImage], [120, 60, 120, 0, 80], 'counts lines with each cost field and a photo');
  eq([lc.lineTotal, lc.siteCostTotal, lc.averageCostTotal], [1200, 300, 576], 'sums line totals and qty × each cost');
  eq([lc.samples.length, lc.samples[0].sku, lc.orderIds.length], [5, 'SKU-1', 5], 'five sample lines and five order ids');
  eq([plBodies.length, plBodies[0].method, plBodies[0].body.Orders.length], [1, 'POST', 5], "asks Sellercloud's profit and loss for those five orders");
  const pl = r.body.profitAndLoss;
  eq([pl.length, pl[0].itemCost, pl[0].profitLoss, pl[0].lines[0].orderUnitSiteCost, pl[0].lines[0].profit], [5, '5.00', '2.84', 2.5, 2.84], 'reports its item cost, profit and per-line unit cost');
  ok(!r.text.includes('424242') && !r.text.includes('CustomerID'), 'and never the customer');
  plRefused = true;
  const refused = await probe('&date=2026-11-17&company=163&items=1');
  ok(refused.status === 200 && refused.body.profitAndLoss.error && refused.body.profitAndLoss.status === 403, `a refused profit and loss is reported, the probe still answers, got ${refused.status} ${JSON.stringify(refused.body.profitAndLoss).slice(0, 80)}`);
  plRefused = false;
}

// ── 9c. can this login see product photos? (images=1, 2026-11-18) ───────────
{
  calls = []; imgFetches = [];
  const r = await probe('&images=1&skus=SKU-1,SKU-2,SKU-3');
  const im = r.body.images;
  ok(r.status === 200 && im, `images=1 answers, got ${r.status} ${r.text.slice(0, 120)}`);
  eq(calls.filter(u => u.pathname === '/rest/api/Orders').length, 0, 'and reads no orders');
  eq(calls.filter(u => u.pathname === '/rest/api/Catalog').map(u => u.searchParams.get('sKU')), ['SKU-1,SKU-2,SKU-3', 'SKU-1'], 'asks the catalog for the list, and for the first SKU alone');
  eq(im.catalog.items.map(x => [x.sku, !!x.imageUrl, x.siteCostVisible, x.lastCostVisible]), [['SKU-1', true, false, false], ['SKU-2', true, false, false], ['SKU-3', false, false, false]],
    'reports each SKU\'s ImageUrl and whether cost is visible to this login');
  eq([im.catalogOne.totalResults, im.catalogOne.items[0].sku], [1, 'SKU-1'], 'the single-SKU lookup');
  eq(im.productImages.map(x => [x.sku, x.count, x.defaultUrl]), [['SKU-1', 1, 'https://img.sc-cdn.example/p/1.jpg'], ['SKU-2', 2, 'https://private.sc.example/2b.jpg'], ['SKU-3', 0, null]],
    'the image list, with the default image picked');
  eq(im.publicFetch.map(x => [x.host, x.status, x.type, x.bytes]), [['img.sc-cdn.example', 206, 'image/jpeg', 1024], ['img.sc-cdn.example', 206, 'image/jpeg', 1024], ['private.sc.example', 403, 'text/plain;charset=UTF-8', 2]],
    'opens at most three photo URLs with no login and says which ones answer');
  ok(imgFetches.length === 3 && imgFetches.every(f => f.auth === null), 'the bearer token is never sent to a photo host');
  ok(!r.text.includes('tok-secret') && !r.text.includes(PASSWORD), 'and never appears in the answer');
  imgFetches = [];
  const five = await probe('&images=1&skus=SKU-4,SKU-5,SKU-6,SKU-7,SKU-8');
  eq([five.body.images.publicFetch.length, imgFetches.length], [3, 3], 'five SKUs with photos: still only three photo URLs opened');

  catalogRefused = true;
  const refused = await probe('&images=1&skus=SKU-1');
  ok(refused.status === 200 && refused.body.images.catalog.status === 403 && refused.body.images.catalogOne.status === 403 && Array.isArray(refused.body.images.productImages),
    'a refused catalog is reported per step, and the image list is still asked');
  catalogRefused = false;

  const none = await probe('&images=1');
  ok(/no SKUs/.test(none.body.images.error), 'with no skus and no stored lines it says so');
  db.exec(fs.readFileSync(path.join(repo, 'migration-091.sql'), 'utf8'));
  const ins = db.prepare(`INSERT INTO ecom_order_items (order_id, line_no, company_id, unit, order_date, sku, name, qty, line_total, synced_at) VALUES (?, 1, 163, 163, ?, ?, 'x', 1, 1, 'x')`);
  for (let n = 1; n <= 12; n++) ins.run(n, '2026-11-' + String(n).padStart(2, '0'), 'SKU-' + n);
  const recent = await probe('&images=1');
  eq(recent.body.images.skus, ['SKU-12', 'SKU-11', 'SKU-10', 'SKU-9', 'SKU-8', 'SKU-7', 'SKU-6', 'SKU-5', 'SKU-4', 'SKU-3'], 'with no skus it checks the 10 most recently sold');

  calls = [];
  eq((await probe('&images=1&skus=' + Array.from({ length: 11 }, (_, i) => 'S' + i).join(','))).status, 400, 'more than 10 skus → 400');
  eq((await probe('&images=1&skus=SKU-1,bad%20sku')).status, 400, 'a SKU with other characters → 400');
  eq((await probe('&images=1&skus=SKU-1', { user: 'u-admin' })).status, 403, 'an E-Commerce admin who is not a superuser is refused');
  eq(calls.length, 0, '…and none of those called Sellercloud');
}

// ── 9d. RM1 warehouse inventory for the ATS page (inventory=1, 2026-12-21) ────
{
  calls = []; methods = [];
  const r = await probe('&inventory=1');
  const iv = r.body && r.body.inventory;
  ok(r.status === 200 && iv, `inventory=1 answers, got ${r.status} ${r.text.slice(0, 160)}`);
  eq(calls.filter(u => u.pathname === '/rest/api/Orders').length, 0, 'and reads no orders');
  ok(methods.every(m => m === 'GET'), `every Sellercloud call is a GET, got ${[...new Set(methods)]}`);
  eq(iv.warehouses.map(w => [w.id, w.name, w.enforceBins]), [[1, 'Default', false], [7, 'RM1-Wholesale', true], [5, 'RM1-eCommerce', true], [6, 'RM1-NotPickedOrders', false], [9, 'AD1', true], [12, 'FW2', false]], 'lists every warehouse this login sees');
  eq(iv.rm1Warehouses, [7, 9], 'picks RM1-Wholesale and AD1 by exact name, not RM1-eCommerce or RM1-NotPickedOrders');
  eq([iv.inventoryViews, iv.catalogViews], [[{ id: 3, name: 'Low stock' }], [{ id: 41, name: 'Jessicas ATS Report' }, { id: 42, name: 'All products' }]], 'lists both kinds of saved view');
  eq(iv.atsView && [iv.atsView.source, iv.atsView.id, iv.atsView.name], ['catalog', 41, 'Jessicas ATS Report'], 'finds the ATS view by name');
  const vp = calls.filter(u => u.pathname === '/rest/api/Catalog/GetAllByView');
  eq(vp.map(u => [u.searchParams.get('viewID'), u.searchParams.get('pageSize'), u.searchParams.get('pageNumber')]), [['41', '50', '1'], ['41', '50', '2'], ['41', '50', '3']], 'reads the view 50 a page until it is done');
  eq([iv.atsView.totalResults, iv.atsView.rows.length, iv.atsView.complete], [120, 120, true], 'every product in the view');
  eq(iv.atsView.rows[1], { id: '50001', name: 'FG ITEM 1', company: 168, PhysicalQty: 101, InventoryAvailableQty: 91, AggregateQty: 91, ProductUnitOfMeasure: 'Each' }, 'a compact row: id, name, company and the quantity fields that came back');
  ok(iv.atsView.fields.includes('PhysicalQty') && iv.atsView.fields.includes('CustomColumns'), 'names the fields the view returns');
  eq(iv.warehouseInventory.map(w => [w.id, w.totalResults, w.rows.length, w.complete]), [[7, 70, 70, true], [9, 2, 2, true]], 'each RM1 warehouse\'s inventory list, paged');
  eq(calls.filter(u => u.pathname === '/rest/api/Inventory').map(u => [u.searchParams.getAll('warehouse').join(), u.searchParams.get('physicalQtyFrom'), u.searchParams.get('physicalQtyTo')]),
    [['7', '1', '1000000000'], ['7', '1', '1000000000'], ['9', '1', '1000000000']], 'filtered by that warehouse, with the quantity range Sellercloud requires (in stock only)');
  ok(iv.warehouseInventory.every(w => !w.error), 'no warehouse list is refused');
  eq(iv.warehouseInventory[0].rows[0].WarehousePhysicalQty, 95, 'with the warehouse\'s own quantity');
  eq(iv.skus, ATS.slice(0, 10).map(x => x.ID), 'with no skus it checks the first 10 products of the ATS view');
  const pw = calls.filter(u => u.pathname === '/rest/api/Inventory/Warehouses');
  eq([pw.length, pw.every(u => !u.searchParams.has('warehouseID'))], [10, true], 'one per-warehouse stock read per SKU, all warehouses at once');
  eq(iv.perSku[0], { sku: '50000', warehouses: [{ id: 7, name: 'RM1-Wholesale', available: 40, physical: 50 }, { id: 9, name: 'AD1', available: 0, physical: 0 }, { id: 12, name: 'FW2', available: 3, physical: 3 }] },
    'each SKU\'s stock in every warehouse, named');
  eq(iv.details.length, 3, 'inventory details for the first three SKUs');
  eq(iv.details[0], { sku: '50000', uom: 'Each', aggregateQty: '90', physicalInventory: '100', nonSellableQty: '0', reservedQtyTotal: 7, unshippedQty: 4, pendingReservedQty: 1, onOrderQty: 0, qtyPerCase: 0, qtyPerPallet: 40 },
    'reserved and unshipped quantities, for the Committed question');
  ok(!r.text.includes('secret-col') && !r.text.includes('9.99') && !r.text.includes('WholesalePrice'), 'no custom columns, costs or prices in the answer');
  ok(!r.text.includes('tok-secret') && !r.text.includes(PASSWORD), 'nor the token or password');
  ok(r.body.calls <= 40, `stays well inside the call budget, used ${r.body.calls}`);

  calls = [];
  const two = await probe('&inventory=1&skus=50005,50006&view=3');
  eq([two.body.inventory.atsView.source, two.body.inventory.atsView.id, two.body.inventory.atsView.rows.length], ['inventory', 3, 2], 'view= picks a view by id, from either list');
  eq(calls.filter(u => u.pathname === '/rest/api/Inventory/GetAllByView').length, 1, '…read with the inventory endpoint');
  eq(two.body.inventory.skus, ['50005', '50006'], 'skus= are checked instead of the view\'s first ten');
  const noView = await probe('&inventory=1&view=77');
  eq(noView.body.inventory.skus, ATS.slice(0, 10).map(x => x.ID), 'with no ATS view the SKUs come from RM1-Wholesale\'s list');
  const missing = noView;
  ok(missing.status === 200 && /not found/.test(missing.body.inventory.atsView.error), 'a view id in neither list is reported, not guessed');

  invViewsRefused = true;
  const refused = await probe('&inventory=1');
  ok(refused.status === 200 && refused.body.inventory.inventoryViews.status === 403 && refused.body.inventory.atsView.id === 41,
    'a refused step is reported and the rest still runs');
  invViewsRefused = false;

  calls = [];
  eq((await probe('&inventory=1&view=abc')).status, 400, 'a non-numeric view → 400');
  eq((await probe('&inventory=1&skus=' + Array.from({ length: 11 }, (_, i) => 'S' + i).join(','))).status, 400, 'more than 10 skus → 400');
  eq((await probe('&inventory=1', { user: 'u-admin' })).status, 403, 'an E-Commerce admin who is not a superuser is refused');
  eq(calls.length, 0, '…and none of those called Sellercloud');
}

// ── 9e. queued export jobs and their files (jobs=1, 2026-12-21) ──────────────
{
  calls = []; methods = [];
  const r = await probe('&jobs=1&job=941469');
  const jb = r.body && r.body.jobs;
  ok(r.status === 200 && jb, `jobs=1 answers, got ${r.status} ${r.text.slice(0, 160)}`);
  ok(methods.every(m => m === 'GET'), `every Sellercloud call is a GET, got ${[...new Set(methods)]}`);
  eq(calls.filter(u => /Orders|Inventory|Catalog/.test(u.pathname)).length, 0, 'and reads no orders, inventory or catalog');
  eq(jb && jb.job, { id: 941469, type: 77, status: 3, company: 168, submittedOn: '2026-12-21T06:54:00', completedOn: '2026-12-21T06:54:00',
    outputFile: '941469.xlsx', totalRecords: 4, scheduleTaskId: 0 }, 'the job: its type code, status, times, output file and record count');
  eq(jb && jb.file && [jb.file.name, jb.file.format, jb.file.kind, jb.file.bytes], ['941469.xlsx', 'base64-json', 'xlsx', XLSX.length], 'downloads and decodes the file');
  eq(jb && jb.file && jb.file.header, HEAD, 'reads the header row (shared strings)');
  eq(jb && jb.file && jb.file.dataRows, 4, 'and counts the data rows');
  eq(jb && jb.file && jb.file.byWarehouse, { 'RM1-Wholesale': { rows: 3, qty: 60 }, AD1: { rows: 1, qty: 5 } },
    'rows and quantity per warehouse — AD1\'s row has an empty self-closing cell before its quantity, which must not swallow it');
  ok(!/secret|SECRET|1A2\d|50353|Room 2/.test(r.text), 'no submitter, item list, product, bin or region in the answer');
  ok(!r.text.includes('tok-secret') && !r.text.includes(PASSWORD), 'nor the token or password');

  calls = [];
  const t = await probe('&jobs=1&type=77');
  eq(calls.filter(u => u.pathname === '/rest/api/QueuedJobs').map(u => [u.searchParams.getAll('jobType').join(), u.searchParams.getAll('companyIDList').join(), u.searchParams.get('pageSize')]),
    [['77', '168', '50']], 'type= lists that job type for company 168');
  eq(t.body.jobs.list.recent.map(j => [j.id, j.type, j.outputFile]), [[941472, 77, '941472.xlsx'], [941469, 77, '941469.xlsx']], 'newest first');
  eq(t.body.jobs.list.byType, { 77: 2 }, 'counted by type');
  eq([t.body.jobs.file.name, t.body.jobs.file.format, t.body.jobs.file.dataRows], ['941472.xlsx', 'base64-text', 4], 'with no job= it reads the newest finished job that has a file, bare base64 too');
  ok(!/secret/.test(t.text), 'no submitter in the list either');

  const all = await probe('&jobs=1');
  eq([all.body.jobs.list.totalResults, all.body.jobs.list.byType], [3, { 12: 1, 77: 2 }], 'with neither, it lists company 168\'s recent jobs by type');

  outputRefused = true;
  const refused = await probe('&jobs=1&job=941469');
  ok(refused.status === 200 && refused.body.jobs.job.id === 941469 && refused.body.jobs.file.status === 403, 'a refused download is reported, with the job still described');
  outputRefused = false;

  calls = [];
  eq((await probe('&jobs=1&job=abc')).status, 400, 'a non-numeric job → 400');
  eq((await probe('&jobs=1&type=7x')).status, 400, 'a non-numeric type → 400');
  eq((await probe('&jobs=1', { user: 'u-admin' })).status, 403, 'an E-Commerce admin who is not a superuser is refused');
  eq(calls.length, 0, '…and none of those called Sellercloud');
}

// ── 10. bad input dies at validation, before any call ──────────────────────
{
  calls = [];
  const d = await probe('&date=11/17/2026');
  ok(d.status === 400, `a non-ISO date → 400, got ${d.status}`);
  const c = await probe('&company=999');
  ok(c.status === 400, `an unknown company → 400, got ${c.status}`);
  eq(calls.length, 0, 'validation failures made no call to Sellercloud');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
