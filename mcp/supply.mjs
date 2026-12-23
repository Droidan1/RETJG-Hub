// The rest of the Supply Request page for an agent (Brian, 2026-12-23: "add this page to MCP with
// full read and write"): new requests, comments, orders, budgets, deleting or clearing requests, and
// the answer to an order match (confirm, or not this order), through the main worker's agent door (worker.js AGENT_WRITE_ACTIONS) and the page's own handlers,
// as MCP_KEY_USER. update_supply_request (writes.mjs) keeps status and cost. The reads are
// get_supply_* in cli/reporting.mjs.
//
// 🛑 These move money between budgets, tell stores something, or delete, so every call PREVIEWS: it
// reads, checks and says what would change, and hands back a confirmToken (a hash of the write and of
// what it replaces). A write needs confirm: true and that token; the confirm reads again, and if
// anything changed since, nothing is written.
// 🛑 The handlers keep their own rules. The checks here only make a better preview.
import { QUERIES, UsageError, QueryError, runQuery, argSpec, supplyMatchView } from '../cli/reporting.mjs';
import { known, tokenOf, need, words, flag, confirmArgs } from './writes.mjs';

export const SUPPLY_METHODS = {
  'supply-request-create': 'POST', 'supply-request-comment': 'POST', 'supply-order-save': 'POST', 'supply-order-remove': 'POST',
  'supply-match': 'POST',
  'supply-budget-set': 'POST', 'supply-request-delete': 'DELETE', 'supply-requests-purge': 'DELETE',
};
// worker.js SUPPLY_LINES, pinned to it by scripts/test-agent-supply-orders.mjs.
export const BUDGET_LINES = ['BL1', 'BL2', 'BL4', 'BL14', 'BL16', 'WHATNOT'];
const STORES = BUDGET_LINES.filter(l => l !== 'WHATNOT');
const CATEGORIES = ['Cleaning', 'Office', 'Fixtures', 'Safety', 'Other'];
const UNITS = ['units', 'boxes', 'packs', 'rolls', 'cases', 'bags', 'pairs', 'sheets'];
const STATUSES = argSpec('supplyStatus').values;
const MAX = 100_000;

const PREVIEW = 'PREVIEW: nothing was changed. Show the user what would change below and ask. Only after they say yes, '
  + 'call again with the same arguments, confirm: true and this confirmToken.';
const PROTOCOL = ' Call without confirm first, show the user the preview, and only after they say yes call again with confirm '
  + 'true and the preview\'s confirmToken. Change only what the user asked for.';
const CONFIRM = {
  confirm: { type: 'boolean', description: 'Leave out (or false) to preview: says what would change, writing nothing, and returns a '
    + 'confirmToken. true (with confirmToken) = do it, only after showing the user the preview and hearing yes.' },
  confirmToken: { type: 'string', description: 'With confirm true: the confirmToken from the preview the user said yes to. If anything '
    + 'changed since, nothing is written; preview again.' },
};

