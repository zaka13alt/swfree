# swfree

A web proxy that runs without a service worker.

swfree rewrites each page's JavaScript with an [acorn](https://github.com/acornjs/acorn) AST pass and shims browser APIs inside the frame, so it needs neither a `ServiceWorker` nor a WASM rewriter. It works with any [`proxy-transports`](https://www.npmjs.com/package/@mercuryworkshop/proxy-transports) transport and has a small, Scramjet-style frame API.

### **[Try the live demo →](https://swfree.zaka13.com/)**

> [!WARNING]
> **swfree is early alpha, and some websites don't work yet.** You should expect broken layouts, failed logins, dead scripts, and blank pages. Simple, static pages work best. Don't rely on it for anything; interfaces will change without notice.

**Contents:** [Quick start](#quick-start) · [Usage](#usage) · [How it works](#how-it-works) · [Service worker emulation](#service-worker-emulation-experimental) · [Limitations](#known-limitations) · [Development](#development)

## Quick start

```bash
npm install
npm run build      # bundles to dist/swfree.js
node server.mjs    # http://localhost:8080
```

Open <http://localhost:8080>, type a URL, and press Enter.

To change the port or bind address:

```bash
node server.mjs 8080 127.0.0.1    # port, host
```

> [!CAUTION]
> The demo server is an **open relay**: its `/wisp/` and `/__fetch` endpoints proxy any URL for any caller. This means anyone can visit and use the demo server.

## Usage

```js
import { createFrame } from "swfree";
import RtlsTransport from "https://cdn.jsdelivr.net/gh/zaka13alt/rtls@main/dist/rtls.all.js";

const transport = new RtlsTransport({ wisp: "wss://your-wisp-server/wisp/" });
const frame = createFrame(document.getElementById("view"), { transport });

frame.on("navigate", (url, title) => { /* update your address bar */ });
frame.go("https://example.com");
```

### `createFrame(target, options)`

`target` is either an `<iframe>` to adopt or a container to append a new one to.

| Option | Default | Description |
| --- | --- | --- |
| `transport` | `fetchTransport()` | Any `ProxyTransport` |
| `emulateServiceWorker` | `false` | Turns on [service worker emulation](#service-worker-emulation-experimental) |

The returned frame has:

| Member | Description |
| --- | --- |
| `go(url)` | Navigate to a URL |
| `back()`, `forward()`, `reload()` | History controls |
| `on("navigate", (url, title) => …)` | Called on navigation |
| `frame` | The underlying `<iframe>` |
| `destroy()` | Tear down the frame |

### Transports

Any `proxy-transports` transport works, including rtls, epoxy, and libcurl over Wisp.

- **[`rtls`](https://github.com/zaka13alt/rtls)** is what the demo uses. It runs the TLS handshake client-side in BoringSSL/WASM and emits a real Chrome JA4 and HTTP/2 fingerprint, so sites that fingerprint TLS see Chrome whatever the exit IP.
- **`fetchTransport()`** is built in and wraps `window.fetch`. It's useful for tests and for same-origin or CORS-enabled targets.

<details>
<summary>The <code>ProxyTransport</code> interface</summary>

```ts
interface ProxyTransport {
  init(): Promise<void>;
  ready: boolean;
  connect(url, protocols, headers, onopen, onmessage, onclose, onerror): [send, close];
  request(remote: URL, method, body, headers, signal): Promise<TransferrableResponse>;
}
```

</details>

## How it works

Service workers are easy to detect, get unregistered by some filters, and need a secure context and careful scoping. swfree does everything inside the page instead:

1. The **parent page** holds the transport and the frame API.
2. The **proxied page** runs in a `blob:` iframe with an injected runtime.
3. The runtime asks the parent for bytes over `postMessage`, transferring `ArrayBuffer`s. Every blob URL it creates therefore belongs to the frame's own origin.
4. HTML, CSS, and JavaScript are all rewritten **in the frame**.

### What's supported

- **JavaScript:** scope-aware rewriting of:
  - globals: `location`, `window`, `self`, `globalThis`, `top`, `parent`, `history`, `postMessage`
  - dynamic code: `eval` (still a direct eval), `new Function`, `import()`
  - network and workers: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `importScripts`
- **API shims:** `location` reports the proxied URL, `window` and `document` are proxied, and network calls go through the transport.
- **Storage:** `localStorage`, `sessionStorage`, and `IndexedDB` are namespaced by the proxied site's origin, and workers share their page's IndexedDB namespace. Cookies persist across reloads and respect domain, path, secure, httpOnly, and expiry.
- **HTML and CSS:** resources load through the transport as blobs, and a `MutationObserver` handles nodes added later. The page stays hidden until its stylesheets apply, to avoid a flash of unstyled content.
- **Links:** `href`s become `javascript:void(0)`, with the real target kept in `data-swf-href`. A missed click, middle-click, or "open in new tab" can't reach the real origin.
- **Shadow DOM:** links and resources inside shadow trees are handled, including `mode: "closed"` ones such as Reddit's `shreddit-*` components.
- **Detection resistance:** swfree's internals are hidden from `toString` and enumeration, so anti-proxy checks see less.

## Service worker emulation (experimental)

By default, `navigator.serviceWorker.register()` resolves to an inert stub. That's enough for most sites, but it breaks those that require a working service worker, such as offline-first PWAs and some auth flows.

For those, turn on emulation:

```js
const frame = createFrame(target, { transport, emulateServiceWorker: true });
```

In the demo, add `?swemu=1` to the URL.

The site's service worker script then runs in a real `Worker` with an emulated service worker environment:

- `install`, `activate`, `fetch`, and `message` events
- `caches`, including `ignoreSearch`
- `clients`, with `postMessage` back to the page
- `registration`, `navigationPreload` state, and `skipWaiting`

`GET` and `HEAD` requests made with `fetch()` or `XMLHttpRequest` go to the worker's `fetch` handlers first. If none calls `respondWith`, the request falls through to the transport.

This is not a spec-complete service worker, and it may be unstable:

- Responses are buffered, not streamed, so media served by the worker can't seek.
- Top-level navigation doesn't fire a `fetch` event.
- `importScripts` is inlined only for static string literals. Dynamic calls are best-effort, using synchronous XHR.
- `caches` live in memory and are lost when the worker ends.
- Large `install` precaches are slow over the tunnel.

## Known limitations

**Sites**

- Many dynamic, login-heavy, or framework-heavy sites break.
- Sites with anti-bot checks (Reddit, Stack Overflow, …) may return 403 or 406 because of your transport's exit IP. That's IP reputation, not swfree.

**Web platform**

- **ES modules:** circular and self-imports fail, because blob URLs can't express them without a service worker. The rest of the page still loads.
- **WebSockets:** these need a transport that implements `connect()`. Epoxy does; the demo's `/__fetch` fallback doesn't.
- **Workers:** initial script loads are synchronous and limited, and nested workers are incomplete.
- **EventSource:** best-effort and non-streaming.
- **CSS `url()`:** always rewritten to absolute, but not always loaded as a blob.

## Development

`npm run build` uses esbuild to bundle everything into a single `dist/swfree.js`, with the in-frame runtime embedded as a string.

```
src/
  index.js         entry point and exports
  frame.js         parent-side frame API and transport bridge
  runtime.js       in-frame runtime (bundled and injected)
  transports.js    fetchTransport(), resolveTransport()
  client/          shims, bridge, net, dom, worker, nativehide
  rewrite/         js (acorn), html, css
```

### Demo server

`server.mjs` serves the example page and `dist/`, plus two proxy endpoints:

| Endpoint | Purpose |
| --- | --- |
| `/wisp/` | [Wisp](https://www.npmjs.com/package/@mercuryworkshop/wisp-js) server used by rtls |
| `POST /__fetch?url=…` | Server-side fetch, used only if rtls can't start. Status and headers are returned in `x-swf-*` headers |

The example page (`example/index.html`) loads rtls from jsDelivr. Its status chip shows which transport is live: `rtls` or `relay`.

The [hosted demo](https://swfree.zaka13.com/) is best-effort and may be slow or go down. Please don't abuse it.

## License

MIT
