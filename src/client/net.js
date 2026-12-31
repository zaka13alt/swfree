const DROP_RESPONSE_HEADERS = new Set([
  "content-encoding", "transfer-encoding", "connection",
  "content-security-policy", "content-security-policy-report-only",
  "x-frame-options", "cross-origin-opener-policy", "cross-origin-embedder-policy",
  "cross-origin-resource-policy", "permissions-policy", "strict-transport-security",
  "set-cookie", "set-cookie2",
]);

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

function hasContentEncoding(raw) {
  for (const [k, v] of raw || []) {
    if (String(k).toLowerCase() === "content-encoding" && v && String(v).toLowerCase() !== "identity") return true;
  }
  return false;
}

function cleanResponseHeaders(raw) {
  const dropLen = hasContentEncoding(raw);
  const h = new Headers();
  for (const [k, v] of raw || []) {
    const low = String(k).toLowerCase();
    if (DROP_RESPONSE_HEADERS.has(low)) continue;
    if (dropLen && low === "content-length") continue;
    try { h.append(k, v); } catch {}
  }
  return h;
}

function withContentType(headers, type) {
  if (!type || headers.some(([k]) => String(k).toLowerCase() === "content-type")) return headers;
  return headers.concat([["content-type", type]]);
}

export function makeFetch(core) {
  const win = core.realWindow;
  const RealResponse = win.Response;
  const RealRequest = win.Request;
  const realFetch = core.realFetch || win.fetch.bind(win);

  return async function fetch(input, init) {
    init = init || {};
    const isReq = Boolean(RealRequest && input instanceof RealRequest);
    const signal = init.signal || (isReq && input.signal) || undefined;
    if (signal && signal.aborted) {
      if (signal.reason !== undefined) throw signal.reason;
      throw new win.DOMException("The operation was aborted.", "AbortError");
    }
    const rawUrl = typeof input === "string" ? input : isReq ? input.url : (input && input.url) || String(input);
    if (/^(blob:|data:)/i.test(rawUrl)) return realFetch(input, init);
    const url = core.resolve(rawUrl);
    if (/^(blob:|data:)/i.test(url)) return realFetch(url, init);
    if (!/^https?:/i.test(url)) throw new win.TypeError("Failed to fetch");

    const method = String(init.method || (isReq && input.method) || "GET").toUpperCase();
    let headers = core.headerList(init.headers !== undefined ? init.headers : (isReq ? input.headers : undefined));
    let body = null;
    if (init.body != null) {
      const encoded = await core.encodeBody(init.body);
      body = encoded.buffer;
      headers = withContentType(headers, encoded.type);
    } else if (isReq && method !== "GET" && method !== "HEAD" && input.body != null && !input.bodyUsed) {
      body = await input.clone().arrayBuffer();
    }

    const redirect = init.redirect || (isReq && input.redirect) || "follow";
    const referrerPolicy = init.referrerPolicy || (isReq && input.referrerPolicy) || "";
    const mode = init.mode || (isReq && input.mode) || "cors";

    let res = null;
    if (core.swemu && core.swemu.active) {
      try { res = await core.swemu.handleFetch(url, { method }); } catch { res = null; }
    }
    if (!res) {
      const useStream = typeof core.bridge.requestStream === "function" && typeof win.ReadableStream === "function";
      res = useStream
        ? await core.bridge.requestStream(url, { method, headers, body, dest: "fetch", redirect, referrerPolicy, mode, signal })
        : await core.bridge.request(url, { method, headers, body, dest: "fetch", redirect, referrerPolicy, mode, signal });
    }
    const finalUrl = res.url || url;
    let respBody = res.body;
    if (NULL_BODY_STATUS.has(res.status)) {
      if (respBody && typeof respBody.cancel === "function") try { respBody.cancel().catch(() => {}); } catch {}
      respBody = null;
    }
    const safeStatus = (res.status >= 200 && res.status <= 599) ? res.status : 200;
    const resp = new RealResponse(respBody, {
      status: safeStatus,
      statusText: res.statusText,
      headers: cleanResponseHeaders(res.headers),
    });
    if (safeStatus !== res.status) { try { Object.defineProperty(resp, "status", { value: res.status }); } catch {} }
    try { Object.defineProperty(resp, "url", { value: finalUrl }); } catch {}
    try { Object.defineProperty(resp, "redirected", { value: Boolean(res.redirected) }); } catch {}
    return resp;
  };
}

function bindOnHandlers(target, types) {
  for (const type of types) {
    target.addEventListener(type, (e) => {
      const h = target["on" + type];
      if (typeof h === "function") h.call(target, e);
    });
  }
}

