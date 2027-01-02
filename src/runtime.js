import { installShims } from "./client/shims.js";
import { makeBridge } from "./client/bridge.js";
import { makeFetch, makeXHR, makeWebSocket, makeEventSource, makeRequest } from "./client/net.js";
import { installDom } from "./client/dom.js";
import { makeWorker, makeImportScripts } from "./client/worker.js";
import { installSwEmu } from "./client/swemu.js";
import { installStorage } from "./client/storage.js";
import { installNativeHide } from "./client/nativehide.js";
import { rewriteJs, findModuleSources } from "./rewrite/js.js";
import { rewriteCss } from "./rewrite/css.js";
import { rewriteHtmlDoc } from "./rewrite/html.js";
import { decodeHtml } from "./charset.js";

function ctype(headers) {
  for (const [k, v] of headers || []) if (String(k).toLowerCase() === "content-type") return v;
  return "";
}

export function boot() {
  const win = window;
  const cfg = win.__swfBoot || {};
  const secret = cfg.secret;
  const runtimeUrl = cfg.runtimeUrl || "";
  const RealXHR = win.XMLHttpRequest;
  let runtimeSrcCache = win.__swfRuntimeSrc || "";
  try { delete win.__swfBoot; } catch { win.__swfBoot = undefined; }
  try { delete win.__swfRuntimeSrc; } catch { win.__swfRuntimeSrc = undefined; }
  try { delete win.swfree; } catch { win.swfree = undefined; }
  let currentUrlVal = cfg.start || "about:blank";
  let lastUrlVal = cfg.referrer || "";
  const cookies = [];
  const historyStack = [];
  let historyIdx = -1;
  let docBase = null;
  let navSeq = 0;
  let committedNav = 0;
  let docIdSeq = 0;
  let currentDocId = 0;
  let metaRefreshTimer = null;
  let docReadyState = "loading";

  function setReadyState(next) {
    if (docReadyState === next) return;
    docReadyState = next;
    try { win.document.dispatchEvent(new win.Event("readystatechange")); } catch {}
  }

  const core = { realWindow: win, sf: {}, isTop: !!cfg.isTop, nested: !!cfg.nested, depth: cfg.depth || 0, realFetch: win.fetch ? win.fetch.bind(win) : null };
  const realAEL = win.addEventListener.bind(win);
  const bridge = makeBridge(win, win.parent, secret);

  function defaultCookiePath(pathname) {
    if (!pathname || pathname[0] !== "/") return "/";
    const idx = pathname.lastIndexOf("/");
    return idx <= 0 ? "/" : pathname.slice(0, idx);
  }

  const PUBLIC_2LD = new Set([
    "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au",
    "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
    "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.co",
    "co.nz", "net.nz", "org.nz", "co.kr", "or.kr", "co.in", "net.in", "org.in",
    "com.cn", "net.cn", "org.cn", "com.tw", "com.hk", "com.sg", "com.my",
    "com.tr", "co.za", "co.il", "com.ua", "com.pl", "com.pk", "com.vn", "co.id",
  ]);
  function isPublicSuffix(dom) {
    if (!dom) return true;
    if (dom === "localhost") return false;
    if (!dom.includes(".")) return true;
    return PUBLIC_2LD.has(dom);
  }
  function isValidCookieDomain(c) {
    if (!c || !c.domain) return false;
    return c.hostOnly ? true : !isPublicSuffix(c.domain);
  }

  function domainMatches(reqHost, cookieDomain, hostOnly) {
    if (hostOnly) return reqHost === cookieDomain;
    return reqHost === cookieDomain || reqHost.endsWith("." + cookieDomain);
  }

  function pathMatches(reqPath, cookiePath) {
    const p = reqPath || "/";
    if (p === cookiePath) return true;
    if (cookiePath.endsWith("/")) return p.startsWith(cookiePath);
    return p.startsWith(cookiePath + "/");
  }

  const deletedCookieKeys = new Set();
  let lastJarRaw = "";
  function syncCookiesFromStorage() {
    if (!core.storage || !core.storage.cookieJarRaw) return;
    const raw = core.storage.cookieJarRaw();
    if (!raw || raw === lastJarRaw) return;
    lastJarRaw = raw;
    try {
      const now = Date.now();
      const loaded = core.storage.loadCookies();
      for (const c of loaded) {
        if (!c || !c.name || !isValidCookieDomain(c)) continue;
        if (c.expiresAt == null) c.expiresAt = Infinity;
        if (c.expiresAt <= now) continue;
        const idx = cookies.findIndex((x) => x.name === c.name && x.domain === c.domain && x.path === c.path);
        if (idx < 0) cookies.push(c);
        else if ((c.updatedAt || c.createdAt || 0) > (cookies[idx].updatedAt || cookies[idx].createdAt || 0)) cookies[idx] = c;
      }
    } catch {}
  }

  function storeCookie(rawStr, sourceUrl, fromHttp) {
    let u;
    try { u = new URL(sourceUrl || currentUrlVal); } catch { return; }
    const reqHost = u.hostname.toLowerCase();
    if (!reqHost) return;
    const parts = String(rawStr || "").split(";");
    const first = parts.shift() || "";
    const eq = first.indexOf("=");
    if (eq <= 0) return;
    const name = first.slice(0, eq).trim();
    if (!name) return;
    const value = first.slice(eq + 1).trim();

    let domain = reqHost;
    let hostOnly = true;
    let path = defaultCookiePath(u.pathname);
    let expiresAt = Infinity;
    let secure = false;
    let httpOnly = false;

    for (const rawAttr of parts) {
      const attr = rawAttr.trim();
      if (!attr) continue;
      const aeq = attr.indexOf("=");
      const ak = (aeq < 0 ? attr : attr.slice(0, aeq)).trim().toLowerCase();
      const av = aeq < 0 ? "" : attr.slice(aeq + 1).trim();
      if (ak === "domain" && av) {
        const cleanDom = av.replace(/^\.+/, "").toLowerCase();
        if (!cleanDom || isPublicSuffix(cleanDom) || !domainMatches(reqHost, cleanDom, false)) return;
        domain = cleanDom;
        hostOnly = false;
      } else if (ak === "path" && av && av[0] === "/") {
        path = av;
      } else if (ak === "max-age" && av) {
        const sec = Number(av);
        if (Number.isFinite(sec)) expiresAt = sec <= 0 ? 0 : Date.now() + sec * 1000;
      } else if (ak === "expires" && av && expiresAt === Infinity) {
        const ts = Date.parse(av);
        if (!Number.isNaN(ts)) expiresAt = ts;
      } else if (ak === "secure") {
        secure = true;
      } else if (ak === "httponly" && fromHttp) {
        httpOnly = true;
      }
    }

    if (secure && u.protocol !== "https:" && u.protocol !== "wss:") return;

    const existingIdx = cookies.findIndex((c) => c.name === name && c.domain === domain && c.path === path);
    if (existingIdx >= 0 && !fromHttp && cookies[existingIdx].httpOnly) return;

    if (expiresAt <= Date.now()) {
      if (existingIdx >= 0) cookies.splice(existingIdx, 1);
      deletedCookieKeys.add(name + "\0" + domain + "\0" + path);
      try { schedulePersist(); } catch {}
      return;
    }

    const nowTs = Date.now();
    const entry = { name, value, domain, hostOnly, path, expiresAt, secure, httpOnly, createdAt: existingIdx >= 0 ? cookies[existingIdx].createdAt : nowTs, updatedAt: nowTs };
    deletedCookieKeys.delete(name + "\0" + domain + "\0" + path);
    if (existingIdx >= 0) cookies[existingIdx] = entry;
    else {
      if (cookies.length >= 400) cookies.shift();
      cookies.push(entry);
    }
    try { schedulePersist(); } catch {}
  }

  function cookieHeaderFor(targetUrl, forJs) {
    syncCookiesFromStorage();
    let u;
    try { u = new URL(targetUrl || currentUrlVal); } catch { return ""; }
    const reqHost = u.hostname.toLowerCase();
    if (!reqHost) return "";
    const isSecure = u.protocol === "https:" || u.protocol === "wss:";
    const reqPath = u.pathname || "/";
    const now = Date.now();
    const matched = [];
    for (let i = cookies.length - 1; i >= 0; i--) {
      const c = cookies[i];
      if (c.expiresAt <= now) { cookies.splice(i, 1); continue; }
      if (forJs && c.httpOnly) continue;
      if (c.secure && !isSecure) continue;
      if (!domainMatches(reqHost, c.domain, c.hostOnly)) continue;
      if (!pathMatches(reqPath, c.path)) continue;
      matched.push(c);
    }
    matched.sort((a, b) => (b.path.length - a.path.length) || (a.createdAt - b.createdAt));
    return matched.map((c) => c.name + "=" + c.value).join("; ");
  }

  function ingestResponseCookies(headers, respUrl) {
    for (const [k, v] of headers || []) {
      if (String(k).toLowerCase() === "set-cookie" && v) storeCookie(v, respUrl, true);
    }
  }

  const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
  function headerVal(headers, name) {
    const low = name.toLowerCase();
    for (const [k, v] of headers || []) if (String(k).toLowerCase() === low) return v;
    return null;
  }

  const rawUa = (win.navigator && win.navigator.userAgent) || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const SWF_UA = rawUa.replace(/HeadlessChrome\//g, "Chrome/");
  const uaData = win.navigator && win.navigator.userAgentData;
  const chBrands = (uaData && Array.isArray(uaData.brands) && uaData.brands.length && !uaData.brands.some((b) => /Headless/i.test(b.brand)))
    ? uaData.brands.map((b) => '"' + b.brand + '";v="' + b.version + '"').join(", ")
    : (() => {
      const v = (SWF_UA.match(/Chrome\/(\d+)/) || [])[1] || "131";
      return '"Google Chrome";v="' + v + '", "Chromium";v="' + v + '", "Not(A:Brand";v="24"';
    })();
  const chMobile = (uaData && typeof uaData.mobile === "boolean") ? (uaData.mobile ? "?1" : "?0") : "?0";
  const chPlatform = '"' + ((uaData && uaData.platform) || (/Mac OS X/.test(SWF_UA) ? "macOS" : /Linux/.test(SWF_UA) ? "Linux" : "Windows")) + '"';

  function forgeHeaders(targetUrl, opts) {
    const h = (opts && opts.headers) ? opts.headers.slice() : [];
    const has = (n) => h.some((p) => String(p[0]).toLowerCase() === n);
    const dest = (opts && opts.dest) || "document";
    const methodUpper = String((opts && opts.method) || "GET").toUpperCase();
    let pageUrl = null;
    try { const pu = new URL(currentUrlVal); if (pu.protocol === "http:" || pu.protocol === "https:") pageUrl = pu; } catch {}
    let targetParsed = null;
    try { targetParsed = new URL(targetUrl); } catch {}
    const sameOrigin = Boolean(pageUrl && targetParsed && pageUrl.origin === targetParsed.origin);

    if (!has("user-agent")) h.push(["user-agent", SWF_UA]);
    if (!has("accept-language")) h.push(["accept-language", "en-US,en;q=0.9"]);
    if (!has("accept")) {
      h.push(["accept",
        dest === "style" ? "text/css,*/*;q=0.1" :
        dest === "image" ? "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8" :
        dest === "font" ? "application/font-woff2,font/woff2,*/*;q=0.8" :
        dest === "document" ? "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7" :
        "*/*"]);
    }
    if (!has("sec-ch-ua")) {
      h.push(["sec-ch-ua", chBrands], ["sec-ch-ua-mobile", chMobile], ["sec-ch-ua-platform", chPlatform]);
    }
    if (dest === "document" && !has("sec-fetch-mode")) {
      h.push(["sec-fetch-dest", "document"], ["sec-fetch-mode", "navigate"], ["sec-fetch-site", "none"], ["sec-fetch-user", "?1"], ["upgrade-insecure-requests", "1"]);
    } else if (dest !== "document" && pageUrl && !has("sec-fetch-mode")) {
      h.push(
        ["sec-fetch-dest", dest === "fetch" ? "empty" : dest],
        ["sec-fetch-mode", dest === "fetch" ? ((opts && opts.mode) || "cors") : "no-cors"],
        ["sec-fetch-site", sameOrigin ? "same-origin" : "cross-site"]
      );
    }
    if (pageUrl && dest !== "document" && (!opts || opts.referrerPolicy !== "no-referrer") && !has("referer")) {
      h.push(["referer", sameOrigin ? pageUrl.href : pageUrl.origin + "/"]);
    }
    if (pageUrl && !has("origin") && ((methodUpper !== "GET" && methodUpper !== "HEAD") || (dest === "fetch" && !sameOrigin && (!opts || opts.mode !== "no-cors")))) {
      h.push(["origin", pageUrl.origin]);
    }
    if (!has("cookie")) {
      const ck = cookieHeaderFor(targetUrl, false);
      if (ck) h.push(["cookie", ck]);
    }
    return h;
  }
  function withRedirects(rawFn, isStream) {
    return async (url, opts = {}) => {
      let curUrl = String(url);
      let curMethod = String(opts.method || "GET").toUpperCase();
      let curBody = opts.body != null ? opts.body : null;
      let baseHeaders = (opts.headers || []).slice();
      const manual = opts.redirect === "manual";
      const maxHops = 10;

      for (let hop = 0; hop <= maxHops; hop++) {
        const sendBody = (curBody instanceof ArrayBuffer && hop < maxHops) ? curBody.slice(0) : curBody;
        const res = await rawFn(curUrl, Object.assign({}, opts, {
          method: curMethod,
          body: sendBody,
          headers: forgeHeaders(curUrl, Object.assign({}, opts, { method: curMethod, headers: baseHeaders })),
        }));
        ingestResponseCookies(res.headers, curUrl);

        if (!manual && REDIRECT_CODES.has(res.status) && hop < maxHops) {
          const loc = headerVal(res.headers, "location");
          if (loc) {
            let nextUrl;
            try { nextUrl = new URL(loc, curUrl).href; } catch { nextUrl = ""; }
            if (nextUrl && /^https?:/i.test(nextUrl)) {
              if (typeof res.cancel === "function") res.cancel();
              let prevOrigin = "", nextOrigin = "";
              try { prevOrigin = new URL(curUrl).origin; nextOrigin = new URL(nextUrl).origin; } catch {}
              const switchToGet = res.status === 303 || ((res.status === 301 || res.status === 302) && curMethod === "POST");
              if (switchToGet) {
                curMethod = "GET";
                curBody = null;
                baseHeaders = baseHeaders.filter(([k]) => !/^(content-type|content-length|transfer-encoding)$/i.test(String(k)));
              }
              if (prevOrigin !== nextOrigin) {
                baseHeaders = baseHeaders.filter(([k]) => !/^(authorization|cookie|host|origin)$/i.test(String(k)));
              } else {
                baseHeaders = baseHeaders.filter(([k]) => !/^(cookie|host)$/i.test(String(k)));
              }
              curUrl = nextUrl;
              continue;
            }
          }
        }

        if (isStream) return { status: res.status, statusText: res.statusText, headers: res.headers, body: res.stream, url: curUrl, redirected: hop > 0 };
        res.url = curUrl;
        res.redirected = hop > 0;
        return res;
      }

      throw new Error("swfree: too many redirects");
    };
  }
  bridge.request = withRedirects(bridge.request.bind(bridge), false);
  bridge.requestStream = withRedirects(bridge.requestStream.bind(bridge), true);
  core.bridge = bridge;

  const parentBase = (cfg.parentBase && /^https?:/i.test(cfg.parentBase)) ? cfg.parentBase : "";
  core.currentUrl = () => currentUrlVal;
  core.baseUrl = () => {
    if (docBase) return docBase;
    if (/^https?:/i.test(currentUrlVal)) return currentUrlVal;
    if (parentBase) return parentBase;
    return currentUrlVal;
  };
  core.setDocBase = (href) => {
    if (docBase) return;
    try { const u = new URL(href, core.baseUrl()); if (/^https?:$/.test(u.protocol)) docBase = u.href; } catch {}
  };

  core.storage = installStorage(core);
  try {
    const now = Date.now();
    for (const c of core.storage.loadCookies()) {
      if (!c || !c.name || !isValidCookieDomain(c)) continue;
      if (c.expiresAt == null) c.expiresAt = Infinity;
      if (c.expiresAt > now) cookies.push(c);
    }
  } catch {}
  let persistT = null;
  function flushCookiesNow() {
    if (persistT) { clearTimeout(persistT); persistT = null; }
    try {
      core.storage.saveCookies(cookies, deletedCookieKeys);
      deletedCookieKeys.clear();
      lastJarRaw = core.storage.cookieJarRaw ? core.storage.cookieJarRaw() : "";
    } catch {}
  }
  function schedulePersist() {
    if (persistT) return;
    persistT = setTimeout(() => { persistT = null; flushCookiesNow(); }, 400);
  }

  core.referrer = () => lastUrlVal;
  core.resolve = (ref, asWs) => {
    try {
      const u = new URL(ref, core.baseUrl());
      if (asWs) {
        if (u.protocol === "http:") u.protocol = "ws:";
        else if (u.protocol === "https:") u.protocol = "wss:";
      }
      return u.href;
    } catch { return String(ref); }
  };

  core.getCookie = () => cookieHeaderFor(currentUrlVal, true);
  core.setCookie = (str) => storeCookie(str, currentUrlVal, false);
  core.wsHeadersFor = (wsUrl) => {
    const h = [["user-agent", SWF_UA]];
    try {
      const pu = new URL(currentUrlVal);
      if (pu.protocol === "http:" || pu.protocol === "https:") h.push(["origin", pu.origin]);
    } catch {}
    const ck = cookieHeaderFor(wsUrl, false);
    if (ck) h.push(["cookie", ck]);
    return h;
  };

  core.rewrite = (code, opts) => { try { return rewriteJs(code, opts); } catch { return code; } };
  core.rewriteCss = (css) => rewriteCss(css, core);

  core.headerList = (h) => {
    const out = [];
    if (!h) return out;
    if (Array.isArray(h)) return h.map(([k, v]) => [String(k), String(v)]);
    if (typeof h.forEach === "function" && !(h instanceof win.Object && !h.append)) { h.forEach((v, k) => out.push([String(k), String(v)])); return out; }
    for (const k in h) out.push([String(k), String(h[k])]);
    return out;
  };

  const RealResponse = win.Response;
  core.encodeBody = async (b) => {
    const r = new RealResponse(b);
    return { type: r.headers.get("content-type"), buffer: await r.arrayBuffer() };
  };

  core.makeXHR = () => makeXHR(core);
  core.makeWebSocket = () => makeWebSocket(core);
  core.makeEventSource = () => makeEventSource(core);
  core.makeWorker = (shared) => makeWorker(core, shared);
  core.makeImportScripts = () => makeImportScripts(core);
  core.makeRequest = () => makeRequest(core);
  core.fetch = makeFetch(core);

  const moduleBlobs = new Map();
  const importMap = { imports: {}, scopes: {} };
  core.setImportMap = (m) => {
    if (!m) return;
    if (m.imports) Object.assign(importMap.imports, m.imports);
    if (m.scopes) Object.assign(importMap.scopes, m.scopes);
  };
  function resolveSpecifier(spec, base) {
    if (/^(blob:|data:)/i.test(spec)) return spec;
    const bare = !/^(\.?\.?\/|[a-z][a-z0-9+.-]*:)/i.test(spec);
    if (bare) {
      if (importMap.imports[spec]) return core.resolve(importMap.imports[spec]);
      for (const k in importMap.imports) {
        if (k.endsWith("/") && spec.startsWith(k)) return core.resolve(importMap.imports[k] + spec.slice(k.length));
      }
      return null;
    }
    try { return new URL(spec, base || core.baseUrl()).href; } catch { return null; }
  }
  async function rewriteModuleImports(code, base, chain) {
    chain = chain || new Set();
    let edits;
    try { edits = findModuleSources(code); } catch { edits = []; }
    if (!edits.length) return code;
    const resolved = await Promise.all(edits.map(async (e) => {
      const target = resolveSpecifier(e.value, base);
      if (!target) return null;
      if (/^(blob:|data:)/i.test(target)) return { start: e.start, end: e.end, url: target };
      if (!/^https?:/i.test(target)) return null;
      if (chain.has(target)) return null;
      try { return { start: e.start, end: e.end, url: await loadModuleBlob(target, chain) }; } catch { return null; }
    }));
    const live = resolved.filter(Boolean).sort((a, b) => b.start - a.start);
    for (const r of live) code = code.slice(0, r.start) + JSON.stringify(r.url) + code.slice(r.end);
    return code;
  }
  function loadModuleBlob(abs, chain) {
    if (moduleBlobs.has(abs)) return moduleBlobs.get(abs);
    const promise = (async () => {
      const res = await bridge.request(abs, { dest: "script" });
      if (!res || res.status === 0 || res.status >= 400) throw new Error("HTTP " + (res ? res.status : 0));
      let src = core.rewrite(new TextDecoder().decode(new Uint8Array(res.body || new ArrayBuffer(0))), { module: true, baseUrl: abs });
      const next = new Set(chain); next.add(abs);
      src = await rewriteModuleImports(src, abs, next);
      return win.URL.createObjectURL(new win.Blob([src], { type: "text/javascript" }));
    })();
    moduleBlobs.set(abs, promise);
    promise.catch(() => { if (moduleBlobs.get(abs) === promise) moduleBlobs.delete(abs); });
    return promise;
  }
  core.moduleBlobFor = loadModuleBlob;
  core.rewriteModuleImports = rewriteModuleImports;
  core.importModule = async (spec, base) => {
    const abs = resolveSpecifier(spec, base || core.baseUrl()) || core.resolve(spec);
    const url = await loadModuleBlob(abs);
    return win.import ? win.import(url) : import(url);
  };

  core.openWindow = (u) => { if (u) core.navigate(core.resolve(String(u))); return core.sf.window; };

  core.makeHistory = () => {
    const push = (state, _title, url, replace) => {
      let abs = currentUrlVal;
      if (url != null && String(url) !== "") {
        const raw = String(url);
        if (/^blob:/i.test(raw)) return;
        const resolved = core.resolve(raw);
        try {
          const uNew = new URL(resolved);
          if (uNew.protocol !== "http:" && uNew.protocol !== "https:") return;
          if (/^https?:/i.test(currentUrlVal)) {
            const uCur = new URL(currentUrlVal);
            if (uNew.origin !== uCur.origin) return;
          }
          abs = uNew.href;
        } catch { return; }
      }
      setUrl(abs, replace, state, currentDocId);
      notify();
    };
    return {
      get length() { return Math.max(1, historyStack.length); },
      get state() { return historyIdx >= 0 && historyStack[historyIdx] ? historyStack[historyIdx].state : null; },
      get scrollRestoration() { try { return win.history.scrollRestoration; } catch { return "auto"; } },
      set scrollRestoration(v) { try { win.history.scrollRestoration = v; } catch {} },
      pushState: (s, t, u) => push(s, t, u, false),
      replaceState: (s, t, u) => push(s, t, u, true),
      back: () => core.go(-1),
      forward: () => core.go(1),
      go: (n) => core.go(n || 0),
    };
  };

  function setUrl(u, replace, state, docId) {
    if (historyIdx >= 0) lastUrlVal = currentUrlVal;
    currentUrlVal = u;
    const entry = { url: u, state: state !== undefined ? state : null, docId: docId != null ? docId : currentDocId };
    if (replace && historyIdx >= 0) historyStack[historyIdx] = entry;
    else { historyStack.splice(historyIdx + 1); historyStack.push(entry); historyIdx = historyStack.length - 1; }
  }
  core.go = (n) => {
    if (!n) {
      if (core.isTop && !cfg.emulateServiceWorker) { flushCookiesNow(); win.parent.postMessage({ __swf: secret, kind: "full-nav", url: currentUrlVal, referrer: lastUrlVal, replace: true }, "*"); }
      else render(currentUrlVal, { replace: true });
      return;
    }
    const i = historyIdx + n;
    if (i < 0 || i >= historyStack.length) {
      if (core.isTop) { flushCookiesNow(); win.parent.postMessage({ __swf: secret, kind: "host-history", delta: n < 0 ? -1 : 1 }, "*"); }
      return;
    }
    const target = historyStack[i];
    historyIdx = i;
    if (target.docId === currentDocId) {
      const prevUrl = currentUrlVal;
      currentUrlVal = target.url;
      notify();
      try {
        const ev = typeof win.PopStateEvent === "function"
          ? new win.PopStateEvent("popstate", { state: target.state })
          : Object.assign(new win.Event("popstate"), { state: target.state });
        win.dispatchEvent(ev);
      } catch {}
      try {
        const u1 = new URL(prevUrl), u2 = new URL(target.url);
        if (u1.origin === u2.origin && u1.pathname === u2.pathname && u1.search === u2.search && u1.hash !== u2.hash) {
          const hev = typeof win.HashChangeEvent === "function"
            ? new win.HashChangeEvent("hashchange", { oldURL: prevUrl, newURL: target.url })
            : new win.Event("hashchange");
          win.dispatchEvent(hev);
        }
      } catch {}
      return;
    }
    render(target.url, { back: true });
  };

  function notify() {
    try { win.parent.postMessage({ __swf: secret, kind: "navigated", url: currentUrlVal, title: win.document.title }, "*"); } catch {}
  }

  core.navigate = (url, opts = {}) => {
    const rawStr = String(url);
    const abs = opts.initial ? rawStr : core.resolve(rawStr);
    const method = String(opts.method || "GET").toUpperCase();
    if (!opts.initial && !opts.reload && !opts.back && method === "GET") {
      try {
        const u1 = new URL(currentUrlVal), u2 = new URL(abs);
        if ((rawStr.includes("#") || u2.hash) && u1.origin === u2.origin && u1.pathname === u2.pathname && u1.search === u2.search) {
          const prev = currentUrlVal;
          setUrl(abs, Boolean(opts.replace), null, currentDocId);
          if (u2.hash && u2.hash.length > 1) {
            try {
              const id = decodeURIComponent(u2.hash.slice(1));
              const t = win.document.getElementById(id) || win.document.querySelector('[name="' + id.replace(/"/g, '\\"') + '"]');
              if (t && t.scrollIntoView) t.scrollIntoView();
            } catch {}
          }
          notify();
          if (prev !== abs && u1.hash !== u2.hash) {
            try { win.dispatchEvent(new win.HashChangeEvent("hashchange", { oldURL: prev, newURL: abs })); }
            catch { try { win.dispatchEvent(new win.Event("hashchange")); } catch {} }
          }
          return;
        }
      } catch {}
    }
    if (core.isTop && !opts.initial && !opts.back && method === "GET" && /^https?:/i.test(abs)) {
      let keepForSw = false;
      if (cfg.emulateServiceWorker) {
        try { keepForSw = new URL(currentUrlVal).origin === new URL(abs).origin; } catch {}
      }
      if (!keepForSw) {
        flushCookiesNow();
        win.parent.postMessage({ __swf: secret, kind: "full-nav", url: abs, referrer: currentUrlVal, replace: Boolean(opts.replace) }, "*");
        return;
      }
    }
    return render(abs, opts);
  };

  function htmlEsc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  function errorPage(url, opts) {
    opts = opts || {};
    const status = opts.status || 0;
    const raw = String(opts.message || "").trim();
    let glyph = "⚠\uFE0F", heading, detail;
    if (status === 404) { glyph = "🔍"; heading = "Page not found"; detail = "The server couldn't find this page (404)."; }
    else if (status === 401 || status === 403) { glyph = "⛔"; heading = "Access blocked"; detail = "The site refused this request (" + status + "). It may be blocking the transport's exit IP — a cleaner exit could get through."; }
    else if (status === 429) { glyph = "⏳"; heading = "Rate limited"; detail = "The site is rate-limiting requests (429). Give it a moment and retry."; }
    else if (status >= 500 && status < 600) { glyph = "🛠\uFE0F"; heading = "Server error"; detail = "The site returned an error (" + status + (opts.statusText ? " " + opts.statusText : "") + ")."; }
    else if (status >= 400) { glyph = "⛔"; heading = "Request failed"; detail = "The site returned " + status + (opts.statusText ? " " + opts.statusText : "") + "."; }
    else { glyph = "🌐"; heading = "Couldn't reach this page"; detail = /fetch failed|connect|hyper|refused|closed|reset|timed out|timeout|network|wisp|socket/i.test(raw) ? "The site couldn't be reached through the proxy — it may be down, blocking the exit, or the connection dropped." : "Something went wrong loading this page."; }
    const htmlDoc =
      '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + htmlEsc(heading) + '</title><style>' +
      ':root{color-scheme:light dark}*{box-sizing:border-box}html,body{height:100%;margin:0}' +
      'body{display:flex;align-items:center;justify-content:center;min-height:100%;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1115;color:#e8eaed;padding:24px}' +
      '@media(prefers-color-scheme:light){body{background:#f6f7f9;color:#1a1c20}}' +
      '.card{max-width:520px;width:100%;text-align:center}.glyph{font-size:52px;line-height:1;margin-bottom:14px}' +
      'h1{font-size:22px;margin:0 0 8px;font-weight:650}p{margin:0 0 18px;color:#9aa0aa}@media(prefers-color-scheme:light){p{color:#5a6069}}' +
      '.url{display:inline-block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(127,127,127,.15);padding:6px 10px;border-radius:7px;margin-bottom:20px;vertical-align:bottom}' +
      '.btns{display:flex;gap:10px;justify-content:center}button{font:14px inherit;border:0;border-radius:8px;padding:9px 18px;cursor:pointer;background:#2a6ff0;color:#fff}' +
      'button.sec{background:rgba(127,127,127,.2);color:inherit}button:hover{filter:brightness(1.08)}' +
      '.brand{margin-top:26px;font-size:11px;letter-spacing:1px;color:#6b7280;text-transform:uppercase}.detail{font:11px ui-monospace,monospace;color:#6b7280;margin-top:14px;word-break:break-word}' +
      '</style></head><body><div class="card"><div class="glyph">' + glyph + '</div><h1>' + htmlEsc(heading) + '</h1><p>' + htmlEsc(detail) + '</p>' +
      '<div class="url">' + htmlEsc(url) + '</div><div class="btns"><button id="swf-retry">Retry</button><button class="sec" id="swf-back">Go back</button></div>' +
      (raw && !status ? '<div class="detail">' + htmlEsc(raw.slice(0, 200)) + '</div>' : '') +
      '<div class="brand">swfree</div></div></body>';
    docBase = null;
    try {
      if (core.dom) core.dom.resetFouc();
      win.document.documentElement.innerHTML = htmlDoc;
      const r = win.document.getElementById("swf-retry");
      if (r) r.addEventListener("click", () => core.navigate(url, { replace: true }));
      const b = win.document.getElementById("swf-back");
      if (b) b.addEventListener("click", () => core.go(-1));
    } catch {}
  }

  async function render(url, opts) {
    const nav = ++navSeq;
    if (metaRefreshTimer) { win.clearTimeout(metaRefreshTimer); metaRefreshTimer = null; }
    const abs = opts.initial ? url : core.resolve(url);
    const isSrcdoc = Boolean(opts.initial && typeof cfg.srcdoc === "string");
    if (!isSrcdoc && (!abs || abs === "about:blank" || /^about:/i.test(abs))) {
      committedNav = nav;
      docBase = null;
      const blankUrl = abs || "about:blank";
      const nextDocId = ++docIdSeq;
      currentDocId = nextDocId;
      docReadyState = "loading";
      if (!opts.back) setUrl(blankUrl, opts.replace, null, nextDocId);
      else { currentUrlVal = blankUrl; if (historyIdx >= 0 && historyStack[historyIdx]) { historyStack[historyIdx].url = blankUrl; historyStack[historyIdx].docId = nextDocId; } }
      try {
        const parsed = rewriteHtmlDoc("<!DOCTYPE html><html><head></head><body></body></html>", core);
        core.setImportMap(parsed.importmap);
        if (core.dom) core.dom.resetFouc();
        const root = win.document.importNode(parsed.doc.documentElement, true);
        win.document.replaceChild(root, win.document.documentElement);
        core.processTree(win.document.documentElement);
        if (core.dom) core.dom.revealWhenStyled();
        setReadyState("interactive");
        win.document.dispatchEvent(new win.Event("DOMContentLoaded", { bubbles: true }));
        setReadyState("complete");
        win.dispatchEvent(new win.Event("load"));
      } catch {}
      notify();
      return;
    }
    let html;
    let nextDocId;
    if (isSrcdoc) {
      html = cfg.srcdoc;
      cfg.srcdoc = null;
      committedNav = nav;
      docBase = null;
      const finalUrl = abs || "about:blank";
      nextDocId = ++docIdSeq;
      currentDocId = nextDocId;
      if (!opts.back) setUrl(finalUrl, opts.replace, null, nextDocId);
      else { currentUrlVal = finalUrl; if (historyIdx >= 0 && historyStack[historyIdx]) { historyStack[historyIdx].url = finalUrl; historyStack[historyIdx].docId = nextDocId; } }
    } else {
      let headers = [];
      let body = null;
      if (opts.method === "POST") {
        const encoded = opts.body != null ? await core.encodeBody(opts.body) : {};
        const ct = encoded.type || opts.contentType;
        if (ct) headers.push(["content-type", ct]);
        body = encoded.buffer || null;
      }
      let res;
      try { res = await bridge.request(abs, { method: opts.method || "GET", headers, body }); }
      catch (e) {
        if (nav !== navSeq) return;
        committedNav = nav;
        const errDocId = ++docIdSeq;
        currentDocId = errDocId;
        docReadyState = "complete";
        if (!opts.back) setUrl(abs, opts.replace, null, errDocId);
        errorPage(abs, { message: String(e && e.message || e) });
        notify();
        return;
      }
      if (nav !== navSeq) return;
      committedNav = nav;
      docBase = null;
      const finalUrl = (res && res.url) || abs;
      nextDocId = ++docIdSeq;
      currentDocId = nextDocId;
      if (!opts.back) setUrl(finalUrl, opts.replace, null, nextDocId);
      else { currentUrlVal = finalUrl; if (historyIdx >= 0 && historyStack[historyIdx]) { historyStack[historyIdx].url = finalUrl; historyStack[historyIdx].docId = nextDocId; } }
      const bytes = new Uint8Array(res.body || new ArrayBuffer(0));
      const type = ctype(res.headers);
      if (res.status >= 400 && bytes.length < 512 && !(type && /text\/html|application\/xhtml/i.test(type) && bytes.length > 0)) {
        docReadyState = "complete";
        errorPage(finalUrl, { status: res.status, statusText: res.statusText });
        notify();
        return;
      }
      if (type && !/text\/html|application\/xhtml/i.test(type)) {
        docReadyState = "complete";
        const b = win.URL.createObjectURL(new win.Blob([bytes], { type }));
        win.location.replace(b);
        return;
      }
      html = decodeHtml(bytes, type);
    }
    const { doc, scripts, importmap, metaRefresh } = rewriteHtmlDoc(html, core);
    docReadyState = "loading";
    core.setImportMap(importmap);
    if (core.dom) core.dom.resetFouc();
    const newRoot = win.document.importNode(doc.documentElement, true);
    win.document.replaceChild(newRoot, win.document.documentElement);
    core.processTree(win.document.documentElement);
    if (core.dom) { core.dom.holdScripts(); core.dom.revealWhenStyled(); }
    if (metaRefresh) {
      metaRefreshTimer = win.setTimeout(() => {
        metaRefreshTimer = null;
        if (currentDocId !== nextDocId) return;
        if (metaRefresh.url) core.navigate(metaRefresh.url, { replace: metaRefresh.delayMs <= 1000 });
        else core.navigate(currentUrlVal, { replace: true });
      }, metaRefresh.delayMs);
    }

    for (const s of scripts) {
      if (s.external && s.src) {
        if (s.module) s._modPrefetch = core.moduleBlobFor(core.resolve(s.src)).catch(() => null);
        else s._prefetch = bridge.request(s.src, { dest: "script" }).catch(() => null);
      }
    }

    const deferred = [];
    const asyncTasks = [];
    for (const s of scripts) {
      if (s.async && s.external) asyncTasks.push(runScript(s, nav));
      else if (s.module || (s.defer && s.external)) deferred.push(s);
      else {
        await runScript(s, nav);
        if (committedNav !== nav) return;
      }
    }
    for (const s of deferred) {
      await runScript(s, nav);
      if (committedNav !== nav) return;
    }

    notify();
    if (core.dom) core.dom.releaseScripts();
    setReadyState("interactive");
    win.document.dispatchEvent(new win.Event("DOMContentLoaded", { bubbles: true }));
    if (asyncTasks.length) {
      await Promise.race([Promise.allSettled(asyncTasks), new Promise((r) => win.setTimeout(r, 5000))]);
      if (committedNav !== nav) return;
    }
    setReadyState("complete");
    win.dispatchEvent(new win.Event("load"));
  }

  function findPlaceholder(sid) {
    if (!sid) return null;
    try { return win.document.querySelector('script[data-swf-sid="' + sid + '"]'); } catch { return null; }
  }

  function copyScriptAttrs(fromEl, toEl) {
    if (!fromEl || !fromEl.attributes) return;
    for (const attr of Array.from(fromEl.attributes)) {
      const n = attr.name.toLowerCase();
      if (n === "src" || n === "integrity" || n === "nonce" || n === "crossorigin" || n.startsWith("data-swf-")) continue;
      try { toEl.setAttribute(attr.name, attr.value); } catch {}
    }
  }

  function execModule(s, url) {
    return new Promise((resolve) => {
      const ph = findPlaceholder(s && s.sid);
      const el = win.document.createElement("script");
      copyScriptAttrs(ph, el);
      el.type = "module";
      if (core.dom && core.dom.mark) core.dom.mark(el, "__swfDone", 1);
      const timer = win.setTimeout(resolve, 10000);
      const finish = () => { win.clearTimeout(timer); resolve(); };
      el.addEventListener("load", finish, { once: true });
      el.addEventListener("error", finish, { once: true });
      el.src = url;
      if (s && s.external && s.src && core.dom && core.dom.mark) {
        const abs = core.resolve(s.src);
        core.dom.mark(el, "__swfRealUrl", abs);
        core.dom.mark(el, "__swfRawUrl", s.rawSrc || abs);
      }
      if (ph && ph.parentNode && ph.isConnected) ph.parentNode.replaceChild(el, ph);
      else (win.document.head || win.document.documentElement).appendChild(el);
    });
  }

  function execScript(s, rewritten) {
    const ph = findPlaceholder(s && s.sid);
    const el = win.document.createElement("script");
    copyScriptAttrs(ph, el);
    if (core.dom && core.dom.mark) core.dom.mark(el, "__swfDone", 1);
    if (s.external && s.src) {
      const abs = core.resolve(s.src);
      const raw = s.rawSrc || abs;
      const code = rewritten + "\n//# sourceURL=" + abs;
      const blobUrl = win.URL.createObjectURL(new win.Blob([code], { type: "text/javascript" }));
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          win.clearTimeout(timer);
          try { win.URL.revokeObjectURL(blobUrl); } catch {}
          resolve();
        };
        const timer = win.setTimeout(finish, 10000);
        el.addEventListener("load", finish, { once: true });
        el.addEventListener("error", finish, { once: true });
        el.src = blobUrl;
        if (core.dom && core.dom.mark) {
          core.dom.mark(el, "__swfRealUrl", abs);
          core.dom.mark(el, "__swfRawUrl", raw);
        }
        if (ph && ph.parentNode && ph.isConnected) ph.parentNode.replaceChild(el, ph);
        else (win.document.head || win.document.documentElement).appendChild(el);
      });
    }
    el.textContent = rewritten;
    if (ph && ph.parentNode && ph.isConnected) ph.parentNode.replaceChild(el, ph);
    else (win.document.head || win.document.documentElement).appendChild(el);
    return Promise.resolve();
  }

  async function runScript(s, nav) {
    try {
      if (s.module) {
        let url;
        if (s.external && s.src) url = await (s._modPrefetch || core.moduleBlobFor(core.resolve(s.src)));
        else {
          const base = core.baseUrl();
          let src = await core.rewriteModuleImports(core.rewrite(s.text || "", { module: true, baseUrl: base }), base);
          url = win.URL.createObjectURL(new win.Blob([src], { type: "text/javascript" }));
        }
        if (nav != null && committedNav !== nav) return;
        if (url) await execModule(s, url);
        return;
      }
      let src = s.text;
      if (s.external && s.src) {
        const res = await (s._prefetch || bridge.request(s.src, { dest: "script" }));
        if (!res || res.status >= 400) return;
        src = new TextDecoder().decode(new Uint8Array(res.body || new ArrayBuffer(0)));
      }
      if (nav != null && committedNav !== nav) return;
      const rewritten = core.rewrite(src);
      await execScript(s, rewritten);
    } catch (e) {}
  }

  function esc(v) {
    return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  }
  function getInlineRuntimeSrc() {
    if (runtimeSrcCache) return runtimeSrcCache;
    if (runtimeUrl && RealXHR) {
      try {
        const xhr = new RealXHR();
        xhr.open("GET", runtimeUrl, false);
        xhr.send();
        if (xhr.responseText) runtimeSrcCache = xhr.responseText;
      } catch {}
    }
    return runtimeSrcCache;
  }
  function bootstrapHtml(start, nested, srcdocHtml, opaque) {
    const b = { secret, start, isTop: false, nested: !!nested, depth: (cfg.depth || 0) + 1, emulateServiceWorker: !!cfg.emulateServiceWorker };
    if (!opaque) {
      const pb = core.baseUrl();
      if (pb && /^https?:/i.test(pb)) b.parentBase = pb;
    }
    if (typeof srcdocHtml === "string") b.srcdoc = srcdocHtml;
    if (runtimeUrl && !opaque) {
      b.runtimeUrl = runtimeUrl;
      return "<!doctype html><html><head><meta charset=utf-8><script>window.__swfBoot=" + esc(b) +
        ";</scr" + "ipt><script src=" + esc(runtimeUrl) + "></scr" + "ipt></head><body></body></html>";
    }
    return "<!doctype html><html><head><meta charset=utf-8><script>window.__swfBoot=" + esc(b) +
      ";window.__swfRuntimeSrc=" + esc(getInlineRuntimeSrc()) + ";(0,eval)(window.__swfRuntimeSrc);</scr" + "ipt></head><body></body></html>";
  }
  core.bootUrlFor = (abs, nested, opaque) => win.URL.createObjectURL(new win.Blob([bootstrapHtml(abs, !!nested, undefined, !!opaque)], { type: "text/html" }));
  core.bootSrcdoc = (html, opaque) => bootstrapHtml(currentUrlVal, true, String(html), !!opaque);
  core.injectChild = (iframe, opaque) => { try { const h = bootstrapHtml("about:blank", true, undefined, !!opaque); if (core.dom && core.dom.setRawSrcdoc) core.dom.setRawSrcdoc(iframe, h); else iframe.srcdoc = h; } catch {} };

  const native = installNativeHide(core);
  core.native = native;

  installShims(core);

  try {
    win.Object.defineProperty(win, "__$swf", { value: core.sf, enumerable: false, configurable: true, writable: false });
    win.Object.defineProperty(win, "fetch", { value: core.sf.fetch, configurable: true, writable: true });
    if (core.sf.Request) win.Request = core.sf.Request;
    win.XMLHttpRequest = core.sf.XMLHttpRequest;
    win.WebSocket = core.sf.WebSocket;
    win.EventSource = core.sf.EventSource;
    win.Worker = core.sf.Worker;
    if (core.sf.SharedWorker) win.SharedWorker = core.sf.SharedWorker;
  } catch {}

  try {
    win.Object.defineProperty(win.document, "cookie", {
      configurable: true,
      get() { return core.getCookie(); },
      set(v) { core.setCookie(String(v)); },
    });
  } catch {}
  try {
    win.Object.defineProperty(win.document, "domain", {
      configurable: true,
      get() { try { return new win.URL(core.currentUrl()).hostname; } catch { return ""; } },
      set() {},
    });
  } catch {}
  try {
    win.Object.defineProperty(win.document, "referrer", { configurable: true, get() { return core.referrer(); } });
  } catch {}
  try {
    win.Object.defineProperty(win.document, "location", {
      configurable: true,
      get() { return core.sf.location; },
      set(v) { core.navigate(String(v)); },
    });
  } catch {}
  try { win.Object.defineProperty(win.document, "baseURI", { configurable: true, get() { return core.baseUrl(); } }); } catch {}
  for (const k of ["URL", "documentURI"]) {
    try { win.Object.defineProperty(win.document, k, { configurable: true, get() { return core.currentUrl(); } }); } catch {}
  }
  try {
    const docProto = win.Document && win.Document.prototype;
    const dvOrig = docProto && win.Object.getOwnPropertyDescriptor(docProto, "defaultView");
    if (dvOrig && dvOrig.get) {
      win.Object.defineProperty(docProto, "defaultView", {
        configurable: true,
        enumerable: dvOrig.enumerable,
        get: native.label(function () { return this === win.document ? core.sf.window : dvOrig.get.call(this); }, "get defaultView"),
      });
    }
    const rsOrig = docProto && win.Object.getOwnPropertyDescriptor(docProto, "readyState");
    if (rsOrig && rsOrig.get) {
      win.Object.defineProperty(docProto, "readyState", {
        configurable: true,
        enumerable: rsOrig.enumerable,
        get: native.label(function () { return this === win.document ? docReadyState : rsOrig.get.call(this); }, "get readyState"),
      });
    }
  } catch {}

  const virtualHistory = core.sf.history;
  core.patchHistory = (targetWin) => {
    try {
      if (!virtualHistory || !targetWin || !targetWin.History || !targetWin.History.prototype) return false;
      const hp = targetWin.History.prototype;
      hp.pushState = native.label(function pushState(s, t, u) { return virtualHistory.pushState(s, t, u); }, "pushState");
      hp.replaceState = native.label(function replaceState(s, t, u) { return virtualHistory.replaceState(s, t, u); }, "replaceState");
      hp.back = native.label(function back() { return virtualHistory.back(); }, "back");
      hp.forward = native.label(function forward() { return virtualHistory.forward(); }, "forward");
      hp.go = native.label(function go(n) { return virtualHistory.go(n); }, "go");
      win.Object.defineProperty(hp, "state", { configurable: true, enumerable: true, get: native.label(function () { return virtualHistory.state; }, "get state") });
      win.Object.defineProperty(hp, "length", { configurable: true, enumerable: true, get: native.label(function () { return virtualHistory.length; }, "get length") });
      return true;
    } catch { return false; }
  };
  if (core.patchHistory(win)) core.sf.history = win.history;

  const dom = installDom(core);
  core.dom = dom;
  core.processTree = dom.processTree;
  try { native.hideLeaks(win); } catch {}
  try { native.normalizeStructure(); } catch {}

  try {
    if (win.CustomElementRegistry && win.CustomElementRegistry.prototype) {
      const realDefine = win.CustomElementRegistry.prototype.define;
      win.CustomElementRegistry.prototype.define = native.label(function define(name, ctor, opts) {
        if (this.get(name)) return;
        return realDefine.call(this, name, ctor, opts);
      }, "define");
    }
  } catch {}

  try {
    if (win.ServiceWorkerContainer) {
      if (cfg.emulateServiceWorker) {
        const swemu = installSwEmu(core);
        core.swemu = swemu;
        win.ServiceWorkerContainer.prototype.register = native.label(function register(scriptURL) { return swemu.register(scriptURL); }, "register");
        win.ServiceWorkerContainer.prototype.getRegistration = native.label(function getRegistration() { return Promise.resolve(swemu.registration || undefined); }, "getRegistration");
        win.ServiceWorkerContainer.prototype.getRegistrations = native.label(function getRegistrations() { return Promise.resolve(swemu.registration ? [swemu.registration] : []); }, "getRegistrations");
        try { win.Object.defineProperty(win.navigator.serviceWorker, "controller", { configurable: true, get() { return swemu.controller || null; } }); } catch {}
        try { win.Object.defineProperty(win.navigator.serviceWorker, "ready", { configurable: true, get() { return swemu.ready; } }); } catch {}
      } else {
        const stubReg = () => Promise.resolve({ installing: null, waiting: null, active: null, scope: core.currentUrl(), update() { return Promise.resolve(); }, unregister() { return Promise.resolve(true); }, addEventListener() {}, removeEventListener() {} });
        win.ServiceWorkerContainer.prototype.register = native.label(function register() { return stubReg(); }, "register");
        win.ServiceWorkerContainer.prototype.getRegistration = native.label(function getRegistration() { return Promise.resolve(undefined); }, "getRegistration");
        win.ServiceWorkerContainer.prototype.getRegistrations = native.label(function getRegistrations() { return Promise.resolve([]); }, "getRegistrations");
      }
    }
  } catch {}

  let writeChain = Promise.resolve();
  let writeChainNav = 0;
  let writeChainPending = 0;
  function swfWrite() {
    const html = Array.prototype.join.call(arguments, "");
    if (!html) return;
    try {
      const nav = committedNav;
      if (writeChainNav !== nav) {
        writeChainNav = nav;
        writeChain = Promise.resolve();
        writeChainPending = 0;
      }
      const parsed = rewriteHtmlDoc("<body>" + html + "</body>", core);
      if (parsed.importmap) core.setImportMap(parsed.importmap);
      const body = win.document.body || win.document.documentElement;
      const src = parsed.doc.body || parsed.doc.documentElement;
      const nodes = Array.from(src.childNodes);
      for (const child of nodes) {
        const imported = win.document.importNode(child, true);
        body.appendChild(imported);
        if (imported.nodeType === 1) core.processTree(imported);
      }
      if (!parsed.scripts.length) return;
      for (const s of parsed.scripts) {
        if (s.external && s.src) {
          if (s.module) s._modPrefetch = core.moduleBlobFor(core.resolve(s.src)).catch(() => null);
          else s._prefetch = bridge.request(s.src, { dest: "script" }).catch(() => null);
        }
      }
      const ordered = [];
      for (const s of parsed.scripts) {
        if (s.async && s.external) runScript(s, nav);
        else ordered.push(s);
      }
      let i = 0;
      while (writeChainPending === 0 && i < ordered.length && !ordered[i].external && !ordered[i].module) {
        if (committedNav !== nav) return;
        const s = ordered[i++];
        try { execScript(s, core.rewrite(s.text)); } catch {}
      }
      const rest = i < ordered.length ? ordered.slice(i) : [];
      if (rest.length) {
        writeChainPending++;
        writeChain = writeChain.then(async () => {
          for (const s of rest) {
            if (committedNav !== nav) return;
            await runScript(s, nav);
          }
        }).catch(() => {}).finally(() => {
          if (writeChainNav === nav && writeChainPending > 0) writeChainPending--;
        });
      }
    } catch {}
  }
  try {
    win.document.write = native.label(swfWrite, "write");
    win.document.writeln = native.label(function writeln() { swfWrite(Array.prototype.join.call(arguments, "") + "\n"); }, "writeln");
  } catch {}

  const childWs = new Map();
  realAEL("message", (e) => {
    const d = e.data;
    if (!d || d.__swf !== secret) return;
    if (d.kind === "cmd") {
      if (d.cmd === "navigate") core.navigate(d.url, {});
      else if (d.cmd === "back") core.go(-1);
      else if (d.cmd === "forward") core.go(1);
      else if (d.cmd === "go") core.go(d.n || 0);
      else if (d.cmd === "reload") render(currentUrlVal, { replace: true });
      return;
    }
    if (e.source === win.parent) {
      if (d.kind === "ws-event" && childWs.has(d.id)) {
        const target = childWs.get(d.id);
        if (d.event === "close") childWs.delete(d.id);
        try { target.postMessage(d, "*", d.data instanceof ArrayBuffer ? [d.data] : []); }
        catch { childWs.delete(d.id); }
      }
      return;
    }
    if (d.kind === "request") {
      bridge.request(d.url, { method: d.method, headers: d.headers, body: d.body, redirect: "manual" }).then(
        (res) => e.source.postMessage({ __swf: secret, kind: "response", id: d.id, status: res.status, statusText: res.statusText, headers: res.headers, body: res.body }, "*", res.body instanceof ArrayBuffer ? [res.body] : []),
        (err) => e.source.postMessage({ __swf: secret, kind: "error", id: d.id, message: String(err) }, "*")
      );
    } else if (d.kind === "stream-request" && e.ports && e.ports[0]) {
      const transfer = [e.ports[0]];
      if (d.body instanceof ArrayBuffer) transfer.push(d.body);
      win.parent.postMessage(d, "*", transfer);
    } else if (d.kind === "abort") {
      win.parent.postMessage(d, "*");
    } else if (d.kind === "ws-open") {
      childWs.set(d.id, e.source);
      win.parent.postMessage(d, "*");
    } else if (d.kind === "ws-send") {
      win.parent.postMessage(d, "*", d.data instanceof ArrayBuffer ? [d.data] : []);
    } else if (d.kind === "ws-close") {
      win.parent.postMessage(d, "*");
    }
  });

  render(currentUrlVal, { initial: true });
  return core;
}
