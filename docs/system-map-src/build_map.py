#!/usr/bin/env python3
"""Merge the inventories into the system-map data model and write the page.

Inputs (scratchpad): inv-pages.json, inv-worker-a.json, inv-worker-b.json, inv-systems.json
Output: <worktree>/docs/system-map.html
"""
import json, re, sys, os, collections

SP = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(SP, 'system-map.html')
COMMIT = sys.argv[2] if len(sys.argv) > 2 else 'main'
BUILT = sys.argv[3] if len(sys.argv) > 3 else ''

L = lambda f: json.load(open(os.path.join(SP, f)))
P, WA, WB, S = L('inv-pages.json'), L('inv-worker-a.json'), L('inv-worker-b.json'), L('inv-systems.json')

# ── data sets: table / KV / R2 → group ────────────────────────────────────
DATA = [
 ('sales', 'Daily sales & budget', 'One row per store per day: till sales, budget, hours and last year. Fed by Clover and the budget Sheet.',
  ['daily_sales', 'last_year_sales'], ['week-summary', 'snapshot', 'sales:', 'daily-brief']),
 ('items', 'Item & category sales', 'Item-level snapshot of each day, with L2/L3 categories and costs. The source of margin and category reports.',
  ['item_cache', 'item_day_lines'], ['items:', 'item-hours', 'item-cats', 'item-costs', 'category-costs', 'item-overrides', 'costs_key', 'overrides_key', 'clover-categories', 'clover-{resource}', 'asp-velocity', 'repair-backup', 'backupprefix']),
 ('payments', 'Payments & refunds', 'Clover payments and refunds banked before Clover forgets them (~90 days).',
  ['payment_archive', 'payment_archive_days', 'payment_archive_items'], ['payment:']),
 ('discounts', 'Discounts & returns', 'Discount lines and classes per day, and returns.',
  ['discount_classes', 'discount_days', 'discount_lines'], ['discount:']),
 ('channel', 'Auction & channel sales', 'Live-sales totals per store/day from the auction email and Whatnot.',
  ['channel_sales'], ['channel:']),
 ('whatnot', 'Whatnot shows & orders', 'Mirror of both Whatnot accounts: shows, orders, items, products.',
  ['whatnot_ledger', 'whatnot_order_items', 'whatnot_orders', 'whatnot_products', 'whatnot_show_analytics', 'whatnot_shows', 'whatnot_sync'], ['whatnot:']),
 ('plans', 'Live show plans', 'Show Planner: planned shows, budgets and days off.',
  ['live_plan_budgets', 'live_plan_days_off', 'live_plan_settings', 'live_show_plans'], ['live-plan:']),
 ('ecom', 'E-commerce orders', 'Sellercloud orders and products for the five e-commerce companies.',
  ['ecom_order_items', 'ecom_orders', 'ecom_products'], ['ecom:']),
 ('ebay', 'eBay cases', 'Cases sent in by the external eBay case handler.',
  ['ebay_actions', 'ebay_cases', 'ebay_handler_state'], ['ebay:']),
 ('trucks', 'Trucks & pallets', 'Received trucks and the pallets logged off them.',
  ['trucks', 'truck_pallets'], ['truck:']),
 ('manifests', 'Load manifests', 'Vendor manifests and their lines, with each vendor\'s remembered column layout.',
  ['manifests', 'manifest_lines', 'vendor_templates'], ['manifest:']),
 ('obuys', 'Opportunity buys', 'Opportunity buys and the units each store takes.',
  ['ob_buys', 'ob_buy_stores'], ['ob:']),
 ('mos', 'Out of stock (MOS)', 'Items and pallets marked out of stock.',
  ['mos_entries', 'mos_pallets'], ['mos:']),
 ('backroom', 'Backroom counts', 'Weekly backroom pallet counts, photos and the summary sends.',
  ['backroom_categories', 'backroom_counts', 'backroom_photos', 'backroom_submission_log', 'backroom_submissions', 'backroom_summary_sends'], ['backroom:']),
 ('bins', 'Bin dumps', 'What went into the bins, by store and day, and the bin groups.',
  ['bin_dumps'], ['bin-dump', 'bin-groups']),
 ('tickets', 'Friday bin tickets', 'Website ticket reservations, orders, numbers and settings.',
  ['ticket_email_keys', 'ticket_events', 'ticket_numbers', 'ticket_orders', 'ticket_settings', 'marketing_contacts'], ['ticket:']),
 ('pricing', 'Pricing & stickers', 'Buy criteria, price stickers and their codes, shelf counts and furniture pricing.',
  ['merch_criteria', 'merch_criteria_versions', 'sticker_codes', 'sticker_prints', 'shelf_counts', 'furniture_bands', 'furniture_pieces'], ['merch:', 'retail-retry', 'sticker']),
 ('signs', 'Saved signs', 'Sign Studio\'s saved signs and folders.',
  ['saved_signs'], ['sign:']),
 ('sales_sched', 'Sale schedules', 'Timed price changes the scheduler pushes to Clover every minute.',
  ['sale_schedules'], ['sale-scheduler']),
 ('supply', 'Supply requests', 'Store supply requests, items, history and budgets.',
  ['supply_budgets', 'supply_request_history', 'supply_request_items', 'supply_requests'], ['supply:']),
 ('content', 'Marketing photos', 'Manager photo submissions, captions, drafts, videos, covers and the publish log.',
  ['marketing_drafts', 'marketing_photos', 'marketing_publish_log', 'marketing_thumbnails', 'marketing_videos', 'content_settings', 'social_drafts', 'facebook_page_targets'], ['marketing:', 'content:']),
 ('flow', 'Promo flow calendar', 'Promo weeks and segments for the Flow Calendar.',
  ['marketing_flow', 'flow_segments'], ['flow:']),
 ('fbc', 'Facebook comments', 'Comments pulled from the Pages for the review queue.',
  ['fb_comments'], ['fb-comment']),
 ('meta', 'Meta ad results', 'Daily ad insights from Meta.',
  ['meta_ad_insights'], ['meta:']),
 ('site', 'Website content', 'What the Hub publishes to bargainlane.com: store settings, hours overrides, slides, bin and retail previews.',
  ['store_settings', 'store_day_overrides', 'site_slides', 'bin_previews', 'photo_upload_links', 'content_audit'], ['site-slide', 'store-settings', 'bin-preview', 'site:']),
 ('visits', 'Website visits', 'Visitors and Directions taps, read from Cloudflare and cached.',
  [], ['site-analytics']),
 ('catalog', 'Clover catalog (live)', 'Not stored in the Hub: items, prices and categories are read from Clover and written back to it on demand.',
  [], []),
 ('media', 'Photos & media (R2)', 'Every uploaded photo, video and generated image, in the R2 bucket.',
  [], []),
 ('problems', 'Problem reports', 'Errors and stuck screens reported by the app, and muted kinds.',
  ['problem_reports', 'problem_kinds'], ['problem:']),
 ('people', 'People & access', 'Users, grants, businesses and stores, sign-in sessions and codes.',
  ['users', 'users_new', 'user_grants', 'sessions', 'magic_links', 'webauthn_credentials', 'businesses', 'business_units', 'pin_reveals'], ['webauthn', 'session:']),
 ('notify', 'Notifications', 'Push subscriptions, preferences, the send log, reminder claims and page schedules.',
  ['push_subscriptions', 'notification_log', 'notification_preferences', 'reminder_sends', 'page_settings'], ['push:', 'announcement']),
]
T2D = {t: d[0] for d in DATA for t in d[3]}
DLABEL = {d[0]: d[1] for d in DATA}
# data sets every signed-in request touches: never a page-to-page connection
APP_WIDE = {'people', 'notify', 'media'}  # used everywhere: not page-to-page data
LOGS = {'lookup_log'}  # usage logs, not data a page shows
APP_WIDE_OWNERS = {'admin-settings': {'people', 'notify'}, 'settings': {'notify'}, 'submit-photos': {'media'}, 'content': {'media'}}
CATALOG_ACTS = {'inventory-items', 'clover-categories', 'create-clover-item', 'update-clover-item', 'delete-clover-item',
                'refresh-item-cats', 'sticker-check', 'sticker-create-price-point'}