export function makeXHR(core) {
  const Base = core.realWindow.EventTarget;
  const UNSENT = 0, OPENED = 1, HEADERS_RECEIVED = 2, LOADING = 3, DONE = 4;

  class XMLHttpRequest extends Base {
    static UNSENT = UNSENT;
    static OPENED = OPENED;
    static HEADERS_RECEIVED = HEADERS_RECEIVED;
    static LOADING = LOADING;
    static DONE = DONE;
    constructor() {
      super();
      this.readyState = UNSENT;
      this.status = 0;
      this.statusText = "";
      this.response = "";
      this.responseText = "";
      this.responseType = "";
      this.responseURL = "";
      this.timeout = 0;
      this.withCredentials = false;
      this._method = "GET";
      this._url = "";
      this._headers = [];
      this._respHeaders = [];
      this.onreadystatechange = null;
      this.onload = null;
      this.onerror = null;
      this.onabort = null;
      this.onloadend = null;
      bindOnHandlers(this, ["readystatechange", "load", "error", "abort", "loadend"]);
    }
    _emit(type) {
      this.dispatchEvent(new core.realWindow.Event(type));
    }
    _set(state) { this.readyState = state; this._emit("readystatechange"); }
    open(method, url) {
      if (this._ac) { try { this._ac.abort(); } catch {} this._ac = null; }
      this._aborted = false;
      this._method = String(method || "GET").toUpperCase();
      this._url = core.resolve(String(url));
      this._headers = [];
      this._respHeaders = [];
      this.status = 0;
      this.statusText = "";
      this.response = "";
      this.responseText = "";
      this.responseURL = "";
      this._set(OPENED);
    }
    setRequestHeader(k, v) { this._headers.push([String(k), String(v)]); }
    getAllResponseHeaders() { return this._respHeaders.map(([k, v]) => k + ": " + v).join("\r\n") + "\r\n"; }
    getResponseHeader(name) { const n = String(name).toLowerCase(); const f = this._respHeaders.find(([k]) => k.toLowerCase() === n); return f ? f[1] : null; }
    abort() {
      if (this._ac) { try { this._ac.abort(); } catch {} this._ac = null; }
      this._aborted = true;
    }
    async send(body) {
      this._aborted = false;
      this._ac = typeof core.realWindow.AbortController === "function" ? new core.realWindow.AbortController() : null;
      try {
        let buf = null;
        let sendHeaders = this._headers.slice();
        if (body != null) {
          const encoded = await core.encodeBody(body);
          if (this._aborted) { this._emit("abort"); this._emit("loadend"); return; }
          buf = encoded.buffer;
          sendHeaders = withContentType(sendHeaders, encoded.type);
        }
        let res = null;
        if (core.swemu && core.swemu.active) {
          try { res = await core.swemu.handleFetch(this._url, { method: this._method }); } catch { res = null; }
        }
        if (!res) res = await core.bridge.request(this._url, { method: this._method, headers: sendHeaders, body: buf, dest: "fetch", signal: this._ac ? this._ac.signal : undefined });
        if (this._aborted) return;
        this.status = res.status;
        this.statusText = res.statusText;
        this.responseURL = res.url || this._url;
        const dropLen = hasContentEncoding(res.headers);
        this._respHeaders = (res.headers || []).filter(([k]) => {
          const low = String(k).toLowerCase();
          return !DROP_RESPONSE_HEADERS.has(low) && !(dropLen && low === "content-length");
        });
        this._set(HEADERS_RECEIVED);
        this._set(LOADING);
        const bytes = new Uint8Array(res.body || new ArrayBuffer(0));
        if (this.responseType === "arraybuffer") this.response = bytes.buffer;
        else if (this.responseType === "blob") this.response = new core.realWindow.Blob([bytes]);
        else if (this.responseType === "json") { const t = new TextDecoder().decode(bytes); try { this.response = JSON.parse(t); } catch { this.response = null; } }
        else { const t = new TextDecoder().decode(bytes); this.responseText = t; this.response = t; }
        this._set(DONE);
        this._emit("load");
        this._emit("loadend");
      } catch (err) {
        if (this._aborted) { this._emit("abort"); this._emit("loadend"); return; }
        this.status = 0;
        this._set(DONE);
        this._emit("error");
        this._emit("loadend");
      } finally {
        this._ac = null;
      }
    }
  }
  Object.assign(XMLHttpRequest.prototype, { UNSENT, OPENED, HEADERS_RECEIVED, LOADING, DONE });
  return XMLHttpRequest;
}

