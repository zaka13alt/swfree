import { isProxyTransport } from "./transports.js";

export function normalizeHeaders(raw) {
  const out = [];
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const k = String(pair[0]);
      const v = pair[1];
      if (Array.isArray(v)) { for (const item of v) out.push([k, String(item)]); }
      else if (v !== undefined && v !== null) out.push([k, String(v)]);
    }
    return out;
  }
  if (typeof raw.forEach === "function") {
    raw.forEach((v, k) => out.push([String(k), String(v)]));
    return out;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) { for (const item of v) out.push([String(k), String(item)]); }
      else if (v !== undefined && v !== null) out.push([String(k), String(v)]);
    }
  }
  return out;
}

const MAX_PER_ORIGIN = 6;
const originQueues = new Map();

function requestPriority(headers) {
  for (const [k, v] of headers || []) {
    if (String(k).toLowerCase() === "sec-fetch-dest") {
      const d = String(v).toLowerCase();
      if (d === "document") return 0;
      if (d === "style" || d === "script" || d === "worker" || d === "sharedworker") return 1;
      if (d === "empty") return 2;
      if (d === "image" || d === "video" || d === "audio") return 3;
      if (d === "font") return 4;
      return 2;
    }
  }
  return 2;
}

function withOriginSlot(origin, priority, signal, fn) {
  let q = originQueues.get(origin);
  if (!q) { q = { active: 0, wait: [] }; originQueues.set(origin, q); }
  const run = async () => {
    try { return await fn(); }
    finally {
      q.active--;
      while (q.wait.length && q.active < MAX_PER_ORIGIN) {
        const next = q.wait.shift();
        if (next.done) continue;
        next.done = true;
        if (next.cleanup) next.cleanup();
        q.active++;
        next.start();
      }
      if (q.active === 0 && q.wait.length === 0) originQueues.delete(origin);
    }
  };
  if (q.active < MAX_PER_ORIGIN) {
    q.active++;
    return run();
  }
  if (signal && signal.aborted) {
    return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const entry = {
      priority,
      done: false,
      cleanup: null,
      start() { run().then(resolve, reject); },
    };
    if (signal) {
      const onAbort = () => {
        if (entry.done) return;
        entry.done = true;
        const idx = q.wait.indexOf(entry);
        if (idx >= 0) q.wait.splice(idx, 1);
        if (q.active === 0 && q.wait.length === 0) originQueues.delete(origin);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      entry.cleanup = () => { try { signal.removeEventListener("abort", onAbort); } catch {} };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    let pos = q.wait.length;
    while (pos > 0 && q.wait[pos - 1].priority > priority) pos--;
    q.wait.splice(pos, 0, entry);
  });
}

function abortableSleep(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(t); reject(new DOMException("The operation was aborted.", "AbortError")); };
    const t = setTimeout(() => {
      if (signal) { try { signal.removeEventListener("abort", onAbort); } catch {} }
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => { try { signal.removeEventListener("abort", onAbort); } catch {} resolve(v); },
      (e) => { try { signal.removeEventListener("abort", onAbort); } catch {} reject(e); }
    );
  });
}