const cents = (v, name) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX) throw new UsageError(`${name} must be a number of dollars from 0 to ${MAX}`);
  return Math.round(v * 100) / 100;
};
const reqId = (v) => {
  if (typeof v !== 'string' || !/^[0-9a-f]{32}$/i.test(v)) throw new UsageError('a request id is the 32-character id from get_supply_requests');
  return v.toLowerCase();
};
const orderId = (v) => {
  if (typeof v !== 'string' || !/^[0-9a-z_]{8,64}$/i.test(v)) throw new UsageError('orderId must be the id of an order from get_supply_orders');
  return v;
};
const oneOf = (v, list, name) => {
  const hit = typeof v === 'string' && list.find(x => x.toUpperCase() === v.trim().toUpperCase());
  if (!hit) throw new UsageError(`${name} must be one of: ${list.join(', ')}`);
  return hit;
};
const day = (v, name) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UsageError(`${name} must be a date, YYYY-MM-DD`);
  return v;
};
const GET_REQUEST = QUERIES.find(q => q.name === 'get_supply_request');
async function readRequest(id, read) {
  try { return await runQuery(GET_REQUEST, { requestId: id }, read); }
  catch (e) { if (/ 404:/.test(e.message)) throw new QueryError(`No supply request has id ${id}. Find it with get_supply_requests.`); throw e; }
}
async function readOrder(id, read) {
  const o = (await read({ action: 'supply-orders', id })).orders?.[0];
  if (!o) throw new QueryError(`No order has id ${id}. Find it with get_supply_orders.`);
  return o;
}
const easternToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const names = (items) => (items || []).map(i => `${i.item_name ?? i.name}${(i.quantity ?? i.qty) ? ` ×${i.quantity ?? i.qty}` : ''}`).join(', ');
const requestView = (r) => ({ requestId: r.id, store: r.store, status: r.status, items: typeof r.items === 'string' ? r.items : names(r.items), askedBy: r.user_email });
const orderView = (o) => ({ orderId: o.id, vendor: o.vendor, orderNumber: o.order_number, budget: o.line, orderedOn: o.ordered_on, total: o.total,
  refunded: o.refunded, countsAs: o.counted, items: names(o.items), note: o.note, needsALook: o.review, fills: o.requests.map(r => r.id), removed: !!o.removed_at });

// ── The orders ────────────────────────────────────────────────────────────
const ORDER_FIELDS = {
  storeId: { type: 'string', enum: BUDGET_LINES, description: 'The budget it counts in: a store, or WHATNOT (Whatnot has its own budget).' },
  total: { type: 'number', minimum: 0, maximum: MAX, description: 'What the whole order came to, USD, with tax and shipping.' },
  orderNumber: { type: 'string', maxLength: 60, description: 'The vendor\'s order number. Required for Amazon: its email arrives with the same number and fills this order in, instead of counting it again.' },
  orderedOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'The day it was ordered (Eastern); it counts in that month.' },
  what: { type: 'string', maxLength: 300, description: 'What was bought, in a few words.' },
  note: { type: 'string', maxLength: 500, description: 'A note kept on the order. Stores do not see it.' },
  requestIds: { type: 'array', items: { type: 'string' }, maxItems: 25, description: 'The supply requests this order fills. Each one not ordered yet is marked ordered and its store is told, by push and email. This is the whole list: a request left out is unlinked (its status stays).' },
  messageToStore: { type: 'string', maxLength: 500, description: 'With requestIds: what the store is told, e.g. "Arrives Friday". Default "Ordered from <vendor>".' },
};
function orderBody(a) {
  const out = {};
  if (a.vendor != null) out.vendor = words(a.vendor, 'vendor', 60);
  if (a.orderNumber != null) out.order_number = words(a.orderNumber, 'orderNumber', 60);
  if (a.storeId != null) out.store = oneOf(a.storeId, BUDGET_LINES, 'storeId');
  if (a.total != null) out.total = cents(a.total, 'total');
  if (a.refunded != null) out.refunded = cents(a.refunded, 'refunded');
  if (a.orderedOn != null) out.ordered_on = day(a.orderedOn, 'orderedOn');
  if (a.what != null) out.what = words(a.what, 'what', 300);
  if (a.note != null) out.note = a.note === '' ? '' : words(a.note, 'note', 500);
  if (a.requestIds != null) {
    if (!Array.isArray(a.requestIds) || a.requestIds.length > 25) throw new UsageError('requestIds must be a list of up to 25 request ids');
    out.request_ids = [...new Set(a.requestIds.map(reqId))];
  }
  if (a.messageToStore != null) {
    if (!out.request_ids?.length) throw new UsageError('messageToStore goes with requestIds');
    out.message = words(a.messageToStore, 'messageToStore', 500);
  }
  return out;
}
async function linked(body, read) {
  const requests = await Promise.all((body.request_ids || []).map(id => readRequest(id, read)));
  return { requests, show: body.request_ids && { fills: requests.map(requestView), storesTold: requests.filter(r => r.status !== 'ordered').map(r => `${r.store} (${r.user_email})`) } };
}

