export function installStorage(core) {
  const win = core.realWindow;

  function origin() {
    try { return new win.URL(core.currentUrl()).origin; } catch { return "null"; }
  }

  function namespaced(real, tag) {
    if (!real) return real;
    const prefix = () => "swf:" + tag + ":" + origin() + ":";
    const RESERVED = new Set(["getItem", "setItem", "removeItem", "clear", "key", "length"]);
    const base = {
      getItem(k) { try { const v = real.getItem(prefix() + k); return v == null ? null : v; } catch { return null; } },
      setItem(k, v) { try { real.setItem(prefix() + String(k), String(v)); } catch {} },
      removeItem(k) { try { real.removeItem(prefix() + k); } catch {} },
      clear() { try { const p = prefix(), del = []; for (let i = 0; i < real.length; i++) { const kk = real.key(i); if (kk && kk.indexOf(p) === 0) del.push(kk); } for (const kk of del) real.removeItem(kk); } catch {} },
      key(i) { try { const p = prefix(), ks = []; for (let j = 0; j < real.length; j++) { const kk = real.key(j); if (kk && kk.indexOf(p) === 0) ks.push(kk.slice(p.length)); } return i >= 0 && i < ks.length ? ks[i] : null; } catch { return null; } },
      get length() { try { const p = prefix(); let n = 0; for (let j = 0; j < real.length; j++) { const kk = real.key(j); if (kk && kk.indexOf(p) === 0) n++; } return n; } catch { return 0; } },
    };
    return new win.Proxy(base, {
      get(t, p) { if (typeof p === "symbol" || RESERVED.has(p)) { const v = t[p]; return typeof v === "function" ? v.bind(t) : v; } return t.getItem(p); },
      set(t, p, v) { if (RESERVED.has(p)) return true; t.setItem(p, v); return true; },
      has(t, p) { if (typeof p === "symbol" || RESERVED.has(p)) return true; return t.getItem(p) !== null; },
      deleteProperty(t, p) { t.removeItem(p); return true; },
      ownKeys() { const p = "swf:" + tag + ":" + origin() + ":", ks = []; try { for (let j = 0; j < real.length; j++) { const kk = real.key(j); if (kk && kk.indexOf(p) === 0) ks.push(kk.slice(p.length)); } } catch {} return ks; },
      getOwnPropertyDescriptor(t, p) { if (RESERVED.has(p)) return undefined; const v = t.getItem(p); if (v === null) return undefined; return { configurable: true, enumerable: true, writable: true, value: v }; },
    });
  }

  function namespacedIDB(real) {
    if (!real) return real;
    const prefix = () => "swf:idb:" + origin() + ":";
    const api = {
      open(name, version) { return version === undefined ? real.open(prefix() + name) : real.open(prefix() + name, version); },
      deleteDatabase(name) { return real.deleteDatabase(prefix() + name); },
      cmp(a, b) { return real.cmp(a, b); },
    };
    if (real.databases) api.databases = function () { const p = prefix(); return real.databases().then((list) => (list || []).filter((d) => d.name && d.name.indexOf(p) === 0).map((d) => ({ name: d.name.slice(p.length), version: d.version }))); };
    return api;
  }

  function memStorage() {
    const m = new Map();
    return {
      getItem(k) { return m.has(k) ? m.get(k) : null; },
      setItem(k, v) { m.set(String(k), String(v)); },
      removeItem(k) { m.delete(k); },
      clear() { m.clear(); },
      key(i) { const ks = Array.from(m.keys()); return i >= 0 && i < ks.length ? ks[i] : null; },
      get length() { return m.size; },
    };
  }
  function usable(s) { if (!s) return false; try { const k = "__swf_probe"; s.setItem(k, "1"); s.removeItem(k); return true; } catch { return false; } }

  let realLS = null, realSS = null, realIDB = null;
  try { realLS = win.localStorage; } catch {}
  try { realSS = win.sessionStorage; } catch {}
  try { realIDB = win.indexedDB; } catch {}
  if (!usable(realLS)) realLS = memStorage();
  if (!usable(realSS)) realSS = memStorage();

  const JAR_KEY = "__swf_cookiejar_v1";
  const PUBLIC_2LD = new Set([
    "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au",
    "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
    "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.co",
    "co.nz", "net.nz", "org.nz", "co.kr", "or.kr", "co.in", "net.in", "org.in",
    "com.cn", "net.cn", "org.cn", "com.tw", "com.hk", "com.sg", "com.my",
    "com.tr", "co.za", "co.il", "com.ua", "com.pl", "com.pk", "com.vn", "co.id",
  ]);
  function isValidCookieDomain(c) {
    if (!c || !c.domain) return false;
    if (c.hostOnly || c.domain === "localhost") return true;
    return c.domain.includes(".") && !PUBLIC_2LD.has(c.domain);
  }

  function cookieKey(c) { return c.name + "\0" + c.domain + "\0" + c.path; }

  function loadCookiesRaw() {
    try {
      const raw = realLS && realLS.getItem(JAR_KEY);
      if (!raw) return { raw: "", list: [] };
      const arr = JSON.parse(raw);
      return { raw, list: Array.isArray(arr) ? arr.filter(isValidCookieDomain) : [] };
    } catch { return { raw: "", list: [] }; }
  }

  return {
    localStorage: namespaced(realLS, "ls"),
    sessionStorage: namespaced(realSS, "ss"),
    indexedDB: namespacedIDB(realIDB),
    loadCookies() { return loadCookiesRaw().list; },
    cookieJarRaw() { try { return (realLS && realLS.getItem(JAR_KEY)) || ""; } catch { return ""; } },
    saveCookies(arr, deletedKeys) {
      try {
        if (!realLS) return;
        const now = Date.now();
        const del = deletedKeys && deletedKeys.size ? deletedKeys : null;
        const byKey = new Map();
        for (const c of loadCookiesRaw().list) {
          if (!c || !c.name) continue;
          const exp = c.expiresAt == null ? Infinity : c.expiresAt;
          if (exp <= now) continue;
          const k = cookieKey(c);
          if (del && del.has(k)) continue;
          byKey.set(k, c);
        }
        for (const c of arr || []) {
          if (!c || !c.name || !isValidCookieDomain(c)) continue;
          const exp = c.expiresAt == null ? Infinity : c.expiresAt;
          if (exp <= now) continue;
          const k = cookieKey(c);
          const prev = byKey.get(k);
          const prevTs = prev ? (prev.updatedAt || prev.createdAt || 0) : -1;
          const curTs = c.updatedAt || c.createdAt || 0;
          if (!prev || curTs >= prevTs) byKey.set(k, c);
        }
        const merged = Array.from(byKey.values()).slice(-400);
        realLS.setItem(JAR_KEY, JSON.stringify(merged));
      } catch {}
    },
  };
}