PSEUDO = {'(store live)': ({'sales'}, {'sales'}), 'history_d1': ({'sales'}, set()), 'history': ({'sales'}, set())}

def kv2d(k):
    k = k.lower()
    for d in DATA:
        for pre in d[4]:
            if pre and pre in k:
                return d[0]
    return None

unknown = collections.Counter()
def dsets(a, which):
    out = set()
    if a.get('action') in CATALOG_ACTS and (which == 'Reads' or re.search(r'create|update|delete|price-point', a['action'])):
        out.add('catalog')
    for t in a.get('d1' + which, []) or []:
        t = re.sub(r'[^a-z0-9_]', '', str(t).lower())
        if t in LOGS: continue
        if t in T2D: out.add(T2D[t])
        elif t: unknown['table:' + t] += 1
    for k in a.get('kv' + which, []) or []:
        d = kv2d(str(k))
        if d: out.add(d)
        else: unknown['kv:' + str(k)] += 1
    for r in a.get('r2', []) or []:
        r = str(r).lower()
        if (which == 'Writes' and any(w in r for w in ('put', 'write', 'delete', 'multipart'))) or (which == 'Reads' and any(w in r for w in ('get', 'read', 'list', 'head'))):
            out.add('media')
    return out

# ── actions ────────────────────────────────────────────────────────────────
ACT = {}
for src in (WA, WB):
    for a in src['actions']:
        name = a['action']
        if name in ACT:  # merge duplicates (an action split across two handlers)
            b = ACT[name]
            for k in ('methods', 'd1Reads', 'd1Writes', 'kvReads', 'kvWrites', 'r2', 'externals'):
                b[k] = sorted(set(b.get(k) or []) | set(a.get(k) or []))
            continue
        ACT[name] = dict(a)

