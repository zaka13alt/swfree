export function installShims(core) {
  const win = core.realWindow;
  const sf = core.sf;

  const lbl = (fn, name) => (core.native && core.native.label ? core.native.label(fn, name) : fn);
  const isHidden = (p) => typeof p === "string" && core.native && core.native.isHidden && core.native.isHidden(p);

  const nativeFns = new WeakSet();
  try {
    for (let o = win; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const k of Reflect.ownKeys(o)) {
        try {
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d && typeof d.value === "function") nativeFns.add(d.value);
        } catch {}
      }
    }
  } catch {}

  const LOCATION_KEYS = ["href", "protocol", "host", "hostname", "port", "pathname", "search", "hash", "origin"];

  function makeLocation() {
    const loc = {};
    const read = () => {
      try { return new URL(core.currentUrl()); } catch { return new URL("about:blank"); }
    };
    for (const k of LOCATION_KEYS) {
      Object.defineProperty(loc, k, {
        enumerable: true,
        get() { return read()[k]; },
        set(v) {
          if (k === "href") return core.navigate(String(v));
          const u = read();
          try { u[k] = v; core.navigate(u.href); } catch {}
        },
      });
    }
    loc.assign = lbl(function assign(u) { return core.navigate(core.resolve(String(u))); }, "assign");
    loc.replace = lbl(function replace(u) { return core.navigate(core.resolve(String(u)), { replace: true }); }, "replace");
    loc.reload = lbl(function reload() { return core.navigate(core.currentUrl(), { replace: true, reload: true }); }, "reload");
    loc.toString = lbl(function toString() { return read().href; }, "toString");
    loc[Symbol.toPrimitive] = () => read().href;
    loc.valueOf = lbl(function valueOf() { return read().href; }, "valueOf");
    try { loc.ancestorOrigins = { length: 0, item: () => null, contains: () => false }; } catch {}
    return loc;
  }

  const location = makeLocation();

  const WIN_TRAPS = {
    location,
    get origin() {
      try {
        const cur = core.currentUrl();
        const o = new URL(cur).origin;
        if (o && o !== "null") return o;
        return new URL(core.baseUrl()).origin;
      } catch { return "null"; }
    },
    get top() { return sf.top; },
    get parent() { return sf.parent; },
    get self() { return sf.window; },
    get window() { return sf.window; },
    get frames() { return sf.window; },
    postMessage: (...a) => sf.postMessage(...a),
    fetch: (...a) => sf.fetch(...a),
    get Request() { return sf.Request; },
    XMLHttpRequest: null,
    WebSocket: null,
    EventSource: null,
    Worker: null,
    SharedWorker: null,
    open: (u, ...rest) => core.openWindow(u, ...rest),
    get document() { return win.document; },
    get history() { return sf.history; },
    get localStorage() { return sf.localStorage; },
    get sessionStorage() { return sf.sessionStorage; },
    get indexedDB() { return sf.indexedDB; },
    get eval() { return sf.eval; },
  };

  function memberGetter(target) {
    const cache = new WeakMap();
    return (r) => {
      if (typeof r === "function" && nativeFns.has(r) && r.prototype === undefined) {
        let b = cache.get(r);
        if (!b) { b = r.bind(target); cache.set(r, b); }
        return b;
      }
      return r;
    };
  }
  const winMember = memberGetter(win);

  const windowProxy = new Proxy(win, {
    get(t, p) {
      if (p === "location") return location;
      if (p in WIN_TRAPS) {
        const v = WIN_TRAPS[p];
        if (v !== null) return v;
      }
      return winMember(t[p]);
    },
    set(t, p, v) {
      if (p === "location") { core.navigate(String(v)); return true; }
      t[p] = v;
      return true;
    },
    has(t, p) {
      if (isHidden(p)) {
        const d = Object.getOwnPropertyDescriptor(t, p);
        if (!d || d.configurable) return false;
      }
      return p in t;
    },
    ownKeys(t) {
      return Reflect.ownKeys(t).filter((k) => {
        if (!isHidden(k)) return true;
        const d = Object.getOwnPropertyDescriptor(t, k);
        return Boolean(d && !d.configurable);
      });
    },
  });

  Object.defineProperty(sf, "location", {
    configurable: true,
    enumerable: true,
    get() { return location; },
    set(v) { core.navigate(String(v)); },
  });
  sf.window = windowProxy;
  sf.document = win.document;
  const forceStar = (fn, thisArg, message, targetOrigin, transfer) => {
    if (targetOrigin && typeof targetOrigin === "object" && !Array.isArray(targetOrigin)) {
      const opts = {};
      for (const k in targetOrigin) { try { opts[k] = targetOrigin[k]; } catch {} }
      opts.targetOrigin = "*";
      return fn.call(thisArg, message, opts);
    }
    return fn.call(thisArg, message, "*", transfer);
  };
  core.forceStar = forceStar;
  const forceStarPM = (realWin) => {
    if (!realWin || (typeof realWin !== "object" && typeof realWin !== "function")) return realWin;
    return new Proxy(realWin, {
      get(t, k) {
        if (k === "postMessage") {
          return lbl(function postMessage(message, targetOrigin, transfer) {
            try { return forceStar(t.postMessage, t, message, targetOrigin, transfer); }
            catch { try { return t.postMessage(message, targetOrigin, transfer); } catch {} }
          }, "postMessage");
        }
        if (k === "location") {
          try { if (t.__$swf && t.__$swf.location) return t.__$swf.location; } catch {}
          return location;
        }
        if (k === "top") {
          try { if (t.__$swf && t.__$swf.top) return t.__$swf.top; } catch {}
          return sf.top;
        }
        if (k === "parent") {
          try { if (t.__$swf && t.__$swf.parent) return t.__$swf.parent; } catch {}
          return sf.parent;
        }
        let v;
        try { v = t[k]; } catch { return undefined; }
        return typeof v === "function" ? v.bind(t) : v;
      },
      set(t, k, v) {
        if (k === "location") {
          try { if (t.__$swf && t.__$swf.location) { t.__$swf.location.href = String(v); return true; } } catch {}
          return true;
        }
        try { t[k] = v; } catch {}
        return true;
      },
    });
  };

  if (core.nested) {
    sf.parent = forceStarPM(win.parent);
    let topReal = win.parent, cur = win;
    try {
      for (let i = 0; i < 50; i++) {
        const par = cur.parent;
        if (!par || par === cur) break;
        let isProxied = false;
        try { isProxied = !!(par.__$swf || par.$sf); } catch { isProxied = false; }
        if (!isProxied) break;
        topReal = par; cur = par;
      }
    } catch {}
    sf.top = forceStarPM(topReal);
  } else {
    sf.top = windowProxy;
    sf.parent = windowProxy;
  }

  sf.postMessage = lbl(function postMessage(message, targetOrigin, transfer) {
    return forceStar(win.postMessage, win, message, targetOrigin, transfer);
  }, "postMessage");

  sf.pmSend = function pmSend(target, ...args) {
    if (!target || typeof target.postMessage !== "function") {
      if (target === undefined) return sf.postMessage(...args);
      return;
    }
    try {
      const a = args[1];
      if (typeof a === "string") return target.postMessage(args[0], "*", args[2]);
      if (a && typeof a === "object" && !Array.isArray(a) && ("targetOrigin" in a || "transfer" in a || "includeUserActivation" in a)) {
        const opts = {};
        for (const k in a) { try { opts[k] = a[k]; } catch {} }
        opts.targetOrigin = "*";
        return target.postMessage(args[0], opts);
      }
    } catch {}
    return target.postMessage(...args);
  };

  try {
    const WP = win.Window && win.Window.prototype;
    if (WP && !WP.__swfPM) {
      const realPM = WP.postMessage;
      WP.postMessage = lbl(function postMessage(message, targetOrigin, transfer) {
        try { return forceStar(realPM, this, message, targetOrigin, transfer); }
        catch { try { return realPM.call(this, message, targetOrigin, transfer); } catch {} }
      }, "postMessage");
      try { win.Object.defineProperty(WP, "__swfPM", { value: true, enumerable: false }); } catch {}
    }
  } catch {}

  try {
    const ME = win.MessageEvent && win.MessageEvent.prototype;
    if (ME && !ME.__swfOrigin) {
      const d = win.Object.getOwnPropertyDescriptor(ME, "origin");
      if (d && d.get) {
        const realGet = d.get;
        win.Object.defineProperty(ME, "origin", {
          configurable: true,
          get() {
            try {
              const real = realGet.call(this);
              if (real === win.location.origin || real === "null") {
                try {
                  if (this.source && this.source.__$swf && this.source.__$swf.location) return this.source.__$swf.location.origin;
                } catch {}
                try { return new win.URL(core.currentUrl()).origin; } catch { return real; }
              }
              return real;
            } catch { return ""; }
          },
        });
        try { win.Object.defineProperty(ME, "__swfOrigin", { value: true, enumerable: false }); } catch {}
      }
    }
  } catch {}

  const realAEL = win.addEventListener.bind(win);
  const realREL = win.removeEventListener.bind(win);
  const appMsgHandlers = new Set();
  let appOnMessage = null;
  const proxOrigin = () => { try { return new win.URL(core.currentUrl()).origin; } catch { return null; } };
  function dispatchMsg(e) {
    const d = e.data;
    if (d && (d.__swf || d.__swfw)) return;
    let senderOrigin = null;
    try {
      if (e.source && e.source.__$swf && e.source.__$swf.location) senderOrigin = e.source.__$swf.location.origin;
    } catch {}
    const po = senderOrigin || proxOrigin();
    let ev = e;
    if (po && e.origin !== po) {
      try { ev = new win.MessageEvent("message", { data: d, origin: po, source: e.source, ports: e.ports, lastEventId: e.lastEventId }); }
      catch { ev = e; }
    }
    for (const h of appMsgHandlers) {
      try { typeof h === "function" ? h.call(windowProxy, ev) : (h && h.handleEvent && h.handleEvent(ev)); } catch {}
    }
    if (appOnMessage) { try { appOnMessage.call(windowProxy, ev); } catch {} }
  }
  try { realAEL("message", dispatchMsg); } catch {}
  const isWinTarget = (t) => { try { return t === win || t === windowProxy || t === win.globalThis; } catch { return false; } };
  const ETp = win.EventTarget && win.EventTarget.prototype;
  if (ETp) {
    const protoAEL = ETp.addEventListener;
    const protoREL = ETp.removeEventListener;
    ETp.addEventListener = lbl(function addEventListener(type, handler, opts) {
      if (isWinTarget(this)) {
        if (type === "message" && handler) { appMsgHandlers.add(handler); return; }
        return protoAEL.call(win, type, handler, opts);
      }
      return protoAEL.call(this, type, handler, opts);
    }, "addEventListener");
    ETp.removeEventListener = lbl(function removeEventListener(type, handler, opts) {
      if (isWinTarget(this)) {
        if (type === "message" && handler) { appMsgHandlers.delete(handler); return; }
        return protoREL.call(win, type, handler, opts);
      }
      return protoREL.call(this, type, handler, opts);
    }, "removeEventListener");
    try { win.Object.defineProperty(ETp.addEventListener, "length", { value: protoAEL.length, configurable: true }); } catch {}
    try { win.Object.defineProperty(ETp.removeEventListener, "length", { value: protoREL.length, configurable: true }); } catch {}
  } else {
    win.addEventListener = lbl(function addEventListener(type, handler, opts) {
      if (type === "message" && handler) { appMsgHandlers.add(handler); return; }
      return realAEL(type, handler, opts);
    }, "addEventListener");
    win.removeEventListener = lbl(function removeEventListener(type, handler, opts) {
      if (type === "message" && handler) { appMsgHandlers.delete(handler); return; }
      return realREL(type, handler, opts);
    }, "removeEventListener");
  }
  try {
    Object.defineProperty(win, "onmessage", {
      configurable: true,
      get() { return appOnMessage; },
      set(v) { appOnMessage = typeof v === "function" ? v : null; },
    });
  } catch {}

  sf.fetch = lbl(function fetch(input, init) {
    return core.fetch(input, init);
  }, "fetch");

  sf.XMLHttpRequest = lbl(core.makeXHR(), "XMLHttpRequest");
  sf.WebSocket = lbl(core.makeWebSocket(), "WebSocket");
  sf.EventSource = lbl(core.makeEventSource(), "EventSource");
  sf.Worker = lbl(core.makeWorker(false), "Worker");
  sf.SharedWorker = core.makeWorker(true);
  if (sf.SharedWorker) lbl(sf.SharedWorker, "SharedWorker");
  if (typeof win.importScripts === "function") sf.importScripts = lbl(core.makeImportScripts(), "importScripts");
  sf.Request = core.makeRequest();
  if (sf.Request) lbl(sf.Request, "Request");

  const hideProto = (ctor) => {
    try {
      const proto = ctor && ctor.prototype;
      if (!proto) return;
      for (const n of win.Object.getOwnPropertyNames(proto)) {
        if (n === "constructor") continue;
        const d = win.Object.getOwnPropertyDescriptor(proto, n);
        if (!d) continue;
        if (typeof d.value === "function") lbl(d.value, n);
        if (typeof d.get === "function") lbl(d.get, n);
        if (typeof d.set === "function") lbl(d.set, n);
      }
    } catch {}
  };
  hideProto(sf.XMLHttpRequest);
  hideProto(sf.WebSocket);
  hideProto(sf.EventSource);
  hideProto(sf.Worker);
  hideProto(sf.SharedWorker);
  hideProto(sf.Request);

  sf.history = core.makeHistory();

  if (core.storage) {
    if (core.storage.localStorage) sf.localStorage = core.storage.localStorage;
    if (core.storage.sessionStorage) sf.sessionStorage = core.storage.sessionStorage;
    if (core.storage.indexedDB) sf.indexedDB = core.storage.indexedDB;
  }

  function toCodeString(v) {
    if (typeof v === "string") return v;
    if (v && typeof v === "object" && win.trustedTypes && typeof win.trustedTypes.isScript === "function" && win.trustedTypes.isScript(v)) {
      return String(v);
    }
    return null;
  }

  sf.js = function (code) {
    const s = toCodeString(code);
    return s !== null ? core.rewrite(s) : code;
  };
  const RealEval = win.eval;
  sf.eval = lbl(function (code) {
    const s = toCodeString(code);
    if (s === null) return code;
    return RealEval(core.rewrite(s));
  }, "eval");
  const RealFunction = win.Function;
  sf.Function = lbl(function Function(...args) {
    if (args.length) {
      const s = toCodeString(args[args.length - 1]);
      if (s !== null) args[args.length - 1] = core.rewrite(s);
    }
    return RealFunction.apply(this, args);
  }, "Function");
  sf.Function.prototype = RealFunction.prototype;

  sf.loc = function (o) {
    if (o === win || o === win.document || o === windowProxy) return location;
    if (o && typeof o === "object") {
      try {
        if (o.__$swf && o.__$swf.location) return o.__$swf.location;
        if (o.defaultView && o.defaultView.__$swf && o.defaultView.__$swf.location) return o.defaultView.__$swf.location;
      } catch {}
    }
    return o.location;
  };
  sf.setLoc = function (o, v) {
    if (o === win || o === win.document || o === windowProxy) {
      core.navigate(String(v));
      return v;
    }
    if (o && typeof o === "object") {
      try {
        const childSf = o.__$swf || (o.defaultView && o.defaultView.__$swf);
        if (childSf && childSf.location) { childSf.location.href = String(v); return v; }
      } catch {}
    }
    return (o.location = v);
  };
  sf.pick = function (o) {
    if (o === win || o === win.document || o === windowProxy) {
      try {
        return new win.Proxy(o, {
          get(t, k) { return k === "location" ? location : win.Reflect.get(t, k, t); },
        });
      } catch { return o; }
    }
    return o;
  };
  sf.meta = function (u) {
    return {
      url: u,
      resolve(spec) { try { return new win.URL(spec, u).href; } catch { return String(spec); } },
    };
  };
  sf.import = function (spec) {
    return core.importModule(spec);
  };
  sf.importFrom = function (base) {
    return function (spec) { return core.importModule(spec, base); };
  };

  return sf;
}
