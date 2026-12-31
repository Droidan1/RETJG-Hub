// 🛑 A browser check never reaches the live API (api.retjghub.com).
//
// Each scripts/browser-*.mjs answers the worker itself, in the page. Several used to end their fetch mock with
// `return real(u, o)`, so any call they did not model (the dashboard's own boot reads: history, live sales, hourly,
// announcement…) went to production. The API refused them on CORS, which is the only reason anyone noticed
// (browser-inventory-receiver failed "no page errors of our own" for months, #498). A check run by hand must not touch
// production at all, refused or not.
//
// Two pieces, used together:
//   - apiRest: a page-side answerer for the calls a check does not model. Pass it to addInitScript, then end the
//     fetch mock with `if (s.startsWith('https://api.retjghub.com/')) return window.__apiRest(s);` instead of handing
//     the call to the real fetch. Empty answers in the boot reads' shapes, else { ok: true }.
//   - blockLiveApi(ctx): the backstop. Aborts every request still heading for the host (fetch, <img>, beacon, iframe:
//     anything the mock does not see) and records it; check `hits.length === 0` before closing the context.
// 🛑 Neither piece sees a frame Chrome runs in a process of its own: an <iframe sandbox=""> (an email preview) or a
// cross-site frame. Playwright's routes, page and context, never get its requests, so `hits` stays empty while they go
// out. Launch with `--disable-features=IsolateSandboxedIframes` for a sandboxed preview (browser-deals-emails).
// scripts/find-live-api-leaks.sh finds a leak: it runs the checks with the host resolved to a local listener that
// counts connections. A check that leaks can still pass every one of its own checks.
export const LIVE_API = 'https://api.retjghub.com/';

export function apiRest() {
  window.__apiRest = (s) => {
    const J = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (/[?&]history_d1=true/.test(s)) return J({});
    if (/[?&]store=[^&]+&since=/.test(s)) return J({ aggregate: { total: 0, retail: 0, bin: 0, avgCart: 0, avgItems: 0,
      orderCount: 0, avgTxnSec: 0, avgASP: 0 }, channels: null });
    return J({ ok: true });
  };
}

export async function blockLiveApi(ctx) {
  const hits = [];
  await ctx.route(LIVE_API + '**', r => { hits.push(r.request().url()); return r.abort(); });
  await ctx.addInitScript(apiRest);
  return hits;
}