const ADD_ORDER = {
  name: 'add_supply_order', title: 'Add a supply order',
  description: 'Record something that was bought, so it counts in a supply budget: an order from Sam\'s Club or any vendor whose emails do not '
    + 'reach the Hub. Amazon orders arrive by themselves from email within minutes: look in get_supply_orders first, and link one with '
    + 'change_supply_order. Give requestIds to mark the store requests it fills as ordered and tell those stores.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { vendor: { type: 'string', minLength: 1, maxLength: 60, description: 'Where it was bought, e.g. "Sam\'s Club".' }, ...ORDER_FIELDS, ...CONFIRM },
    required: ['vendor', 'storeId', 'total'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  plan: async (a, read) => {
    const body = orderBody(a), l = await linked(body, read), on = body.ordered_on || easternToday();
    // What is already on file like it: worth showing, and it makes the token good for one order only.
    const same = (await read({ action: 'supply-orders', from: on, to: on, store: body.store, limit: 200 })).orders.filter(o => o.total === body.total);
    return { write: ['supply-order-save', body], was: [l.requests.map(r => [r.id, r.status]), same.map(o => o.id)],
      show: { add: body, ...l.show, ...(same.length && { alreadyOnFile: same.map(orderView), check: 'The same total is already in this budget for this day. Ask whether it is the same purchase.' }) }, done: (r) => ({ order: orderView(r.order) }) };
  },
};
const CHANGE_ORDER = {
  name: 'change_supply_order', title: 'Change a supply order',
  description: 'Change an order in get_supply_orders: the budget it counts in, its total, refund or day, a note, or the store requests it fills. '
    + 'This is how an order that "needs a look" is settled (give storeId, and total if it has none), and how an Amazon order is linked to the '
    + 'request it was bought for (requestIds), which marks the request ordered.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { orderId: { type: 'string', description: 'The order\'s id, from get_supply_orders.' },
    ...ORDER_FIELDS, refunded: { type: 'number', minimum: 0, maximum: MAX, description: 'Everything refunded on it so far, USD. Amazon\'s refunds arrive from email by themselves.' }, ...CONFIRM },
    required: ['orderId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const body = orderBody(a), id = orderId(a.orderId);
    if (!Object.keys(body).length) throw new UsageError('give at least one thing to change');
    const o = await readOrder(id, read), l = await linked(body, read);
    if (o.removed_at) throw new QueryError('This order was removed. Put it back first with remove_supply_order restore true.');
    return { write: ['supply-order-save', { id, seen: o.updated_at, ...body }], was: [o.updated_at, l.requests.map(r => [r.id, r.status])], show: { order: orderView(o), change: body, ...l.show }, done: (r) => ({ after: orderView(r.order) }) };
  },
};
const REMOVE_ORDER = {
  name: 'remove_supply_order', title: 'Remove a supply order from the budgets',
  description: 'Take an order out of the supply budgets: a wrong or duplicate entry, or something that was not a store supply. It can be put back '
    + 'with restore true. The requests it was linked to keep their status. For a refund use change_supply_order instead.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { orderId: { type: 'string', description: 'The order\'s id, from get_supply_orders.' }, restore: { type: 'boolean', description: 'true = put a removed order back.' }, ...CONFIRM },
    required: ['orderId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const id = orderId(a.orderId), restore = a.restore == null ? false : flag(a.restore, 'restore'), o = await readOrder(id, read);
    if (!!o.removed_at !== restore) throw new QueryError(restore ? 'This order is not removed; nothing to put back.' : 'This order is already removed.');
    return { write: ['supply-order-remove', { id, ...(restore && { restore }) }], was: [o.updated_at, o.removed_at], show: { [restore ? 'putBack' : 'remove']: orderView(o) } };
  },
};

