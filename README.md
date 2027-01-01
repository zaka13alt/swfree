# swfree

A service-worker-free web proxy. It rewrites a page's JavaScript with an [acorn](https://github.com/acornjs/acorn) AST pass and installs in-frame API shims, so it proxies without a `ServiceWorker` and without a WASM rewriter. Transports plug in through the [`proxy-transports`](https://www.npmjs.com/package/@mercuryworkshop/proxy-transports) interface, and it exposes a small Scramjet-style frame API.

> ## ⚠️ Alpha
> swfree is **early alpha**. It is a from-scratch experiment and **most real websites will not work yet** — expect broken layouts, failed logins, dead scripts, and sites that render blank. Simple and static pages work best. Do not rely on it for anything. Interfaces will change without notice.

## Live demo

A hosted instance runs at **<https://swfree.zaka13.com/>** — type a URL and press Enter. It uses [`rtls`](https://github.com/zaka13alt/rtls) over Wisp — a Rust/BoringSSL transport that emits a real **Chrome JA4 + HTTP/2 fingerprint**, so TLS-fingerprinting sites don't bail — no service worker. It's a best-effort alpha demo: it may be slow, break on many sites, or go down. Please don't abuse it.

## Why no service worker

Service workers are easy to detect, get unregistered by some filters, and need a secure context + scope gymnastics. swfree does all of its work inside the page:

- The **parent page** holds the transport and the frame API.
- The proxied page lives in a `blob:` **iframe**. Its injected runtime asks the parent for bytes over `postMessage` (transferring `ArrayBuffer`s), so every blob URL it creates belongs to the frame's own origin.
- All rewriting (HTML, CSS, and acorn JS) happens in-frame.

## Quick start

```bash
npm install
npm run build        # -> dist/swfree.js  (single file)
node server.mjs      # demo server on http://localhost:8080
```

Open <http://localhost:8080>, type a URL, press Enter.

### Demo server