# ── nodes ──────────────────────────────────────────────────────────────────
nodes, edges = [], []
SECT_ORDER = []
def sect_id(s):
    return re.sub(r'[^a-z0-9]+', '-', (s or 'other').lower()).strip('-') or 'other'

PAGE_SKIP = {'no-access', 'menu'}
SECTIONS = [
 ('hub', 'Hub', ['landing']),
 ('store', 'Store (Bargain Lane)', ['dashboard', 'store-detail', 'all-stores-detail', 'weekly-summary', 'discounts', 'labor', 'supply-request']),
 ('inventory', 'Inventory', ['inventory-receiver', 'inventory-viewer', 'inventory-add', 'inventory-sale', 'bin-dump', 'mos', 'backroom', 'opportunity-buys']),
 ('merch', 'Merchandising', ['merch-scan', 'merch-signs', 'merch-products']),
 ('marketing', 'Marketing', ['content', 'submit-photos', 'comments', 'marketing', 'flow-calendar']),
 ('website', 'Website', ['bin-preview', 'store-settings', 'home-slides', 'site-analytics', 'bin-tickets', 'bin-checkin']),
 ('live', 'Live Sales', ['live-overview', 'live-shows', 'live-calendar', 'live-planner', 'live-auction', 'live-promotion', 'live-money']),
 ('ecom', 'E-Commerce', ['ecom-overview', 'ecom-company', 'ebay-cases']),
 ('account', 'Account & admin', ['settings', 'accessibility', 'admin-settings']),
]
P2S = {pid: sid for sid, _, ps in SECTIONS for pid in ps}
TITLE = {'landing': 'Hub landing', 'store-detail': 'Store detail', 'all-stores-detail': 'All stores detail',
 'ecom-company': 'E-com company detail', 'ecom-overview': 'E-com overview', 'live-overview': 'Live Sales overview',
 'bin-checkin': 'Bin ticket check-in', 'site-analytics': 'Website analytics', 'live-promotion': 'Live promotion',
 'merch-products': 'Products', 'admin-settings': 'Admin', 'marketing': 'Ad reporting'}