// ── The order matches ─────────────────────────────────────────────────────
// The suggestion as it stands now, so only what the page would show can be answered.
async function readMatch(id, read) {
  const b = await read({ action: 'supply-matches' }), m = b.matches.find(x => x.request.id === id);
  if (m) return m;
  const r = await readRequest(id, read);
  throw new QueryError(r.status === 'ordered' ? 'This request is already marked ordered.'
    : b.checked ? 'No Amazon order seems to fill this request now. To link one yourself, use change_supply_order with requestIds.'
      : 'This request could not be checked against the orders just now. Try again in a minute.');
}
const CONFIRM_MATCH = {
  name: 'confirm_supply_match', title: 'Confirm a supply match',
  description: 'Say yes to a suggestion in get_supply_matches: links its orders to the request, marks the whole request ordered and tells the '
    + 'store, by push and email. If one of its orders is wrong, use reject_supply_match for that order first.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { requestId: { type: 'string', description: 'The suggestion\'s requestId, from get_supply_matches.' },
    messageToStore: { type: 'string', maxLength: 500, description: 'What the store is told, e.g. "Arrives Friday". Default "Ordered from Amazon", with what is not in the order.' }, ...CONFIRM },
    required: ['requestId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const id = reqId(a.requestId), m = await readMatch(id, read), some = (has) => m.items.filter(i => !!i.got.length === has).map(i => i.name), missing = some(false);
    const message = a.messageToStore != null ? words(a.messageToStore, 'messageToStore', 500)
      : missing.length ? `Ordered from Amazon: ${some(true).join(', ')}. Not in this order: ${missing.join(', ')}`.slice(0, 500) : undefined;   // cut as the Hub cuts it
    return { write: ['supply-match', { request_id: id, order_ids: m.orders.map(o => o.id), ...(message && { message }) }], was: [m.items, m.orders],
      show: { confirm: supplyMatchView(m), storeTold: `${m.request.store} (${m.request.user_email})`, messageToStore: message || 'Ordered from Amazon',
        ...(missing.length && { notInAnOrder: missing, check: 'This marks the whole request ordered though some of it is in no order. Ask whether that is right.' }) },
      done: async () => ({ after: requestView(await readRequest(id, read)) }) };
  },
};
const REJECT_MATCH = {
  name: 'reject_supply_match', title: 'Not this order',
  description: 'Say no to one order of a suggestion in get_supply_matches: that order is not suggested for that request again. The request stays '
    + 'open, nobody is told, and get_supply_matches may then suggest another order for it.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { requestId: { type: 'string', description: 'The suggestion\'s requestId, from get_supply_matches.' },
    orderId: { type: 'string', description: 'The orderId in that suggestion that does not fill the request.' }, ...CONFIRM },
    required: ['requestId', 'orderId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const id = reqId(a.requestId), oid = orderId(a.orderId), m = await readMatch(id, read), view = supplyMatchView(m), order = view.orders.find(o => o.orderId === oid);
    if (!order) throw new QueryError('That order is not suggested for this request. Look again with get_supply_matches.');
    return { write: ['supply-match', { request_id: id, order_ids: [oid], skip: true }], was: [m.items, m.orders],
      show: { notThisOrder: order, request: view, check: 'There is no undo for a no, but the order can still be linked with change_supply_order.' } };
  },
};

// ── Budgets ───────────────────────────────────────────────────────────────
const SET_BUDGET = {
  name: 'set_supply_budget', title: 'Set a supply budget',
  description: 'Set the monthly supply budget of a store or of Whatnot. It holds for that month and every later month that has no amount of its '
    + 'own. 0 clears that month\'s amount, so the last one set before it applies again.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { storeId: { type: 'string', enum: BUDGET_LINES, description: 'A store, or WHATNOT.' }, year: { type: 'integer', minimum: 2020, maximum: 2100 }, month: { type: 'integer', minimum: 1, maximum: 12 },
    budget: { type: 'number', minimum: 0, maximum: MAX, description: 'USD for the month.' }, ...CONFIRM },
    required: ['storeId', 'year', 'month', 'budget'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const store = oneOf(a.storeId, BUDGET_LINES, 'storeId'), budget = cents(a.budget, 'budget'), { year, month } = a;
    if (!(Number.isInteger(year) && year >= 2020 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12)) throw new UsageError('year and month must be whole numbers, e.g. 2026 and 12');
    const get = async () => { const b = (await read({ action: 'supply-budgets', year, month })).budgets.find(x => x.store === store); return { budget: b.budget, setIn: b.budget_from || (b.budget ? `${year}-${String(month).padStart(2, '0')}` : null), spent: b.spent }; };
    const now = await get();
    return { write: ['supply-budget-set', { store, year, month, budget }], was: now, show: { storeId: store, month: `${year}-${String(month).padStart(2, '0')}`, before: now, newBudget: budget }, done: async () => ({ after: await get() }) };
  },
};

