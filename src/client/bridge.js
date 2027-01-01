export function makeBridge(win, port, secret) {
  const prefix = Math.random().toString(36).slice(2, 8) + "_";
  let seq = 1;
  const pending = new Map();
  const wsConns = new Map();
  const streamGc = typeof win.FinalizationRegistry === "function"
    ? new win.FinalizationRegistry((cancelFn) => { try { cancelFn(); } catch {} })
    : null;

  function makeAbortError(signal) {
    if (signal && signal.reason !== undefined) return signal.reason;
    try { return new win.DOMException("The operation was aborted.", "AbortError"); }
    catch { const e = new Error("The operation was aborted."); e.name = "AbortError"; return e; }
  }

  win.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.__swf !== secret) return;
    if (d.kind === "response") {
      const p = pending.get(d.id);
      if (p) { pending.delete(d.id); p.cleanup(); p.resolve(d); }
    } else if (d.kind === "error") {
      const p = pending.get(d.id);
      if (p) { pending.delete(d.id); p.cleanup(); p.reject(new Error(d.message || "swfree transport error")); }
    } else if (d.kind === "ws-event") {
      const c = wsConns.get(d.id);
      if (d.event === "close") wsConns.delete(d.id);
      if (c) c(d);
    }
  });

  function post(msg, transfer) {
    port.postMessage(Object.assign({ __swf: secret }, msg), "*", transfer || []);
  }

  return {
    request(url, { method = "GET", headers = [], body = null, signal } = {}) {
      if (signal && signal.aborted) return Promise.reject(makeAbortError(signal));
      const id = prefix + seq++;
      return new Promise((resolve, reject) => {
        let onAbort = null;
        const cleanup = () => {
          if (signal && onAbort) {
            try { signal.removeEventListener("abort", onAbort); } catch {}
            onAbort = null;
          }
        };
        if (signal) {
          onAbort = () => {
            if (!pending.has(id)) return;
            pending.delete(id);
            cleanup();
            post({ kind: "abort", id });
            reject(makeAbortError(signal));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        }
        pending.set(id, { resolve, reject, cleanup });
        const transfer = body instanceof ArrayBuffer ? [body] : [];
        post({ kind: "request", id, url, method, headers, body }, transfer);
      });
    },
    requestStream(url, { method = "GET", headers = [], body = null, signal } = {}) {
      if (signal && signal.aborted) return Promise.reject(makeAbortError(signal));
      const id = prefix + seq++;
      const upper = String(method || "GET").toUpperCase();
      const mc = new win.MessageChannel();
      const p1 = mc.port1;
      return new Promise((resolve, reject) => {
        let headReceived = false;
        let ctrlRef = null;
        let closed = false;
        let onAbort = null;
        let gcToken = null;
        const getCtrl = () => (ctrlRef ? (typeof ctrlRef.deref === "function" ? ctrlRef.deref() : ctrlRef) : null);

        const closePort = () => {
          if (closed) return;
          closed = true;
          if (gcToken && streamGc) { try { streamGc.unregister(gcToken); } catch {} gcToken = null; }
          if (signal && onAbort) { try { signal.removeEventListener("abort", onAbort); } catch {} onAbort = null; }
          try { p1.onmessage = null; p1.close(); } catch {}
        };
        const cancelStream = () => {
          if (closed) return;
          try { p1.postMessage({ kind: "abort" }); } catch {}
          closePort();
        };

        if (signal) {
          onAbort = () => {
            const err = makeAbortError(signal);
            if (!headReceived) { cancelStream(); reject(err); }
            else { const c = getCtrl(); if (c) try { c.error(err); } catch {} cancelStream(); }
          };
          signal.addEventListener("abort", onAbort, { once: true });
        }

        p1.onmessage = (ev) => {
          const m = ev.data;
          if (!m || closed) return;
          if (m.kind === "head") {
            headReceived = true;
            const noBody = m.empty || upper === "HEAD" || m.status === 101 || m.status === 204 || m.status === 205 || m.status === 304;
            const stream = noBody ? null : new win.ReadableStream({
              start(c) { ctrlRef = typeof win.WeakRef === "function" ? new win.WeakRef(c) : c; },
              pull() { if (!closed) try { p1.postMessage({ kind: "pull", n: 3 }); } catch {} },
              cancel() { cancelStream(); },
            });
            if (noBody) cancelStream();
            else if (stream && streamGc) { gcToken = {}; streamGc.register(stream, cancelStream, gcToken); }
            resolve({ status: m.status, statusText: m.statusText, headers: m.headers, stream, cancel: cancelStream });
          } else if (m.kind === "chunk") {
            const c = getCtrl();
            if (c && m.chunk) { try { c.enqueue(new Uint8Array(m.chunk)); } catch {} }
            else if (!c) cancelStream();
          } else if (m.kind === "end") {
            const c = getCtrl();
            if (c) try { c.close(); } catch {}
            closePort();
          } else if (m.kind === "error") {
            const err = new win.TypeError(m.message || "swfree stream error");
            if (!headReceived) { closePort(); reject(err); }
            else { const c = getCtrl(); if (c) try { c.error(err); } catch {} closePort(); }
          }
        };

        const transfer = [mc.port2];
        if (body instanceof ArrayBuffer) transfer.push(body);
        post({ kind: "stream-request", id, url, method, headers, body }, transfer);
      });
    },
    wsOpen(url, protocols, headers, onEvent) {
      if (typeof headers === "function") { onEvent = headers; headers = []; }
      const id = prefix + seq++;
      wsConns.set(id, onEvent);
      post({ kind: "ws-open", id, url, protocols: protocols || [], headers: headers || [] });
      return {
        send: (data) => {
          const isAB = data instanceof ArrayBuffer || Object.prototype.toString.call(data) === "[object ArrayBuffer]";
          const out = isAB ? new Uint8Array(data).slice().buffer : data;
          post({ kind: "ws-send", id, data: out }, isAB ? [out] : []);
        },
        close: (code, reason) => post({ kind: "ws-close", id, code, reason }),
      };
    },
  };
}
