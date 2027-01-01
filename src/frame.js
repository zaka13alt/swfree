import { resolveTransport } from "./transports.js";
import { transportRequest, transportRequestStream, bodyToArrayBuffer, toOwnedBuffer } from "./client.js";
import { RUNTIME_SRC } from "./_runtime_src.js";

let SEQ = 0;
let RUNTIME_BLOB_URL = null;
const WRAPPED_RUNTIME = "(function(){\n" + RUNTIME_SRC + "\nif(window.__swfBoot&&typeof swfree!==\"undefined\")swfree.boot();\n})();";

function esc(v) {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function getRuntimeBlobUrl() {
  if (RUNTIME_BLOB_URL) return RUNTIME_BLOB_URL;
  try {
    if (typeof location !== "undefined" && location.origin && location.origin !== "null") {
      RUNTIME_BLOB_URL = URL.createObjectURL(new Blob([WRAPPED_RUNTIME], { type: "text/javascript" }));
    }
  } catch {}
  return RUNTIME_BLOB_URL;
}

function bootstrapHtml(boot) {
  const rtUrl = getRuntimeBlobUrl();
  if (rtUrl) {
    const b = Object.assign({}, boot, { runtimeUrl: rtUrl });
    return "<!doctype html><html><head><meta charset=utf-8><script>window.__swfBoot=" + esc(b) +
      ";</scr" + "ipt><script src=" + esc(rtUrl) + "></scr" + "ipt></head><body></body></html>";
  }
  return "<!doctype html><html><head><meta charset=utf-8><script>window.__swfBoot=" + esc(boot) +
    ";window.__swfRuntimeSrc=" + esc(WRAPPED_RUNTIME) +
    ";(0,eval)(window.__swfRuntimeSrc);</scr" + "ipt></head><body></body></html>";
}

export class Frame {
  constructor(target, opts = {}) {
    this.transport = resolveTransport(opts.transport);
    this.emulateServiceWorker = !!opts.emulateServiceWorker;
    this.secret = "swf_" + Math.random().toString(36).slice(2) + "_" + ++SEQ;
    this.listeners = Object.create(null);
    this.booted = false;
    this._ws = new Map();
    this._aborts = new Map();
    this._streams = new Map();
    this._navStack = [];
    this._navIdx = -1;
    this._blobUrl = null;

    if (target && target.tagName === "IFRAME") this.iframe = target;
    else {
      this.iframe = document.createElement("iframe");
      this.iframe.style.cssText = "border:0;width:100%;height:100%";
      if (target && target.appendChild) target.appendChild(this.iframe);
    }
    this.iframe.setAttribute("allow", "autoplay; fullscreen; clipboard-read; clipboard-write; microphone; camera");

    this._onMessage = this._onMessage.bind(this);
    window.addEventListener("message", this._onMessage);
  }

  get frame() { return this.iframe; }

  on(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); return this; }
  off(type, cb) { if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter((f) => f !== cb); return this; }
  _emit(type, ...a) { (this.listeners[type] || []).forEach((cb) => { try { cb(...a); } catch {} }); }

  _cmd(cmd, extra) { const w = this.iframe.contentWindow; if (w) w.postMessage(Object.assign({ __swf: this.secret, kind: "cmd", cmd }, extra), "*"); }

  _resetConnections() {
    for (const c of this._ws.values()) try { c.close(1001, ""); } catch {}
    this._ws.clear();
    for (const ac of this._aborts.values()) try { ac.abort(); } catch {}
    this._aborts.clear();
    for (const st of this._streams.values()) try { st.close(); } catch {}
    this._streams.clear();
  }

  _bootUrl(abs, referrer) {
    this._resetConnections();
    const prev = this._blobUrl;
    const next = URL.createObjectURL(new Blob([bootstrapHtml({
      secret: this.secret,
      start: abs,
      referrer: referrer || "",
      isTop: true,
      emulateServiceWorker: this.emulateServiceWorker,
    })], { type: "text/html" }));
    this._blobUrl = next;
    this.booted = true;
    this.iframe.src = next;
    if (prev) setTimeout(() => { try { URL.revokeObjectURL(prev); } catch {} }, 1000);
  }

  go(url) {
    const abs = /^[a-z]+:\/\//i.test(url) ? url : "https://" + url;
    if (this.emulateServiceWorker && this.booted) {
      this._cmd("navigate", { url: abs });
      return this;
    }
    this._navStack.splice(this._navIdx + 1);
    this._navStack.push(abs);
    this._navIdx = this._navStack.length - 1;
    this._bootUrl(abs, "");
    return this;
  }
  back() { this._cmd("back"); return this; }
  forward() { this._cmd("forward"); return this; }
  reload() {
    if (!this.emulateServiceWorker && this._navIdx >= 0 && this._navStack[this._navIdx]) this._bootUrl(this._navStack[this._navIdx], "");
    else this._cmd("reload");
    return this;
  }
  destroy() {
    window.removeEventListener("message", this._onMessage);
    this._resetConnections();
    if (this._blobUrl) { try { URL.revokeObjectURL(this._blobUrl); } catch {} this._blobUrl = null; }
  }

  _onMessage(e) {
    const d = e.data;
    if (!d || d.__swf !== this.secret) return;
    if (d.kind === "request") this._serveRequest(d, e.source);
    else if (d.kind === "stream-request") this._serveStream(d, e.ports && e.ports[0]);
    else if (d.kind === "abort") {
      const ac = this._aborts.get(d.id);
      if (ac) { this._aborts.delete(d.id); try { ac.abort(); } catch {} }
      const st = this._streams.get(d.id);
      if (st) { this._streams.delete(d.id); try { st.close(); } catch {} }
    }
    else if (d.kind === "ws-open") this._serveWs(d, e.source);
    else if (d.kind === "ws-send") { const c = this._ws.get(d.id); if (c) try { c.send(d.data); } catch {} }
    else if (d.kind === "ws-close") { const c = this._ws.get(d.id); if (c) { try { c.close(d.code, d.reason); } catch {} this._ws.delete(d.id); } }
    else if (d.kind === "full-nav" && d.url) {
      if (d.replace && this._navIdx >= 0) this._navStack[this._navIdx] = d.url;
      else {
        this._navStack.splice(this._navIdx + 1);
        this._navStack.push(d.url);
        this._navIdx = this._navStack.length - 1;
      }
      this._bootUrl(d.url, d.referrer || "");
    }
    else if (d.kind === "host-history") {
      const nextIdx = this._navIdx + (d.delta || 0);
      if (nextIdx >= 0 && nextIdx < this._navStack.length) {
        this._navIdx = nextIdx;
        this._bootUrl(this._navStack[nextIdx], "");
      }
    }
    else if (d.kind === "navigated") {
      if (this._navIdx >= 0 && d.url) this._navStack[this._navIdx] = d.url;
      this._emit("navigate", d.url, d.title);
    }
  }

  async _serveRequest(d, source) {
    const ac = new AbortController();
    this._aborts.set(d.id, ac);
    try {
      const res = await transportRequest(this.transport, { url: d.url, method: d.method, headers: d.headers, body: d.body, signal: ac.signal });
      if (ac.signal.aborted || !source) return;
      try { source.postMessage({ __swf: this.secret, kind: "response", id: d.id, status: res.status, statusText: res.statusText, headers: res.headers, body: res.body }, "*", res.body instanceof ArrayBuffer ? [res.body] : []); } catch {}
    } catch (err) {
      if (ac.signal.aborted || !source) return;
      try { source.postMessage({ __swf: this.secret, kind: "error", id: d.id, message: String(err && err.message || err) }, "*"); } catch {}
    } finally {
      this._aborts.delete(d.id);
    }
  }

  async _serveStream(d, port) {
    if (!port) return;
    const ac = new AbortController();
    let reader = null;
    let credits = 0;
    let pumping = false;
    let closed = false;
    let idleTimer = setTimeout(() => { if (credits === 0) cleanup(); }, 90000);

    const touchIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = closed ? null : setTimeout(() => cleanup(), 180000);
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      this._streams.delete(d.id);
      try { ac.abort(); } catch {}
      if (reader) try { reader.cancel().catch(() => {}); } catch {}
      try { port.close(); } catch {}
    };
    this._streams.set(d.id, { close: cleanup });

    const pump = async () => {
      if (pumping || closed || !reader) return;
      pumping = true;
      try {
        while (!closed && credits > 0) {
          const { done, value } = await reader.read();
          if (closed) break;
          if (done) {
            try { port.postMessage({ kind: "end" }); } catch {}
            cleanup();
            return;
          }
          if (value && value.byteLength) {
            credits--;
            const buf = toOwnedBuffer(value);
            port.postMessage({ kind: "chunk", chunk: buf }, [buf]);
          }
        }
      } catch (err) {
        if (!closed) {
          try { port.postMessage({ kind: "error", message: String((err && err.message) || err) }); } catch {}
          cleanup();
        }
      } finally {
        pumping = false;
      }
    };

    port.onmessage = (ev) => {
      const m = ev.data;
      if (!m) return;
      if (m.kind === "pull") { touchIdle(); credits += (m.n || 2); pump(); }
      else if (m.kind === "abort") cleanup();
    };

    try {
      const res = await transportRequestStream(this.transport, {
        url: d.url, method: d.method, headers: d.headers, body: d.body, signal: ac.signal,
      });
      if (closed) return;
      const b = res.body;
      if (b == null) {
        port.postMessage({ kind: "head", status: res.status, statusText: res.statusText, headers: res.headers, empty: true });
        cleanup();
        return;
      }
      if (typeof b.getReader === "function") {
        reader = b.getReader();
        port.postMessage({ kind: "head", status: res.status, statusText: res.statusText, headers: res.headers, empty: false });
        pump();
        return;
      }
      const buf = await bodyToArrayBuffer(b);
      if (closed) return;
      port.postMessage({ kind: "head", status: res.status, statusText: res.statusText, headers: res.headers, empty: false });
      if (buf.byteLength) port.postMessage({ kind: "chunk", chunk: buf }, [buf]);
      port.postMessage({ kind: "end" });
      cleanup();
    } catch (err) {
      if (!closed) {
        try { port.postMessage({ kind: "error", message: String((err && err.message) || err) }); } catch {}
        cleanup();
      }
    }
  }

  _serveWs(d, source) {
    let closed = false;
    const post = (event, extra) => {
      try {
        const msg = Object.assign({ __swf: this.secret, kind: "ws-event", id: d.id, event }, extra);
        let transfer = [];
        if (msg.data != null && typeof msg.data !== "string") {
          msg.data = toOwnedBuffer(msg.data);
          transfer = [msg.data];
        }
        source.postMessage(msg, "*", transfer);
      } catch {}
    };
    const emitClose = (code, reason) => {
      if (closed) return;
      closed = true;
      this._ws.delete(d.id);
      post("close", { code: typeof code === "number" ? code : 1006, reason: reason || "" });
    };
    try {
      let opened = false;
      const hdrObj = {};
      for (const pair of d.headers || []) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const k = String(pair[0]), v = String(pair[1]);
        const lk = k.toLowerCase();
        if (lk === "origin") hdrObj.Origin = v;
        else if (lk === "user-agent") hdrObj["User-Agent"] = v;
        else if (lk === "cookie") hdrObj.Cookie = hdrObj.Cookie ? (hdrObj.Cookie + "; " + v) : v;
        else hdrObj[k] = hdrObj[k] ? (hdrObj[k] + ", " + v) : v;
      }
      const [send, close] = this.transport.connect(
        new URL(d.url), d.protocols || [], hdrObj,
        (protocol, extensions) => { if (!closed) { opened = true; post("open", { protocol, extensions }); } },
        (data) => { if (!closed) post("message", { data }); },
        (code, reason) => emitClose(code, reason),
        (error) => {
          if (closed) return;
          post("error", { error: String((error && error.message) || error || "ws error") });
          if (!opened) setTimeout(() => { if (!closed && !opened) emitClose(1006, ""); }, 50);
        }
      );
      this._ws.set(d.id, { send, close });
    } catch (err) {
      post("error", { error: String((err && err.message) || err) });
      emitClose(1006, "");
    }
  }
}

export function createFrame(target, opts) {
  return new Frame(target, opts);
}