export function makeWebSocket(core) {
  const Base = core.realWindow.EventTarget;
  const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
  class WebSocket extends Base {
    static CONNECTING = CONNECTING;
    static OPEN = OPEN;
    static CLOSING = CLOSING;
    static CLOSED = CLOSED;
    constructor(url, protocols) {
      super();
      this.url = core.resolve(String(url), true);
      this.readyState = CONNECTING;
      this.bufferedAmount = 0;
      this.protocol = "";
      this.extensions = "";
      this.binaryType = "blob";
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      bindOnHandlers(this, ["open", "message", "close", "error"]);
      const wsHeaders = core.wsHeadersFor ? core.wsHeadersFor(this.url) : [];
      this._conn = core.bridge.wsOpen(this.url, protocols ? [].concat(protocols) : [], wsHeaders, (ev) => this._on(ev));
    }
    _fire(type, props) {
      const win = core.realWindow;
      let e;
      if (type === "message" && typeof win.MessageEvent === "function") {
        let origin = "";
        try { origin = new URL(this.url).origin; } catch {}
        e = new win.MessageEvent("message", { data: props && props.data, origin });
      } else if (type === "close" && typeof win.CloseEvent === "function") {
        e = new win.CloseEvent("close", { code: (props && props.code) || 1000, reason: (props && props.reason) || "", wasClean: Boolean(props && props.wasClean) });
      } else {
        e = new win.Event(type);
        if (props) Object.assign(e, props);
      }
      this.dispatchEvent(e);
    }
    _on(ev) {
      if (ev.event === "open") { this.readyState = OPEN; this.protocol = ev.protocol || ""; this.extensions = ev.extensions || ""; this._fire("open"); }
      else if (ev.event === "message") {
        let data = ev.data;
        if (data instanceof ArrayBuffer && this.binaryType === "blob") data = new core.realWindow.Blob([data]);
        this._fire("message", { data });
      }
      else if (ev.event === "close") {
        if (this.readyState === CLOSED) return;
        this.readyState = CLOSED;
        const code = typeof ev.code === "number" ? ev.code : 1006;
        this._fire("close", { code, reason: ev.reason || "", wasClean: code === 1000 });
      }
      else if (ev.event === "error") { this._fire("error"); }
    }
    send(data) {
      const isAB = data instanceof ArrayBuffer || Object.prototype.toString.call(data) === "[object ArrayBuffer]";
      if (typeof data === "string" || isAB) this._conn.send(data);
      else if (ArrayBuffer.isView(data)) this._conn.send(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      else if (data instanceof core.realWindow.Blob || Object.prototype.toString.call(data) === "[object Blob]") data.arrayBuffer().then((buf) => this._conn.send(buf));
      else this._conn.send(String(data));
    }
    close(code, reason) {
      if (this.readyState >= CLOSING) return;
      this.readyState = CLOSING;
      this._conn.close(code, reason);
    }
  }
  Object.assign(WebSocket.prototype, { CONNECTING, OPEN, CLOSING, CLOSED });
  return WebSocket;
}

export function makeEventSource(core) {
  const Base = core.realWindow.EventTarget;
  return class EventSource extends Base {
    constructor(url) {
      super();
      this.url = core.resolve(String(url));
      this.readyState = 0;
      this.onopen = this.onmessage = this.onerror = null;
      bindOnHandlers(this, ["open", "message", "error"]);
      this._start();
    }
    async _start() {
      try {
        const res = await core.bridge.request(this.url, { method: "GET", headers: [["accept", "text/event-stream"]] });
        this.readyState = 1;
        const text = new TextDecoder().decode(new Uint8Array(res.body || new ArrayBuffer(0)));
        this.dispatchEvent(new core.realWindow.Event("open"));
        for (const block of text.split(/\n\n/)) {
          const line = block.split(/\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          if (!line) continue;
          const e = new core.realWindow.MessageEvent("message", { data: line });
          this.dispatchEvent(e);
        }
      } catch {
        this.dispatchEvent(new core.realWindow.Event("error"));
      }
    }
    close() { this.readyState = 2; }
  };
}

export function makeRequest(core) {
  const Real = core.realWindow.Request;
  if (!Real) return null;
  return class Request extends Real {
    constructor(input, init) {
      if (input instanceof Real) { super(input, init); return; }
      const ref = input && typeof input === "object" && "url" in input ? String(input.url) : String(input);
      super(/^(blob:|data:)/i.test(ref) ? ref : core.resolve(ref), init);
    }
  };
}