page_ids = set()
for p in P['pages']:
    pid = p['id'].replace('page-', '')
    if pid in PAGE_SKIP:
        continue
    page_ids.add(pid)
    sid = P2S.get(pid)
    assert sid, 'page without a section: ' + pid
    nodes.append({'id': pid, 'kind': 'page', 'label': TITLE.get(pid) or p.get('title') or pid, 'group': sid,
                  'purpose': p.get('purpose', ''), 'roles': p.get('roles', '')})

for d in DATA:
    nodes.append({'id': 'd-' + d[0], 'kind': 'data', 'label': d[1], 'note': d[2],
                  'tables': d[3] + (['R2 bucket bl-marketing-media'] if d[0] == 'media' else []) + (['KV site-analytics cache'] if d[0] == 'visits' else [])})

# outside systems: curated from inv-systems.json (statuses, direction) — edges below
EXT = [
 ('x-clover', 'Clover POS', 'both', 'live', 'Seven merchant accounts. The Hub pulls orders, payments and items nightly at 03:55 UTC and live on every dashboard load; it writes prices back from the sale scheduler and item edits.'),
 ('x-sheet', 'Budget & hours Sheet', 'in', 'live', 'The HR-maintained Google Sheet, pulled nightly after the Clover snapshot: budgets, budgeted labor, worked hours.'),
 ('x-auction', 'Auction email feed', 'in', 'live', 'Apps Script reads the daily Looker auction email every 10 minutes and posts it to ingest.'),
 ('x-whatnot', 'Whatnot (2 accounts)', 'in', 'live', 'Hourly sync of shows, orders and items from both seller accounts. The API cannot create shows.'),
 ('x-sellercloud', 'Sellercloud', 'in', 'live', 'E-commerce orders for five companies every 15 minutes. Order lines carry no cost.'),
 ('x-ebay', 'eBay case handler', 'in', 'inert', 'An outside handler posts eBay cases in with a token. Tables and token exist in prod; whether cases are flowing is unchecked.'),
 ('x-cfa', 'Cloudflare analytics', 'in', 'live', 'Website visitors and Directions taps, read in 7-day pieces.'),
 ('x-site', 'bargainlane.com', 'both', 'live', 'The public site (own worker). Reads store pages, slides, tickets and images from /public/v1; writes Friday ticket reservations back.'),
 ('x-claude', 'Claude (MCP) & CLI', 'both', 'live', '36 read tools and 14 previewed writes (supply, Clover items, website). The CLI runs the same 36 reads.'),
 ('x-buffer', 'Buffer', 'out', 'live', 'Publishes Facebook and Google Business posts; status read back every minute. Website-preview drafts switch unverified.'),
 ('x-meta', 'Meta / Facebook', 'both', 'live', 'Daily ad insights (live). Comment ingest is inert until the Page token has pages_read_user_content. Direct Page publishing replaced by Buffer.'),
 ('x-resend', 'Email (Resend)', 'out', 'live', 'Executive summary, weekly digest, truck received, supply, backroom, login codes, invites, Friday ticket mails.'),
 ('x-push', 'Phone push', 'out', 'live', 'Daily and hourly sales pushes, supply, backroom reminders, scheduler and snapshot alerts, problem reports, eBay alerts.'),
 ('x-ai', 'Claude API (AI)', 'both', 'live', 'Captions, pallet-tag reading, Price Scan lookups.'),
 ('x-gemini', 'Gemini images', 'both', 'inert', 'AI cover images for Content Studio; on hold for Google billing, prod status unverified.'),
 ('x-web', 'TinyFish / Firecrawl', 'both', 'live', 'Web search and scrape for Price Scan retail prices, budget-capped.'),
 ('x-paylocity', 'Paylocity hours', 'in', 'planned', 'Not built. Hours still come from the Sheet; lead is an SFTP export via Drive and Apps Script.'),
]
for x in EXT:
    nodes.append({'id': x[0], 'kind': 'ext', 'label': x[1], 'dir': x[2], 'status': x[3], 'note': x[4]})