// ── Requests ──────────────────────────────────────────────────────────────
const CREATE_REQUEST = {
  name: 'create_supply_request', title: 'Create a supply request',
  description: 'Send in a supply request for a store, as the New Request form does. It starts as pending and the superusers are told.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { storeId: { type: 'string', enum: STORES, description: 'The store that needs it.' },
    items: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { name: { type: 'string', maxLength: 200 }, quantity: { type: 'integer', minimum: 1, maximum: 9999 },
      unit: { type: 'string', enum: UNITS, description: 'Default units.' }, category: { type: 'string', enum: CATEGORIES, description: 'Default Other.' }, notes: { type: 'string', maxLength: 500 } }, required: ['name', 'quantity'], additionalProperties: false } },
    notes: { type: 'string', maxLength: 1000 }, urgent: { type: 'boolean', description: 'Default false.' }, ...CONFIRM },
    required: ['storeId', 'items'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  plan: async (a) => {
    if (!Array.isArray(a.items) || !a.items.length || a.items.length > 30) throw new UsageError('items must be a list of 1 to 30 items');
    const items = a.items.map((i, n) => {
      known(i, { inputSchema: CREATE_REQUEST.inputSchema.properties.items.items });
      need(i, ['name', 'quantity']);
      if (!(Number.isInteger(i.quantity) && i.quantity >= 1 && i.quantity <= 9999)) throw new UsageError(`items[${n}].quantity must be a whole number from 1 to 9999`);
      return { item_name: words(i.name, `items[${n}].name`, 200), quantity: i.quantity, unit: i.unit == null ? 'units' : oneOf(i.unit, UNITS, 'unit'),
        category: i.category == null ? 'Other' : oneOf(i.category, CATEGORIES, 'category'), ...(i.notes && { notes: words(i.notes, 'item notes', 500) }) };
    });
    const body = { store: oneOf(a.storeId, STORES, 'storeId'), items, priority: a.urgent != null && flag(a.urgent, 'urgent') ? 'urgent' : 'normal', ...(a.notes && { notes: words(a.notes, 'notes', 1000) }) };
    return { write: ['supply-request-create', body], show: { create: body }, done: (r) => ({ requestId: r.id, status: 'pending' }) };
  },
};
const COMMENT = {
  name: 'comment_on_supply_request', title: 'Comment on a supply request',
  description: 'Add a comment to a supply request. The person who asked gets it as a push, and the store sees it on the request.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { requestId: { type: 'string', description: argSpec('requestId').description }, comment: { type: 'string', minLength: 1, maxLength: 1000 }, ...CONFIRM },
    required: ['requestId', 'comment'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  plan: async (a, read) => {
    const id = reqId(a.requestId), note = words(a.comment, 'comment', 1000), r = await readRequest(id, read);
    return { write: ['supply-request-comment', { id, note }], show: { request: requestView(r), comment: note } };
  },
};
const DELETE_REQUEST = {
  name: 'delete_supply_request', title: 'Delete a supply request',
  description: 'Delete one supply request with its items, comments and history, for good. Orders linked to it stay in the budgets.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { requestId: { type: 'string', description: argSpec('requestId').description }, ...CONFIRM }, required: ['requestId'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  plan: async (a, read) => {
    const id = reqId(a.requestId), r = await readRequest(id, read);
    return { write: ['supply-request-delete', { id }], was: r.updated_at, show: { deleteForGood: { ...requestView(r), notes: r.notes, sentIn: r.submitted_at, cost: r.cost, comments: r.history.filter(h => h.type === 'comment').length } } };
  },
};
const CLEAR = {
  name: 'clear_supply_requests', title: 'Clear old supply requests',
  description: 'Delete every supply request older than a number of days (30 at least) in the statuses given, for good, as the page\'s clean-up '
    + 'does. Orders linked to them stay in the budgets.' + PROTOCOL,
  inputSchema: { type: 'object', properties: { olderThanDays: { type: 'integer', minimum: 30, maximum: 3650 }, statuses: { type: 'array', items: { type: 'string', enum: STATUSES }, minItems: 1, description: 'Which ones, e.g. ["ordered"]. A pending request is one nobody has ordered yet.' }, ...CONFIRM },
    required: ['olderThanDays', 'statuses'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  plan: async (a, read) => {
    const days = a.olderThanDays;
    if (!(Number.isInteger(days) && days >= 30 && days <= 3650)) throw new UsageError('olderThanDays must be a whole number from 30 to 3650');
    if (!Array.isArray(a.statuses) || !a.statuses.length) throw new UsageError(`statuses must be a list of: ${STATUSES.join(', ')}`);
    const statuses = [...new Set(a.statuses.map(s => oneOf(s, STATUSES, 'each status')))], cutoff = new Date(Date.now() - days * 864e5).toISOString();
    const all = [];
    for (let offset = 0; ; offset += 200) {
      const b = await read({ action: 'supply-requests', limit: 200, offset });
      all.push(...(b.requests || []));
      if (!b.requests?.length || offset + b.requests.length >= b.total) break;
    }
    const hit = all.filter(r => r.submitted_at < cutoff && statuses.includes(r.status));
    if (!hit.length) throw new QueryError('No request matches; nothing to clear.');
    // The handler counts again and refuses if it finds another number than this.
    return { write: ['supply-requests-purge', { days, statuses, expectCount: hit.length }], was: hit.map(r => r.id).sort(),
      show: { deleteForGood: hit.length, byStatus: Object.fromEntries(statuses.map(s => [s, hit.filter(r => r.status === s).length])),
        requests: hit.slice(0, 50).map(r => ({ requestId: r.id, store: r.store, status: r.status, items: r.item_names, sentIn: r.submitted_at.slice(0, 10) })), ...(hit.length > 50 && { listed: 50 }) },
      done: (r) => ({ deleted: r.deleted }) };
  },
};

const ALL = [CREATE_REQUEST, COMMENT, CONFIRM_MATCH, REJECT_MATCH, ADD_ORDER, CHANGE_ORDER, REMOVE_ORDER, SET_BUDGET, DELETE_REQUEST, CLEAR];
export const SUPPLY_TOOLS = ALL.map(({ plan, ...tool }) => tool);

async function run(tool, args, { read, write }) {
  known(args, tool);
  need(args, tool.inputSchema.required);
  const { confirm, token } = confirmArgs(args), p = await tool.plan(args, read);
  const expected = await tokenOf({ tool: tool.name, write: p.write, was: p.was ?? null });
  if (!confirm) return { preview: PREVIEW, ...p.show, confirmToken: expected };
  if (token !== expected) {
    throw new QueryError('Nothing was written: ' + (token ? 'this no longer matches the preview the confirmToken came from (something changed since). '
      : 'confirm true needs the confirmToken from the preview the user said yes to. ') + 'Preview again without confirm, show the user, and confirm with the new token after they say yes.');
  }
  const r = await write(...p.write);
  console.log(JSON.stringify({ event: 'mcp_supply_write', tool: tool.name, was: p.was ?? null, body: p.write[1] }));
  // It is saved by now: a failed read-back must not look like a failed write, or it would be done twice.
  let after = {};
  try { after = await p.done?.(r) ?? {}; } catch (e) { after = { readBack: `Saved, but reading it back failed (${e.message}); do not retry.` }; }
  return { saved: true, ...p.show, ...after };
}
export const SUPPLY_RUNNERS = Object.fromEntries(ALL.map(t => [t.name, (args, io) => run(t, args, io)]));