async function rawTransportCall(transport, { url, method = "GET", headers = [], body = null, signal } = {}, readBody = false) {
  if (!isProxyTransport(transport)) throw new Error("swfree: invalid transport");
  if (!transport.ready && typeof transport.init === "function") await transport.init();
  const upper = String(method || "GET").toUpperCase();
  let sendBody = (upper === "GET" || upper === "HEAD") ? null : body;
  if (sendBody instanceof ArrayBuffer) sendBody = new Uint8Array(sendBody);
  else if (typeof sendBody === "string") sendBody = new TextEncoder().encode(sendBody);
  let reqHeaders = headers;
  if (sendBody != null && !headers.some(([k]) => String(k).toLowerCase() === "content-length")) {
    reqHeaders = headers.concat([["content-length", String(sendBody.byteLength || 0)]]);
  }
  const wantsHeaderObj = Boolean(transport && transport.client && typeof transport.client.fetch === "function");
  let wireHeaders = reqHeaders;
  if (wantsHeaderObj) {
    const obj = {};
    const seen = Object.create(null);
    for (const [k, v] of reqHeaders) {
      const key = String(k);
      const val = String(v);
      const low = key.toLowerCase();
      const prevKey = seen[low];
      if (prevKey !== undefined) obj[prevKey] += (low === "cookie" ? "; " : ", ") + val;
      else { seen[low] = key; obj[key] = val; }
    }
    wireHeaders = obj;
  }
  const remote = new URL(url);
  if (remote.protocol !== "http:" && remote.protocol !== "https:") {
    return { status: 0, statusText: "", headers: [], body: new ArrayBuffer(0), url: String(url), redirected: false };
  }
  const isIdempotent = upper === "GET" || upper === "HEAD";
  const exec = async () => {
    let res;
    let buf;
    for (let attempt = 0; ; attempt++) {
      if (signal && signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      try {
        res = await raceAbort(transport.request(remote, upper, sendBody, wireHeaders, signal), signal);
        if (readBody) buf = await bodyToArrayBuffer(res.body, signal);
        break;
      } catch (err) {
        if (signal && signal.aborted) throw err;
        const msg = String((err && err.message) || err);
        const isConnectEof = /Error\(Connect,|tls handshake eof|GoAway\([^)]*NO_ERROR/i.test(msg);
        const isReset = isIdempotent && /UnexpectedEof|IncompleteMessage|SendRequest|connection reset|broken pipe|GoAway|Http2|rtls stream|stream failed|stream closed|stream reset|timed out/i.test(msg);
        if (attempt < 3 && (isConnectEof || isReset)) {
          await abortableSleep(150 * (attempt + 1) + Math.floor(Math.random() * 80), signal);
          continue;
        }
        throw err;
      }
    }
    const normHeaders = normalizeHeaders(res.rawHeaders && res.rawHeaders.length ? res.rawHeaders : res.headers);
    const bodyLen = readBody ? (buf ? buf.byteLength : 0) : (res.body && (res.body.byteLength || res.body.length) || 0);
    const status = (res.status === 0 && bodyLen > 0) ? 200 : res.status;
    return { status, statusText: res.statusText || "", headers: normHeaders, body: readBody ? buf : res.body };
  };
  return readBody ? withOriginSlot(remote.origin, requestPriority(reqHeaders), signal, exec) : exec();
}

export async function transportRequest(transport, opts = {}) {
  return rawTransportCall(transport, opts, true);
}

export async function transportRequestStream(transport, opts = {}) {
  return rawTransportCall(transport, opts, false);
}

export function toOwnedBuffer(val) {
  if (val == null) return new ArrayBuffer(0);
  if (val instanceof ArrayBuffer) return val;
  if (ArrayBuffer.isView(val)) {
    const copy = new Uint8Array(val.byteLength);
    copy.set(new Uint8Array(val.buffer, val.byteOffset, val.byteLength));
    return copy.buffer;
  }
  if (typeof val === "string") return new TextEncoder().encode(val).buffer;
  return new ArrayBuffer(0);
}

export async function bodyToArrayBuffer(body, signal) {
  if (body == null) return new ArrayBuffer(0);
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  if (typeof body === "string") return new TextEncoder().encode(body).buffer;
  if (typeof Blob !== "undefined" && body instanceof Blob) return await body.arrayBuffer();
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    let onAbort = null;
    if (signal) {
      if (signal.aborted) {
        try { reader.cancel().catch(() => {}); } catch {}
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      onAbort = () => { try { reader.cancel().catch(() => {}); } catch {} };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const chunks = [];
    let len = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (signal && signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
        if (done) break;
        chunks.push(value);
        len += value.length;
      }
    } finally {
      if (signal && onAbort) { try { signal.removeEventListener("abort", onAbort); } catch {} }
    }
    const out = new Uint8Array(len);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out.buffer;
  }
  return new ArrayBuffer(0);
}
