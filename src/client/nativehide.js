export function installNativeHide(core) {
  const win = core.realWindow;
  const faked = new WeakMap();
  const HIDDEN = new Set(["__$swf", "$sf", "__swf", "__swfBoot", "__swfRuntimeSrc", "swfree"]);

  function isWinLike(o) {
    const sf = core.sf;
    return o === win || o === win.globalThis || (sf && (o === sf.window || o === sf.top || o === sf.parent));
  }

  function label(fn, name) {
    const n = name != null ? name : ((fn && fn.name) || "");
    try { faked.set(fn, n); } catch {}
    try { if (n && fn.name !== n) win.Object.defineProperty(fn, "name", { value: n, configurable: true }); } catch {}
    return fn;
  }

  const realToString = win.Function.prototype.toString;
  const patchedToString = function toString() {
    if (faked.has(this)) {
      const n = faked.get(this);
      return "function " + n + "() { [native code] }";
    }
    return realToString.call(this);
  };
  label(patchedToString, "toString");
  try {
    win.Function.prototype.toString = patchedToString;
  } catch {}

  const realGOPN = win.Object.getOwnPropertyNames;
  try {
    win.Object.getOwnPropertyNames = label(function getOwnPropertyNames(o) {
      const names = realGOPN(o);
      if (isWinLike(o) || o === core.sf) return names.filter((n) => !HIDDEN.has(n));
      return names;
    }, "getOwnPropertyNames");
  } catch {}

  const realKeys = win.Object.keys;
  try {
    win.Object.keys = label(function keys(o) {
      const k = realKeys(o);
      if (isWinLike(o)) return k.filter((n) => !HIDDEN.has(n));
      return k;
    }, "keys");
  } catch {}

  const realOwnKeys = win.Reflect && win.Reflect.ownKeys;
  const realGOPD = win.Object.getOwnPropertyDescriptor;
  if (realOwnKeys) {
    try {
      win.Reflect.ownKeys = label(function ownKeys(o) {
        const k = realOwnKeys(o);
        if (isWinLike(o)) {
          return k.filter((n) => {
            if (!(typeof n === "string" && HIDDEN.has(n))) return true;
            try { const d = realGOPD(o, n); return Boolean(d && !d.configurable); } catch { return false; }
          });
        }
        return k;
      }, "ownKeys");
    } catch {}
  }

  const realGOPDs = win.Object.getOwnPropertyDescriptors;
  try {
    const descSnap = new win.WeakMap();
    const snapProtos = [
      win.HTMLAnchorElement, win.HTMLAreaElement, win.HTMLScriptElement, win.HTMLLinkElement,
      win.HTMLImageElement, win.HTMLFormElement, win.HTMLIFrameElement, win.HTMLElement,
      win.MessageEvent, win.Location, win.Navigator, win.Document, win.HTMLDocument,
      win.Element, win.Node, win.EventTarget,
    ];
    for (const c of snapProtos) {
      const proto = c && c.prototype;
      if (!proto) continue;
      const m = new win.Map();
      for (const k of realGOPN(proto)) { try { const d = realGOPD(proto, k); if (d) m.set(k, d); } catch {} }
      descSnap.set(proto, m);
    }
    const cloneDesc = (d) => (d.get || d.set)
      ? { get: d.get, set: d.set, enumerable: d.enumerable, configurable: d.configurable }
      : { value: d.value, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable };
    win.Object.getOwnPropertyDescriptor = label(function getOwnPropertyDescriptor(o, p) {
      const m = descSnap.get(o);
      if (m) { const key = typeof p === "symbol" ? p : String(p); if (m.has(key)) return cloneDesc(m.get(key)); }
      return realGOPD(o, p);
    }, "getOwnPropertyDescriptor");
    if (realGOPDs) {
      win.Object.getOwnPropertyDescriptors = label(function getOwnPropertyDescriptors(o) {
        const base = realGOPDs(o);
        const m = descSnap.get(o);
        if (m) for (const k of m.keys()) { try { base[k] = cloneDesc(m.get(k)); } catch {} }
        return base;
      }, "getOwnPropertyDescriptors");
    }
  } catch {}

  const lenSnap = new win.WeakMap();
  const lenByKey = new win.Map();
  const snapLen = (obj) => {
    if (!obj) return;
    const m = new win.Map();
    try { for (const k of realGOPN(obj)) { try { const d = realGOPD(obj, k); if (!d) continue;
      const rec = (kk, fn) => { if (typeof fn === "function") { m.set(kk, fn.length); if (!lenByKey.has(kk)) lenByKey.set(kk, fn.length); } };
      rec("v:" + k, d.value); rec("g:" + k, d.get); rec("s:" + k, d.set);
    } catch {} } } catch {}
    lenSnap.set(obj, m);
  };
  try {
    const lenCtors = [win.EventTarget, win.Node, win.Element, win.Document, win.HTMLDocument, win.HTMLElement, win.HTMLAnchorElement, win.HTMLAreaElement, win.HTMLScriptElement, win.HTMLLinkElement, win.HTMLImageElement, win.HTMLFormElement, win.HTMLIFrameElement, win.MessageEvent, win.XMLHttpRequest, win.WebSocket, win.EventSource, win.Worker, win.SharedWorker, win.Storage, win.Navigator, win.Location, win.History, win.Window, win.URL, win.Request];
    for (const c of lenCtors) if (c && c.prototype) snapLen(c.prototype);
    [win, win.document, win.navigator, win.location, win.history, win.screen].forEach(snapLen);
  } catch {}
  const fixLen = (obj, kk, fn) => {
    try {
      const m = lenSnap.get(obj);
      let L = m && m.has(kk) ? m.get(kk) : (lenByKey.has(kk) ? lenByKey.get(kk) : undefined);
      if (L != null && fn.length !== L) win.Object.defineProperty(fn, "length", { value: L, configurable: true });
    } catch {}
  };

  function hideLeaks(w) {
    const leaks = (fn) => { try { return !/\[native code\]/.test(realToString.call(fn)); } catch { return false; } };
    const scanObj = (obj, skipCtor) => {
      if (!obj) return;
      let names; try { names = realGOPN(obj); } catch { return; }
      for (const k of names) {
        if (skipCtor && k === "constructor") continue;
        let d; try { d = realGOPD(obj, k); } catch { continue; }
        if (!d) continue;
        if (typeof d.value === "function") { if (leaks(d.value)) label(d.value, k); fixLen(obj, "v:" + k, d.value); }
        if (typeof d.get === "function") { if (leaks(d.get)) label(d.get, k); fixLen(obj, "g:" + k, d.get); }
        if (typeof d.set === "function") { if (leaks(d.set)) label(d.set, k); fixLen(obj, "s:" + k, d.set); }
      }
    };
    const ctors = [
      w.HTMLAnchorElement, w.HTMLAreaElement, w.HTMLScriptElement, w.HTMLLinkElement,
      w.HTMLImageElement, w.HTMLFormElement, w.HTMLIFrameElement, w.HTMLElement,
      w.MessageEvent, w.XMLHttpRequest, w.WebSocket, w.EventSource,
      w.Document, w.HTMLDocument, w.Element, w.Node, w.EventTarget, w.Window, w.Navigator, w.Location,
    ];
    for (const c of ctors) {
      if (c && c.prototype) scanObj(c.prototype, true);
      if (typeof c === "function" && leaks(c)) label(c, c.name || "");
    }
    let doc = null, nav = null, loc = null, hist = null, scr = null;
    try { doc = w.document; } catch {}
    try { nav = w.navigator; } catch {}
    try { loc = w.location; } catch {}
    try { hist = w.history; } catch {}
    try { scr = w.screen; } catch {}
    for (const o of [w, doc, nav, loc, hist, scr]) scanObj(o, false);
  }

  const structSnap = new win.WeakMap();
  const snapStruct = (obj) => {
    if (!obj) return;
    const m = new win.Map();
    let p = obj;
    try {
      while (p) {
        for (const k of realGOPN(p)) { if (!m.has(k)) { try { m.set(k, { proto: p === obj ? null : p, desc: realGOPD(p, k) }); } catch {} } }
        p = win.Object.getPrototypeOf(p);
      }
    } catch {}
    structSnap.set(obj, m);
  };
  try { [win, win.document, win.navigator, win.location, win.history, win.screen].forEach(snapStruct); } catch {}

  function normalizeStructure() {
    const insts = [win.document, win.navigator, win.location, win.history, win.screen, win];
    for (const obj of insts) {
      if (!obj) continue;
      const nat = structSnap.get(obj);
      if (!nat) continue;
      let ownNow; try { ownNow = realGOPN(obj); } catch { continue; }
      const ETproto = win.EventTarget && win.EventTarget.prototype;
      for (const k of ownNow) {
        if (k === "constructor") continue;
        const info = nat.get(k);
        let cur; try { cur = realGOPD(obj, k); } catch { continue; }
        if (!cur) continue;
        if (info && info.proto && info.proto === ETproto) continue;
        if (info && info.proto) {
          const nd = info.desc || {};
          const moved = (cur.get || cur.set)
            ? { get: cur.get, set: cur.set, enumerable: !!nd.enumerable, configurable: true }
            : { value: cur.value, writable: nd.writable !== false, enumerable: !!nd.enumerable, configurable: true };
          try { win.Object.defineProperty(info.proto, k, moved); } catch { continue; }
          try { if (cur.configurable) delete obj[k]; } catch {}
        } else if (info && info.proto === null && info.desc) {
          if (cur.enumerable !== info.desc.enumerable || cur.configurable !== info.desc.configurable) {
            const fixed = {};
            if (cur.get || cur.set) { fixed.get = cur.get; fixed.set = cur.set; } else { fixed.value = cur.value; fixed.writable = cur.writable; }
            fixed.enumerable = info.desc.enumerable; fixed.configurable = info.desc.configurable;
            try { win.Object.defineProperty(obj, k, fixed); } catch {}
          }
        }
      }
    }
  }

  function patchRealm(w) {
    try { if (!w || w === win || w.__swfNH) return; } catch { return; }
    try {
      const wRTS = w.Function.prototype.toString;
      const t = function toString() {
        if (faked.has(this)) return "function " + faked.get(this) + "() { [native code] }";
        return wRTS.call(this);
      };
      faked.set(t, "toString");
      w.Function.prototype.toString = t;
    } catch {}
    const isWL = (o) => { try { return o === w || o === w.globalThis || o === core.sf || isWinLike(o); } catch { return false; } };
    try {
      const g = w.Object.getOwnPropertyNames;
      w.Object.getOwnPropertyNames = label(function getOwnPropertyNames(o) { const n = g(o); return isWL(o) ? n.filter((x) => !HIDDEN.has(x)) : n; }, "getOwnPropertyNames");
    } catch {}
    try {
      const k = w.Object.keys;
      w.Object.keys = label(function keys(o) { const r = k(o); return isWL(o) ? r.filter((x) => !HIDDEN.has(x)) : r; }, "keys");
    } catch {}
    try {
      const rok = w.Reflect && w.Reflect.ownKeys, wgopd = w.Object.getOwnPropertyDescriptor;
      if (rok) w.Reflect.ownKeys = label(function ownKeys(o) { const r = rok(o); return isWL(o) ? r.filter((x) => { if (!(typeof x === "string" && HIDDEN.has(x))) return true; try { const d = wgopd(o, x); return Boolean(d && !d.configurable); } catch { return false; } }) : r; }, "ownKeys");
    } catch {}
    try { hideLeaks(w); } catch {}
    try { w.Object.defineProperty(w, "__swfNH", { value: true, enumerable: false, configurable: true }); } catch {}
  }

  return { label, hideLeaks, patchRealm, normalizeStructure, hide: (name) => HIDDEN.add(name), isHidden: (name) => HIDDEN.has(name) };
}