`server.mjs` serves the example and `dist/`, and runs a **Wisp server** ([`@mercuryworkshop/wisp-js`](https://www.npmjs.com/package/@mercuryworkshop/wisp-js)) at `ws(s)://<host>/wisp/`. The example (`example/index.html`) loads [`rtls`](https://github.com/zaka13alt/rtls) as an ES module from jsDelivr (the `.wasm` auto-resolves alongside it) and talks to that endpoint, so the demo does real **Chrome-TLS + HTTP/2 over Wisp** — the handshake runs client-side in BoringSSL/wasm, so the JA4/H2 fingerprint is Chrome's regardless of the exit IP, no service worker involved.

```bash
node server.mjs 8080            # port (default 8080)
node server.mjs 8080 127.0.0.1  # port + bind host
```

It also keeps a server-side relay, `POST /__fetch?url=…` (fetches the target server-side; status + headers travel in `x-swf-*` response headers). The example falls back to this `serverTransport()` only if rtls can't start. The status chip shows which transport is live (`rtls` or `relay`).

> Both the Wisp endpoint and the `/__fetch` relay are **dev-only open relays**: they will proxy any URL for any caller. Do not leave them exposed on a public host.

## Single file (from a CDN)

Because swfree uses **no service worker**, the whole engine is just a script — so a working proxy can be **one static HTML file** with nothing to build and no backend of its own. [`example/single.html`](example/single.html) is exactly that: it loads `swfree` and [`rtls`](https://github.com/zaka13alt/rtls) straight from jsDelivr and only needs a Wisp endpoint to reach out through.

**Try it live:** <https://swfree.zaka13.com/example/single.html>

```html
<script src="https://cdn.jsdelivr.net/gh/zaka13alt/swfree@main/dist/swfree.js"></script>
<script type="module">
  import RtlsTransport from "https://cdn.jsdelivr.net/gh/zaka13alt/rtls@main/dist/rtls.all.js";
  const t = new RtlsTransport({ wisp: "wss://swfree.zaka13.com/wisp/" });
  await t.init();
  SWFree.createFrame(document.getElementById("view"), { transport: t }).go("https://example.com");
</script>
```

Drop `single.html` on any static host (GitHub Pages, an R2/S3 bucket, a CDN) and it works — there is no server to run, since the transport dials out over Wisp from the client. It defaults to the demo Wisp server `wss://swfree.zaka13.com/wisp/` and lets you change it under **Settings → Wisp endpoint** (saved in `localStorage`, applied on reload) to point at your own server. Unlike the full `example/index.html`, there is **no `/__fetch` relay fallback** — a standalone file has no backend — so if rtls can't reach the Wisp endpoint, fix the address in Settings.

> Pin a version instead of `@main` (e.g. `@0.1.0` or a commit SHA) for a stable, cache-friendly CDN URL; `@main` tracks the latest push, which jsDelivr may cache for a while.

Served locally by the demo server at <http://localhost:8080/example/single.html>.

## Using a real transport

swfree only knows the `ProxyTransport` interface, so any `proxy-transports` transport drops in (rtls / epoxy / libcurl over Wisp). The demo uses [`rtls`](https://github.com/zaka13alt/rtls) for a real Chrome TLS/H2 fingerprint:

```js
import { createFrame } from "swfree";
import RtlsTransport from "https://cdn.jsdelivr.net/gh/zaka13alt/rtls@main/dist/rtls.all.js";

const transport = new RtlsTransport({ wisp: "wss://your-wisp-server/wisp/" });
const frame = createFrame(document.getElementById("view"), { transport });
frame.go("https://example.com");
```

The built-in `fetchTransport()` is itself a `ProxyTransport` over `window.fetch` (useful for same-origin / CORS-enabled targets and tests). The default when no transport is passed is `fetchTransport()`.

### The interface swfree builds against

```ts
interface ProxyTransport {
  init(): Promise<void>;
  ready: boolean;
  connect(url, protocols, headers, onopen, onmessage, onclose, onerror): [send, close];
  request(remote: URL, method, body, headers, signal): Promise<TransferrableResponse>;
}
```

## Frame API

```js
const frame = createFrame(target, { transport });
// target: an <iframe> to adopt, or a container to append a new one to.
// opts: { transport, emulateServiceWorker }  // see "Service worker emulation"

frame.go(url);        // navigate
frame.back();
frame.forward();
frame.reload();
frame.on("navigate", (url, title) => { /* address bar */ });
frame.frame;          // the underlying <iframe>
frame.destroy();
```

## What it does today

- Acorn JS rewrite (scope-aware) of `location`, `window`/`self`/`globalThis`/`top`/`parent`, `history`, `postMessage`, `eval` (kept as direct eval, arg rewritten), `new Function`, dynamic `import()`, `fetch`/`XMLHttpRequest`/`WebSocket`/`EventSource`/`Worker`/`SharedWorker`/`importScripts`.
- `$sf` shims: a `location` proxy that reports the **proxied** URL, window/document proxies, and `fetch`/XHR/WebSocket/EventSource/history over the transport bridge.
- **Per-origin storage isolation:** `localStorage`, `sessionStorage`, and `IndexedDB` are namespaced by the *proxied* site's origin (backed by the real stores with a `swf:…:<origin>:` prefix), so sites don't collide or leak into each other or the host page; and a persistent cookie jar (domain/path/secure/httpOnly/expiry aware) is kept across reloads. Workers and the emulated SW share the same per-origin IDB namespace as their page.
- HTML + CSS rewriting, resource blobbing through the transport, and a `MutationObserver` for dynamically-inserted nodes.
- Links are neutralized to `javascript:void(0)` with the real target stashed on `data-swf-href`, so a missed click (or middle-click / open-in-new-tab) can't reach the real origin; navigation is driven from the stash.
- **Shadow DOM:** `attachShadow` is hooked so links/resources inside shadow trees (including `mode:"closed"`, e.g. Reddit's `shreddit-*` Lit components) are processed and observed, with a per-root capture-phase click handler — because `composedPath()` is redacted for closed roots at document-level listeners, clicks must be caught from inside the tree.
- A FOUC guard that keeps the page hidden until stylesheets apply.
- Native-hiding of the `$sf` internals (`toString`, enumeration) so bot/anti-proxy checks see less.

## Service worker emulation (experimental, opt-in)

swfree deliberately registers no `ServiceWorker`. By default `navigator.serviceWorker.register()` resolves to an inert stub, which is enough for most sites but breaks ones that *hard-gate* on a working SW (offline-first PWAs, some auth/precache flows).

Pass `emulateServiceWorker: true` to `createFrame` (the demo exposes it as `?swemu=1`) to turn on a fake SW: the registered script (with its `importScripts` deps inlined through the transport) is run in a real `Worker` (its own realm), and given a `ServiceWorkerGlobalScope`-ish environment — `install`/`activate`/`fetch`/`message` events, `caches`/`CacheStorage` (with `ignoreSearch`), `clients` (with working `postMessage` back to the page), `registration` + `navigationPreload` state, `skipWaiting`. Page `fetch()` **and** `XMLHttpRequest` for `GET`/`HEAD` are dispatched to the worker's `fetch` handlers first; if one calls `respondWith`, that response is used, otherwise the request falls through to the normal transport.

```js
const frame = createFrame(target, { transport, emulateServiceWorker: true });
```

> **⚠️ May be unstable.** Response bodies cross the worker boundary buffered (not streamed), so media/range responses from the SW won't seek; top-level navigation doesn't fire a SW `fetch` event; `importScripts` is inlined only for static string literals (dynamic/runtime calls are best-effort sync-XHR); the SW's `caches` live in-memory for the worker's lifetime (not persisted to disk); and heavy `install` precaches are slow over the tunnel. It makes many SW-dependent sites work; it is not a spec-complete service worker. Off by default.

## Known limitations (alpha)

- Many dynamic, login-heavy, or framework-heavy sites break.
- WebSockets relay through transports whose `connect()` is implemented (epoxy does); the `/__fetch` relay fallback does not.
- Worker/`importScripts` initial script loads are synchronous and limited; nested workers are incomplete.
- CSS `url()` is rewritten to absolute, not always blobbed.
- `EventSource` is a non-streaming best-effort.
- ES module graphs are resolved (relative + import-map specifiers, built as blobs), **except circular / self-imports** — a webpack live-binding pattern (`import * as x from "./self.js"`) can't be satisfied by blob URLs without a service worker, so that one module edge fails (the rest of the page still loads).
- Anti-bot sites (reddit, stackoverflow, …) may 403/406 the datacenter/VPN exit IP of whatever transport you use — that's IP reputation, not swfree.

## Build

`npm run build` bundles everything (including the in-frame runtime, which is embedded as a string) into a single `dist/swfree.js` via esbuild.

```
src/
  index.js            entry / exports
  frame.js            parent-side Frame API + transport bridge server
  runtime.js          in-frame runtime (bundled + injected)
  transports.js       fetchTransport(), resolveTransport()
  client/             shims, bridge, net, dom, worker, nativehide
  rewrite/            js (acorn), html, css
```

## License

MIT