def E(s, t, k):
    edges.append({'s': s, 't': t, 'k': k})

# outside ↔ data (flow direction s → t)
for s, ts in {
    'x-sheet': ['sales'], 'x-auction': ['channel'], 'x-whatnot': ['whatnot', 'channel'],
    'x-sellercloud': ['ecom'], 'x-ebay': ['ebay'], 'x-cfa': ['visits'], 'x-meta': ['meta', 'fbc'],
    'x-site': ['tickets'], 'x-clover': ['sales', 'items', 'payments', 'discounts', 'catalog'], 'x-ai': ['content', 'trucks', 'pricing'], 'x-claude': ['supply', 'site', 'media', 'catalog'],
    'x-gemini': ['media'], 'x-web': ['pricing'], 'x-paylocity': ['sales'],
}.items():
    for t in ts: E(s, 'd-' + t, 'write')
for s, ts in {
    'sales_sched': ['x-clover'], 'catalog': ['x-clover'],
    'site': ['x-site'], 'media': ['x-site', 'x-buffer'], 'tickets': ['x-resend'], 'sales': ['x-claude', 'x-resend', 'x-push'],
    'items': ['x-claude'], 'channel': ['x-claude', 'x-resend'], 'whatnot': ['x-claude'], 'ecom': ['x-resend'],
    'content': ['x-buffer', 'x-meta'], 'trucks': ['x-resend', 'x-claude'], 'supply': ['x-resend', 'x-push', 'x-claude'],
    'backroom': ['x-resend', 'x-push'], 'mos': ['x-claude'], 'bins': ['x-claude'], 'discounts': ['x-claude'],
    'visits': ['x-claude'], 'problems': ['x-push'], 'plans': [], 'flow': [], 'ebay': ['x-push'], 'people': ['x-resend'],
}.items():
    for t in ts: E('d-' + s, t, 'read')

# pages → data via the actions each page calls
callers = collections.defaultdict(set)
miss_act = collections.Counter()
LINK_FIX = {'page-' + x: x for x in page_ids}
for p in P['pages']:
    pid = p['id'].replace('page-', '')
    if pid not in page_ids: continue
    acts = [a['action'] for a in p.get('actions', [])]
    for st in p.get('subTabs', []) or []:
        acts += [a if isinstance(a, str) else a.get('action', '') for a in st.get('actions', [])]
    R, W = set(), set()
    for an in acts:
        an = an.strip()
        a = ACT.get(an)
        if an in PSEUDO:
            R |= PSEUDO[an][0]; W |= PSEUDO[an][1]; continue
        if not a:
            if an: miss_act[an] += 1
            continue
        callers[an].add(pid)
        R |= dsets(a, 'Reads'); W |= dsets(a, 'Writes')
    keep = APP_WIDE_OWNERS.get(pid, set())
    for d in sorted(R - (APP_WIDE - keep)): E('d-' + d, pid, 'read')
    for d in sorted(W - (APP_WIDE - keep)): E(pid, 'd-' + d, 'write')
    for t in p.get('navigatesTo', []) or []:
        m = re.match(r'(?:page-)?([a-z0-9-]+)', t.strip())
        t = m.group(1) if m else t
        if t in page_ids and t != pid: E(pid, t, 'link')

# other callers
for t in S['mcp']['tools']:
    for an in re.split(r'[ ,/]+', t['hubAction']):
        if an in ACT: callers[an].add('x-claude')
for f in S.get('feeders', []):
    m = re.search(r'action=([a-z0-9-]+)', f.get('hubAction', ''))
    if m and m.group(1) in ACT: callers[m.group(1)].add('x-auction')
for an, a in ACT.items():
    if 'ebay' in an and 'ingest' in an: callers[an].add('x-ebay')
for an in ('agent-identity',):  # the MCP worker resolves who is asking
    if an in ACT: callers[an].add('x-claude')

# app-wide callers (login, settings, push subscribe…) from the pages inventory
for w in P.get('appWide', []) or []:
    for an in w.get('actions', []) or []:
        an = an if isinstance(an, str) else an.get('action', '')
        if an in ACT: callers[an].add('every page (app-wide)')

actions = []
for an in sorted(ACT):
    a = ACT[an]
    ds = sorted('d-' + x for x in dsets(a, 'Reads') | dsets(a, 'Writes'))
    ext_names = sorted(set(a.get('externals') or []))
    actions.append({'a': an, 'area': a.get('domain', ''), 'note': a.get('note', ''), 'callers': sorted(callers.get(an, [])),
                    'data': ds, 'tables': sorted(set((a.get('d1Reads') or []) + (a.get('d1Writes') or []))), 'ext': ext_names})

# planned
planned = [
 {'name': 'Paylocity hours feed', 'connects': 'Real worked hours into Labor instead of the Sheet; API too costly, SFTP export is the lead.', 'doc': 'memory: paylocity-hours-feed'},
 {'name': 'Website email signup (Klaviyo)', 'connects': 'bargainlane.com form to Klaviyo; ticket opt-ins already collect contacts.', 'doc': 'docs/plans/bargainlane-website.md'},
 {'name': 'Flat pricing (Paisley)', 'connects': 'Paisley fixed-price buttons to stickers and Price Scan.', 'doc': 'docs/plans/flat-pricing.md'},
 {'name': 'Retail price API', 'connects': 'Walmart Affiliate / RedCircle to replace scraping in Price Scan.', 'doc': 'memory: retail-price-sources-research'},
 {'name': 'Friday tickets, later slices', 'connects': 'T4 wording, door grants and check-in between site and Hub.', 'doc': 'docs/plans/bin-tickets.md'},
]

ids = [n['id'] for n in nodes]
assert len(ids) == len(set(ids)), [i for i in ids if ids.count(i) > 1]
M = {'meta': {'commit': COMMIT, 'built': BUILT}, 'sections': [{'id': s, 'label': l} for s, l, _ in SECTIONS],
     'nodes': nodes, 'edges': edges, 'actions': actions, 'planned': planned,
     'notes': ['Sign-in, sessions and notification settings are used by every page, so they are kept off the page-to-page counts.',
               'The website only reaches the Hub through /public/v1; its one write is a Friday ticket reservation.',
               'Live sales count inside Bargain Lane net sales: till plus auction plus Whatnot.']}

tpl = open(os.path.join(SP, 'system-map.template.html')).read()
blob = json.dumps(M, separators=(',', ':')).replace('</', '<\\/')
open(OUT, 'w').write(tpl.replace('__DATA__', blob))

print('pages', len(page_ids), 'actions', len(actions), 'edges', len(edges), 'bytes', len(blob))
print('unknown tables/kv (top):', unknown.most_common(40))
print('page actions not in worker inventory:', miss_act.most_common(60))
print('actions with no caller:', sum(1 for a in actions if not a['callers']))

# ── diagnostics ──
rel = collections.defaultdict(lambda: [set(), set(), set()])
for e in edges:
    if e['k'] == 'read' and e['t'] in page_ids: rel[e['t']][0].add(e['s'][2:])
    if e['k'] == 'write' and e['s'] in page_ids: rel[e['s']][1].add(e['t'][2:])
    if e['k'] == 'link': rel[e['s']][2].add(e['t'])
for pid in sorted(page_ids):
    r = rel[pid]; print(f"{pid:22} R={sorted(r[0])} W={sorted(r[1])} L={sorted(r[2])}")
dn = {d[0] for d in DATA}
for d in DATA:
    rs = [e['t'] for e in edges if e['s'] == 'd-' + d[0] and e['t'] in page_ids]; ws = [e['s'] for e in edges if e['t'] == 'd-' + d[0] and e['s'] in page_ids]
    print(f"DATA {d[0]:12} readers={len(rs)} writers={len(ws)}")
print('NO CALLER:', [a['a'] for a in actions if not a['callers']])
