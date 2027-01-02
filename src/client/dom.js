import { forEachCssUrl, replaceCssUrls } from "../rewrite/css-urls.js";

function ctype(headers, fallback) {
  for (const [k, v] of headers || []) if (String(k).toLowerCase() === "content-type") return v;
  return fallback;
}

export function installDom(core) {
  const win = core.realWindow;
  const doc = win.document;

  let pending = 0, scriptsPending = 0, revealed = false, quietTimer = null, hardTimer = null;
  const QUIET = 300, HARD = 10000, SHEET_TIMEOUT = 8000;
  const raf = win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : (fn) => win.setTimeout(fn, 16);
  const createdBlobs = [];
  const assetCache = new Map();
  const cssCache = new Map();
  const seenFontFaces = new Set();
  let docGen = 0;
  function mark(el, key, val) {
    try { win.Object.defineProperty(el, key, { value: val, writable: true, configurable: true, enumerable: false }); }
    catch { el[key] = val; }
  }
  function makeBlobUrl(parts, type) {
    const u = win.URL.createObjectURL(new win.Blob(parts, { type }));
    createdBlobs.push(u);
    return u;
  }
  function revokeBlobs() {
    while (createdBlobs.length) {
      try { win.URL.revokeObjectURL(createdBlobs.pop()); } catch {}
    }
    assetCache.clear();
    cssCache.clear();
    seenFontFaces.clear();
  }

  let fontQueue = [];
  let fontActive = 0;
  const FONT_CONC = 4;
  function drainFonts() {
    while (fontActive < FONT_CONC && fontQueue.length) {
      const fn = fontQueue.shift();
      fontActive++;
      Promise.resolve().then(fn).catch(() => {}).finally(() => {
        fontActive--;
        if (revealed && fontQueue.length) drainFonts();
      });
    }
  }
  function enqueueDeferred(fn) {
    const g = docGen;
    fontQueue.push(() => (g === docGen ? fn() : undefined));
    if (revealed) drainFonts();
  }
  function flushFonts() {
    drainFonts();
  }
  function reveal() { try { const s = win.document.getElementById("swf-fouc"); if (s && s.parentNode) s.parentNode.removeChild(s); } catch {} }
  function clearQuiet() { if (quietTimer) { win.clearTimeout(quietTimer); quietTimer = null; } }
  function doReveal() {
    if (revealed) return;
    revealed = true;
    clearQuiet();
    if (hardTimer) { win.clearTimeout(hardTimer); hardTimer = null; }
    raf(() => raf(() => reveal()));
    win.setTimeout(flushFonts, 250);
  }
  function hasContent() {
    try {
      const b = win.document.body;
      if (!b) return false;
      let n = 0;
      for (const el of b.querySelectorAll("*")) {
        const t = el.tagName;
        if (t !== "SCRIPT" && t !== "STYLE" && t !== "LINK" && t !== "TEMPLATE" && t !== "NOSCRIPT") { if (++n >= 8) return true; }
      }
      return false;
    } catch { return false; }
  }
  function blocked() { return pending > 0 || (scriptsPending > 0 && !hasContent()); }
  function tick() {
    if (revealed) return;
    clearQuiet();
    if (blocked()) return;
    quietTimer = win.setTimeout(() => {
      quietTimer = null;
      if (revealed) return;
      if (blocked()) { tick(); return; }
      doReveal();
    }, QUIET);
  }
  function styleDone() { if (pending > 0) pending--; tick(); }
  function trackSheet(el) {
    if (revealed) return;
    pending++;
    let settled = false;
    const done = () => { if (settled) return; settled = true; styleDone(); };
    try { el.addEventListener("load", done, { once: true }); el.addEventListener("error", done, { once: true }); } catch {}
    win.setTimeout(done, SHEET_TIMEOUT);
    return done;
  }
  let orderedScriptChain = Promise.resolve();
  const lazyTasks = new WeakMap();
  let lazyObserver = null;
  function getLazyObserver() {
    if (lazyObserver || typeof win.IntersectionObserver !== "function") return lazyObserver;
    lazyObserver = new win.IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        lazyObserver.unobserve(el);
        const slot = lazyTasks.get(el);
        if (slot) {
          lazyTasks.delete(el);
          for (const k of Object.keys(slot)) {
            const fn = slot[k];
            if (typeof fn === "function") fn();
          }
        }
      }
    }, { rootMargin: "350px 350px" });
    return lazyObserver;
  }
  function flushLazy(el) {
    const slot = lazyTasks.get(el);
    if (!slot) return;
    lazyTasks.delete(el);
    if (lazyObserver) { try { lazyObserver.unobserve(el); } catch {} }
    for (const k of Object.keys(slot)) {
      const fn = slot[k];
      if (typeof fn === "function") fn();
    }
  }
  function scheduleAssetLoad(el, run, slotKey = "src") {
    const isLazyImg = el && el.tagName === "IMG" && (realGetAttribute.call(el, "loading") || "").toLowerCase() === "lazy";
    if (!isLazyImg || typeof win.IntersectionObserver !== "function") { run(); return; }
    const arm = () => {
      if (!el.isConnected) { run(); return; }
      const io = getLazyObserver();
      if (!io) { run(); return; }
      let slot = lazyTasks.get(el);
      if (!slot) { slot = {}; lazyTasks.set(el, slot); }
      slot[slotKey] = run;
      io.observe(el);
    };
    if (el.isConnected) arm();
    else win.queueMicrotask(arm);
  }
  function holdScripts() { scriptsPending++; }
  function releaseScripts() { if (scriptsPending > 0) scriptsPending--; tick(); }
  function resetFouc() { docGen++; pending = 0; scriptsPending = 0; revealed = false; fontQueue = []; orderedScriptChain = Promise.resolve(); if (lazyObserver) { try { lazyObserver.disconnect(); } catch {} lazyObserver = null; } clearQuiet(); if (hardTimer) { win.clearTimeout(hardTimer); hardTimer = null; } revokeBlobs(); }
  function revealWhenStyled() { if (hardTimer) win.clearTimeout(hardTimer); hardTimer = win.setTimeout(() => doReveal(), HARD); tick(); }

  const FETCH_LINK_RELS = new Set(["stylesheet", "icon", "apple-touch-icon", "mask-icon", "manifest"]);
  function linkFetchKind(el) {
    const tokens = (realGetAttribute.call(el, "rel") || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (tokens.includes("stylesheet")) return "css";
    for (const t of tokens) if (FETCH_LINK_RELS.has(t)) return "asset";
    return null;
  }

  function parseSrcset(srcsetStr) {
    const s = String(srcsetStr || "");
    const out = [];
    let i = 0;
    const len = s.length;
    while (i < len) {
      while (i < len && /[\s,]/.test(s[i])) i++;
      if (i >= len) break;
      let urlStart = i;
      while (i < len && !/\s/.test(s[i])) i++;
      let url = s.slice(urlStart, i);
      let desc = "";
      if (url.endsWith(",")) {
        url = url.replace(/,+$/, "");
      } else {
        while (i < len && /\s/.test(s[i])) i++;
        const descStart = i;
        let inParen = false;
        while (i < len) {
          const ch = s[i];
          if (ch === "(") inParen = true;
          else if (ch === ")") inParen = false;
          else if (ch === "," && !inParen) { i++; break; }
          i++;
        }
        desc = s.slice(descStart, i).replace(/,+$/, "").trim();
      }
      if (!url) continue;
      const wM = desc.match(/^(\d+(?:\.\d+)?)w$/i);
      const xM = desc.match(/^(\d+(?:\.\d+)?)x$/i);
      out.push({ url, w: wM ? Number(wM[1]) : 0, x: xM ? Number(xM[1]) : 0 });
    }
    return out;
  }

  function pickSrcsetCandidate(srcsetStr) {
    const parts = parseSrcset(srcsetStr);
    if (!parts.length) return null;
    const dpr = win.devicePixelRatio || 1;
    const targetW = Math.min(1920, (win.innerWidth || 1280) * dpr);
    const withW = parts.filter((c) => c.w > 0).sort((a, b) => a.w - b.w);
    if (withW.length) {
      return withW.find((c) => c.w >= targetW) || withW[withW.length - 1];
    }
    const withX = parts.filter((c) => c.x > 0).sort((a, b) => a.x - b.x);
    if (withX.length) {
      return withX.find((c) => c.x >= dpr) || withX[withX.length - 1];
    }
    return parts[0];
  }

  function applySrcsetBlob(el, rawSrcset, applyFn) {
    const rawStr = String(rawSrcset || "");
    mark(el, "__swfRealSrcset", rawStr);
    const picked = pickSrcsetCandidate(rawStr);
    if (!picked || !picked.url) { applyFn(""); return; }
    if (/^(data:|blob:)/i.test(picked.url)) { applyFn(rawStr); return; }
    const abs = core.resolve(picked.url);
    mark(el, "__swfPickedSrcset", abs);
    const suffix = picked.x > 0 && picked.x !== 1 ? " " + picked.x + "x" : "";
    scheduleAssetLoad(el, () => {
      if (el.__swfRealSrcset !== rawStr) return;
      blobFor(abs, false, false, null, "image").then((b) => {
        if (el.__swfRealSrcset === rawStr) applyFn(b + suffix);
      }).catch(() => {});
    }, "srcset");
  }

  function fireError(el) {
    try { el.dispatchEvent(new win.Event("error")); } catch {}
  }

  const RUNNABLE_SCRIPT_TYPES = new Set(["", "text/javascript", "application/javascript", "module", "text/ecmascript", "application/ecmascript", "text/jscript"]);

  function loadDynamicScript(el, abs, applyUrl, allowOrder = true) {
    win.queueMicrotask(() => {
      if (el.__swfRealUrl !== abs) return;
      if (el.noModule || realGetAttribute.call(el, "nomodule") != null) return;
      const typeLow = (el.type || realGetAttribute.call(el, "type") || "").toLowerCase().split(";")[0].trim();
      if (!RUNNABLE_SCRIPT_TYPES.has(typeLow)) return;
      const isMod = typeLow === "module";
      const fetchP = (isMod && core.moduleBlobFor)
        ? core.moduleBlobFor(abs)
        : blobFor(abs, false, true);
      if (!allowOrder || el.async) {
        fetchP.then((b) => { if (el.__swfRealUrl === abs) applyUrl(b); }).catch(() => { if (el.__swfRealUrl === abs) fireError(el); });
        return;
      }
      orderedScriptChain = orderedScriptChain.then(async () => {
        let b;
        try { b = await fetchP; } catch { if (el.__swfRealUrl === abs) fireError(el); return; }
        if (el.__swfRealUrl !== abs) return;
        await new Promise((resolve) => {
          let done = false;
          const finish = () => { if (done) return; done = true; win.clearTimeout(t); resolve(); };
          const t = win.setTimeout(finish, 8000);
          try {
            el.addEventListener("load", finish, { once: true });
            el.addEventListener("error", finish, { once: true });
          } catch {}
          try { applyUrl(b); } catch { finish(); }
          if (!el.isConnected) {
            win.setTimeout(() => { if (!el.isConnected) finish(); }, 250);
          }
        });
      }).catch(() => {});
    });
  }

  function loadDynamicLink(el, abs, applyUrl) {
    const start = (kind) => {
      if (el.__swfLinkStarted === abs + ":" + kind) return;
      mark(el, "__swfLinkStarted", abs + ":" + kind);
      if (kind === "css") {
        const done = trackSheet(el);
        blobFor(abs, true, false, (u) => { try { if (el.__swfRealUrl === abs) applyUrl(u); } catch {} })
          .then((b) => { if (el.__swfRealUrl === abs) applyUrl(b); })
          .catch(() => { if (done) done(); if (el.__swfRealUrl === abs) fireError(el); });
      } else if (kind === "asset") {
        const relToks = (realGetAttribute.call(el, "rel") || "").toLowerCase();
        const assetDest = relToks.includes("icon") ? "image" : "fetch";
        blobFor(abs, false, false, null, assetDest)
          .then((b) => { if (el.__swfRealUrl === abs) applyUrl(b); })
          .catch(() => { if (el.__swfRealUrl === abs) fireError(el); });
      }
    };
    const kindNow = linkFetchKind(el);
    if (kindNow) { start(kindNow); return; }
    win.queueMicrotask(() => {
      if (el.__swfRealUrl !== abs) return;
      const k = linkFetchKind(el);
      if (k) { start(k); return; }
      const relLow = (realGetAttribute.call(el, "rel") || "").toLowerCase().trim();
      const asLow = (realGetAttribute.call(el, "as") || "").toLowerCase().trim();
      if (relLow === "preload" && asLow === "style" && (realGetAttribute.call(el, "onload") || typeof el.onload === "function")) {
        try { el.dispatchEvent(new win.Event("load")); } catch {}
      }
    });
  }

  const relTo = (u, base) => { try { return new win.URL(u, base || core.baseUrl()).href; } catch { return String(u); } };

  function destForAsset(el, tag, attr) {
    if (tag === "img" || tag === "image" || tag === "use" || attr === "poster" || attr === "background") return "image";
    if (tag === "video") return "video";
    if (tag === "audio") return "audio";
    if (tag === "source") {
      const p = el && el.parentElement && el.parentElement.tagName && el.parentElement.tagName.toLowerCase();
      if (p === "video") return "video";
      if (p === "audio") return "audio";
      if (p === "picture") return "image";
    }
    return "fetch";
  }

  function isNoStore(headers) {
    for (const [k, v] of headers || []) {
      const lk = String(k).toLowerCase();
      if (lk === "cache-control" && /\b(?:no-store|no-cache|max-age\s*=\s*0)\b/i.test(String(v))) return true;
      if (lk === "pragma" && /\bno-cache\b/i.test(String(v))) return true;
    }
    return false;
  }

  function deferFontFace(body, baseUrl, skipQueue) {
    try {
      const famM = body.match(/font-family\s*:\s*(['"]?)([^;'"}]+)\1/i);
      if (!famM) return false;
      const family = famM[2].trim();
      const urls = [...body.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)(?:\s*format\(\s*(['"]?)([^'")]+)\3\s*\))?/gi)];
      const net = urls.filter((u) => !/^(data:|blob:|about:)/i.test(u[2]));
      if (!net.length) return false;
      if (skipQueue) return true;
      const pick = net.find((u) => /woff2/i.test((u[4] || "") + u[2])) || net[0];
      const abs = relTo(pick[2], baseUrl);
      const desc = {};
      const g = (re) => { const m = body.match(re); return m ? m[1].trim() : null; };
      const w = g(/font-weight\s*:\s*([^;}]+)/i); if (w) desc.weight = w;
      const st = g(/font-style\s*:\s*([^;}]+)/i); if (st) desc.style = st;
      const str = g(/font-stretch\s*:\s*([^;}]+)/i); if (str) desc.stretch = str;
      const ur = g(/unicode-range\s*:\s*([^;}]+)/i); if (ur) desc.unicodeRange = ur;
      const di = g(/font-display\s*:\s*([^;}]+)/i); if (di) desc.display = di;
      const sig = family + "\0" + abs + "\0" + (desc.weight || "") + "\0" + (desc.style || "") + "\0" + (desc.stretch || "") + "\0" + (desc.unicodeRange || "");
      if (seenFontFaces.has(sig)) return true;
      seenFontFaces.add(sig);
      enqueueDeferred(() => blobFor(abs, false, false, null, "font").then((blob) => {
        const ff = new win.FontFace(family.replace(/^['"]|['"]$/g, ""), "url(" + blob + ")", desc);
        return ff.load().then(() => { try { win.document.fonts.add(ff); } catch {} });
      }));
      return true;
    } catch { return false; }
  }

  async function blobifyCss(cssText, baseUrl, depth, fast, meta) {
    if (!cssText || (depth || 0) > 4) return cssText;
    const skip = /^(data:|blob:|about:|#)/i;
    const skipFonts = Boolean(meta && meta.skipFonts);
    if (win.FontFace && win.document.fonts) {
      cssText = cssText.replace(/@font-face\s*\{([^}]*)\}/gi, (block, body) => (deferFontFace(body, baseUrl, skipFonts) ? "" : block));
    }
    const imports = new Set();
    const absSet = new Set();
    forEachCssUrl(cssText, (raw, kind) => {
      if (skip.test(raw)) return;
      const abs = relTo(raw, baseUrl);
      if (kind === "import") { imports.add(abs); absSet.add(abs); }
      else if (fast) { if (meta) meta.deferredUrls = true; }
      else absSet.add(abs);
    });
    const map = {};
    await Promise.all([...absSet].map(async (abs) => {
      try {
        if (!imports.has(abs)) {
          map[abs] = await blobFor(abs, false, false, null, "image");
          return;
        }
        const res = await core.bridge.request(abs, { dest: "style" });
        if (!res || res.status === 0 || res.status >= 400) { map[abs] = null; return; }
        let bytes = new Uint8Array(res.body || new ArrayBuffer(0));
        const inner = await blobifyCss(new TextDecoder().decode(bytes), abs, (depth || 0) + 1, fast, meta);
        bytes = new TextEncoder().encode(inner);
        map[abs] = makeBlobUrl([bytes], "text/css");
      } catch { map[abs] = null; }
    }));
    return replaceCssUrls(cssText, (raw, kind) => {
      if (skip.test(raw)) return null;
      if (kind === "url" && fast) return "data:,";
      const b = map[relTo(raw, baseUrl)];
      return b || (kind === "import" ? "data:text/css," : "data:,");
    });
  }

  function blobFor(abs, asCss, asJs, onSwap, dest) {
    if (asCss) {
      let entryP = cssCache.get(abs);
      if (!entryP) {
        entryP = (async () => {
          const res = await core.bridge.request(abs, { dest: "style" });
          if (!res || res.status === 0 || res.status >= 400) throw new Error("HTTP " + (res ? res.status : 0));
          if (isNoStore(res.headers) && cssCache.get(abs) === entryP) cssCache.delete(abs);
          const text = new TextDecoder().decode(new Uint8Array(res.body || new ArrayBuffer(0)));
          const meta = { deferredUrls: false, skipFonts: false };
          const fastCss = await blobifyCss(text, abs, 0, true, meta);
          const fastUrl = makeBlobUrl([new TextEncoder().encode(fastCss)], "text/css");
          let fullPromise = null;
          if (meta.deferredUrls) {
            fullPromise = new Promise((resolve) => {
              enqueueDeferred(() => blobifyCss(text, abs, 0, false, { deferredUrls: false, skipFonts: true })
                .then((full) => resolve(makeBlobUrl([new TextEncoder().encode(full)], "text/css")))
                .catch(() => resolve(null)));
            });
          }
          return { fastUrl, fullPromise };
        })();
        cssCache.set(abs, entryP);
        entryP.catch(() => { if (cssCache.get(abs) === entryP) cssCache.delete(abs); });
      }
      return entryP.then((entry) => {
        if (onSwap && entry.fullPromise) {
          entry.fullPromise.then((u) => { if (u) { try { onSwap(u); } catch {} } });
        }
        return entry.fastUrl;
      });
    }
    const cacheKey = (asJs ? "js:" : "raw:") + abs;
    if (assetCache.has(cacheKey)) return assetCache.get(cacheKey);
    const reqDest = asJs ? "script" : (dest || "fetch");
    const p = (async () => {
      const res = await core.bridge.request(abs, { dest: reqDest });
      if (!res || res.status === 0 || res.status >= 400) throw new Error("HTTP " + (res ? res.status : 0));
      if (isNoStore(res.headers) && assetCache.get(cacheKey) === p) assetCache.delete(cacheKey);
      let bytes = new Uint8Array(res.body || new ArrayBuffer(0));
      let type = ctype(res.headers, asJs ? "text/javascript" : reqDest === "font" ? "font/woff2" : "application/octet-stream");
      if (asJs) { bytes = new TextEncoder().encode(core.rewrite(new TextDecoder().decode(bytes))); type = "text/javascript"; }
      return makeBlobUrl([bytes], type);
    })();
    assetCache.set(cacheKey, p);
    p.catch(() => { if (assetCache.get(cacheKey) === p) assetCache.delete(cacheKey); });
    return p;
  }

  async function processOne(el) {
    if (!el || el.nodeType !== 1 || el.__swfDone) return;
    const tag = el.tagName.toLowerCase();

    if (tag === "iframe") { mark(el, "__swfDone", 1); hookFrameEl(el); realRemoveAttribute.call(el, "data-swf-src"); return; }

    if (tag === "a" || tag === "area") {
      const h = realGetAttribute.call(el, "href");
      if (h && !/^(javascript:|blob:|data:|mailto:|tel:|#)/i.test(h)) el.setAttribute("href", h);
      return;
    }

    if (tag === "style") {
      if (!el.__swfCss && el.textContent && /url\(|@import/i.test(el.textContent)) {
        mark(el, "__swfCss", 1);
        blobifyCss(el.textContent, core.baseUrl(), 0).then((c) => { el.textContent = c; }).catch(() => {});
      }
      return;
    }

    if (el.getAttribute) {
      const sa = el.getAttribute("style");
      if (sa && !el.__swfStyle && /url\(/i.test(sa)) {
        mark(el, "__swfStyle", 1);
        blobifyCss(sa, core.baseUrl(), 0).then((s) => el.setAttribute("style", s)).catch(() => {});
      }
    }

    const srcset = realGetAttribute.call(el, "data-swf-srcset");
    const rawSrcsetAttr = srcset || ((tag === "img" || tag === "source") ? realGetAttribute.call(el, "srcset") : null);
    if (rawSrcsetAttr && !/^(data:|blob:)/i.test(rawSrcsetAttr.trim())) {
      const displaySrcset = realGetAttribute.call(el, "data-swf-raw-srcset") || rawSrcsetAttr;
      if (srcset) { realRemoveAttribute.call(el, "data-swf-srcset"); realRemoveAttribute.call(el, "data-swf-raw-srcset"); }
      else realRemoveAttribute.call(el, "srcset");
      applySrcsetBlob(el, displaySrcset, (b) => realSetAttribute.call(el, "srcset", b));
    }

    if (tag === "link") {
      const swfHref = realGetAttribute.call(el, "data-swf-href");
      const liveHref = swfHref ? null : realGetAttribute.call(el, "href");
      const rawHref = swfHref ? (realGetAttribute.call(el, "data-swf-raw-href") || swfHref) : liveHref;
      const href = swfHref || (liveHref && !/^(data:|blob:|about:|javascript:|mailto:|tel:|#)/i.test(liveHref) ? core.resolve(liveHref) : null);
      if (href) {
        mark(el, "__swfDone", 1);
        mark(el, "__swfRealUrl", href);
        mark(el, "__swfRawUrl", rawHref || href);
        if (swfHref) { realRemoveAttribute.call(el, "data-swf-href"); realRemoveAttribute.call(el, "data-swf-raw-href"); }
        else realRemoveAttribute.call(el, "href");
        loadDynamicLink(el, href, (b) => realSetAttribute.call(el, "href", b));
      }
      return;
    }

    if (tag === "form") return;

    const LIVE_URL_ATTRS = {
      src: SRC_TAGS,
      poster: new Set(["video"]),
      data: new Set(["object"]),
      background: new Set(["body", "table", "td"]),
      "xlink-href": new Set(["image", "use"]),
    };
    for (const attr of ["src", "poster", "data", "background", "xlink-href"]) {
      const realAttr = attr === "xlink-href" ? "xlink:href" : attr;
      const swfVal = realGetAttribute.call(el, "data-swf-" + attr);
      let v = swfVal;
      let rawV = swfVal ? (realGetAttribute.call(el, "data-swf-raw-" + attr) || swfVal) : null;
      if (!v && LIVE_URL_ATTRS[attr] && LIVE_URL_ATTRS[attr].has(tag)) {
        const live = realGetAttribute.call(el, realAttr);
        if (live && !/^(data:|blob:|about:|javascript:|mailto:|tel:|#)/i.test(live)) {
          rawV = live;
          v = core.resolve(live);
          realRemoveAttribute.call(el, realAttr);
        }
      }
      if (!v) continue;
      mark(el, "__swfDone", 1);
      if (swfVal) { realRemoveAttribute.call(el, "data-swf-" + attr); realRemoveAttribute.call(el, "data-swf-raw-" + attr); }
      if (attr === "src" || attr === "xlink-href") {
        mark(el, "__swfRealUrl", v);
        mark(el, "__swfRawUrl", rawV || v);
      }
      if (tag === "script" && attr === "src") {
        loadDynamicScript(el, v, (b) => realSetAttribute.call(el, realAttr, b), false);
      } else {
        const expected = (attr === "src" || attr === "xlink-href") ? v : null;
        const assetDest = destForAsset(el, tag, attr);
        scheduleAssetLoad(el, () => {
          if (expected && el.__swfRealUrl !== expected) return;
          blobFor(v, false, false, null, assetDest).then((b) => {
            if (!expected || el.__swfRealUrl === expected) realSetAttribute.call(el, realAttr, b);
          }).catch(() => {
            if (!expected || el.__swfRealUrl === expected) fireError(el);
          });
        }, attr);
      }
    }
  }

  function processTree(root) {
    processOne(root);
    if (root.querySelectorAll) for (const el of root.querySelectorAll("*")) processOne(el);
  }

  function submitForm(form, submitter) {
    const pick = (name) => (submitter && submitter.getAttribute("form" + name)) || form.getAttribute(name) || "";
    const method = pick("method").toUpperCase();
    if (method === "DIALOG") return false;
    const action = (submitter && submitter.getAttribute("data-swf-formaction")) || pick("action") || form.getAttribute("data-swf-action");
    const target = action ? core.resolve(action) : core.currentUrl();
    if (!/^https?:/i.test(target)) return false;
    const data = submitter ? new win.FormData(form, submitter) : new win.FormData(form);
    if (method === "POST" && pick("enctype").toLowerCase() === "multipart/form-data") {
      core.navigate(target, { method: "POST", body: data });
      return true;
    }
    const params = new win.URLSearchParams();
    for (const [k, v] of data.entries()) params.append(k, typeof v === "string" ? v : v.name);
    if (method === "POST") core.navigate(target, { method: "POST", body: params });
    else {
      const u = new URL(target);
      u.search = params.toString();
      core.navigate(u.href);
    }
    return true;
  }
  function handleSubmit(ev) {
    if (ev.defaultPrevented || !ev.target || ev.target.tagName !== "FORM") return;
    if (submitForm(ev.target, ev.submitter)) ev.preventDefault();
  }
  win.addEventListener("submit", handleSubmit);
  try {
    const realSubmit = win.HTMLFormElement.prototype.submit;
    win.HTMLFormElement.prototype.submit = core.native.label(function submit() {
      if (!submitForm(this, null)) realSubmit.call(this);
    }, "submit");
  } catch {}

  const SRCDOC_NEEDS_PROXY = /<script\b|<iframe\b|<form\b|\bon[a-z]+\s*=|\b(?:src|href|srcset|action|poster)\s*=|url\s*\(|@import\b/i;
  function isOpaqueSandbox(iframe) {
    const sb = realGetAttribute.call(iframe, "sandbox");
    return sb != null && !/\ballow-same-origin\b/i.test(sb);
  }
  function canRunSrcdocScripts(iframe) {
    if ((core.depth || 0) >= 4) return false;
    const sb = realGetAttribute.call(iframe, "sandbox");
    return sb == null || /\ballow-scripts\b/i.test(sb);
  }
  function needsSrcdocBoot(iframe, rawHtml) {
    const s = String(rawHtml == null ? "" : rawHtml);
    return Boolean(s && !s.includes("window.__swfBoot=") && canRunSrcdocScripts(iframe) && SRCDOC_NEEDS_PROXY.test(s));
  }
  function wrapSrcdoc(iframe, rawHtml) {
    const s = String(rawHtml == null ? "" : rawHtml);
    if (!needsSrcdocBoot(iframe, s)) return s;
    mark(iframe, "__swfRawSrcdoc", s);
    return core.bootSrcdoc(s, isOpaqueSandbox(iframe));
  }

  function ensureOpaqueBootstrap(iframe) {
    if (!isOpaqueSandbox(iframe)) return;
    if (iframe.__swfRawSrcdoc != null && canRunSrcdocScripts(iframe)) {
      const cur = realGetAttribute.call(iframe, "srcdoc") || "";
      if (cur.includes('"runtimeUrl":')) {
        realSetAttribute.call(iframe, "srcdoc", core.bootSrcdoc(iframe.__swfRawSrcdoc, true));
      }
      return;
    }
    if (iframe.__swfRealUrl && !iframe.__swfOpaqueSrc && canRunSrcdocScripts(iframe)) {
      mark(iframe, "__swfOpaqueSrc", 1);
      realSetAttribute.call(iframe, "src", core.bootUrlFor(iframe.__swfRealUrl, true, true));
    }
  }

  function hookFrameEl(iframe) {
    try {
      const swfSrcdoc = realGetAttribute.call(iframe, "data-swf-srcdoc");
      if (swfSrcdoc != null) {
        realRemoveAttribute.call(iframe, "data-swf-srcdoc");
        realSetAttribute.call(iframe, "srcdoc", wrapSrcdoc(iframe, swfSrcdoc));
        return;
      }
      const liveSrcdoc = realGetAttribute.call(iframe, "srcdoc");
      if (liveSrcdoc != null) {
        if (needsSrcdocBoot(iframe, liveSrcdoc)) {
          realSetAttribute.call(iframe, "srcdoc", wrapSrcdoc(iframe, liveSrcdoc));
        } else {
          ensureOpaqueBootstrap(iframe);
        }
        return;
      }
      if (iframe.__swfRealUrl) { ensureOpaqueBootstrap(iframe); return; }
      const swfSrc = realGetAttribute.call(iframe, "data-swf-src");
      if (swfSrc) {
        const raw = realGetAttribute.call(iframe, "data-swf-raw-src") || swfSrc;
        mark(iframe, "__swfRealUrl", swfSrc);
        mark(iframe, "__swfRawUrl", raw);
        realRemoveAttribute.call(iframe, "data-swf-raw-src");
        realSetAttribute.call(iframe, "src", core.bootUrlFor(swfSrc, true, isOpaqueSandbox(iframe)));
        return;
      }
      const liveSrc = realGetAttribute.call(iframe, "src");
      if (liveSrc) {
        if (!/^(data:|blob:|about:|javascript:)/i.test(liveSrc)) {
          const abs = core.resolve(liveSrc);
          mark(iframe, "__swfRealUrl", abs);
          mark(iframe, "__swfRawUrl", liveSrc);
          realSetAttribute.call(iframe, "src", core.bootUrlFor(abs, true, isOpaqueSandbox(iframe)));
        }
        return;
      }
      const sb = realGetAttribute.call(iframe, "sandbox");
      if ((core.depth || 0) >= 4 || (sb != null && !/\ballow-scripts\b/i.test(sb))) return;
      if (iframe.__swfTouched) return;
      try {
        const cw = cwOrigGet ? cwOrigGet.call(iframe) : iframe.contentWindow;
        if (cw && (cw.__swfRealmPatched || cw.__$swf)) return;
        const cd = cw && cw.document;
        if (cd && ((cd.body && cd.body.childNodes.length) || (cd.head && cd.head.childNodes.length))) {
          if (cw) patchSameOriginRealm(cw);
          return;
        }
      } catch {}
      core.injectChild(iframe, isOpaqueSandbox(iframe));
    } catch {}
  }

  function defineUrlProp(proto, prop, { js, css } = {}) {
    if (!proto) return;
    const d = win.Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    win.Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: d.enumerable,
      get: core.native.label(function () { return this.__swfRealUrl != null ? this.__swfRealUrl : d.get.call(this); }, "get " + prop),
      set: core.native.label(function (value) {
        const v = value == null ? "" : String(value);
        const tag = this.tagName && this.tagName.toLowerCase();
        if (!v || /^(data:|blob:|about:|javascript:|#)/i.test(v)) {
          mark(this, "__swfRealUrl", null);
          mark(this, "__swfRawUrl", null);
          if (tag === "iframe" && this.__swfRawSrcdoc == null) {
            const sd = realGetAttribute.call(this, "srcdoc");
            if (sd && sd.includes("window.__swfBoot=")) { try { realRemoveAttribute.call(this, "srcdoc"); } catch {} }
          }
          return d.set.call(this, value);
        }
        const abs = core.resolve(v);
        mark(this, "__swfRealUrl", abs);
        mark(this, "__swfRawUrl", v);
        if (tag === "iframe") {
          const op = isOpaqueSandbox(this);
          mark(this, "__swfRawSrcdoc", null);
          mark(this, "__swfOpaqueSrc", op ? 1 : 0);
          try { realRemoveAttribute.call(this, "srcdoc"); } catch {}
          d.set.call(this, core.bootUrlFor(abs, true, op));
          return;
        }
        if (js && tag === "script") { loadDynamicScript(this, abs, (b) => d.set.call(this, b)); return; }
        if (css && tag === "link") { loadDynamicLink(this, abs, (b) => d.set.call(this, b)); return; }
        const assetDest = destForAsset(this, tag, prop);
        scheduleAssetLoad(this, () => {
          if (this.__swfRealUrl !== abs) return;
          blobFor(abs, false, false, null, assetDest).then((b) => { if (this.__swfRealUrl === abs) d.set.call(this, b); }).catch(() => { if (this.__swfRealUrl === abs) fireError(this); });
        }, prop);
      }, "set " + prop),
    });
  }

  function defineSrcsetProp(proto) {
    if (!proto) return;
    const d = win.Object.getOwnPropertyDescriptor(proto, "srcset");
    if (!d || !d.set) return;
    win.Object.defineProperty(proto, "srcset", {
      configurable: true,
      enumerable: d.enumerable,
      get: core.native.label(function () { return this.__swfRealSrcset != null ? this.__swfRealSrcset : d.get.call(this); }, "get srcset"),
      set: core.native.label(function (value) {
        const v = value == null ? "" : String(value);
        if (!v || /^(data:|blob:)/i.test(v.trim())) { mark(this, "__swfRealSrcset", null); mark(this, "__swfPickedSrcset", null); return d.set.call(this, value); }
        applySrcsetBlob(this, v, (b) => d.set.call(this, b));
      }, "set srcset"),
    });
  }

  defineUrlProp(win.HTMLScriptElement && win.HTMLScriptElement.prototype, "src", { js: true });
  defineUrlProp(win.HTMLImageElement && win.HTMLImageElement.prototype, "src", {});
  defineUrlProp(win.HTMLMediaElement && win.HTMLMediaElement.prototype, "src", {});
  defineUrlProp(win.HTMLSourceElement && win.HTMLSourceElement.prototype, "src", {});
  function defineCurrentSrcProp(proto) {
    if (!proto) return;
    const d = win.Object.getOwnPropertyDescriptor(proto, "currentSrc");
    if (!d || !d.get) return;
    win.Object.defineProperty(proto, "currentSrc", {
      configurable: true,
      enumerable: d.enumerable,
      get: core.native.label(function () {
        const real = d.get.call(this);
        if (real && /^blob:/i.test(real)) {
          if (this.__swfPickedSrcset) return this.__swfPickedSrcset;
          if (this.tagName === "IMG" && this.parentElement && this.parentElement.tagName === "PICTURE") {
            for (const ch of this.parentElement.children) {
              if (ch.tagName === "SOURCE" && ch.__swfPickedSrcset) return ch.__swfPickedSrcset;
            }
          }
          if (this.__swfRealUrl) return this.__swfRealUrl;
        }
        return real;
      }, "get currentSrc"),
    });
  }
  defineCurrentSrcProp(win.HTMLImageElement && win.HTMLImageElement.prototype);
  defineCurrentSrcProp(win.HTMLMediaElement && win.HTMLMediaElement.prototype);
  if (win.HTMLFormElement && win.HTMLFormElement.prototype) {
    const actDesc = win.Object.getOwnPropertyDescriptor(win.HTMLFormElement.prototype, "action");
    if (actDesc && actDesc.get && actDesc.set) {
      win.Object.defineProperty(win.HTMLFormElement.prototype, "action", {
        configurable: true,
        enumerable: actDesc.enumerable,
        get: core.native.label(function () {
          if (this.__swfRealAction != null) return this.__swfRealAction;
          const da = realGetAttribute.call(this, "data-swf-action");
          if (da != null) return da;
          const raw = realGetAttribute.call(this, "action");
          if (raw != null && raw !== "") return core.resolve(raw);
          return core.currentUrl();
        }, "get action"),
        set: core.native.label(function (v) {
          const s = v == null ? "" : String(v);
          if (!s) {
            mark(this, "__swfRealAction", null);
            mark(this, "__swfRawAction", null);
            try { realRemoveAttribute.call(this, "data-swf-action"); realRemoveAttribute.call(this, "action"); } catch {}
            return;
          }
          if (/^(javascript:|mailto:|tel:|data:|blob:)/i.test(s)) {
            mark(this, "__swfRealAction", null);
            mark(this, "__swfRawAction", null);
            try { realRemoveAttribute.call(this, "data-swf-action"); } catch {}
            return actDesc.set.call(this, s);
          }
          const abs = core.resolve(s);
          mark(this, "__swfRealAction", abs);
          mark(this, "__swfRawAction", s);
          realSetAttribute.call(this, "data-swf-action", abs);
          try { realRemoveAttribute.call(this, "action"); } catch {}
        }, "set action"),
      });
    }
  }
  defineUrlProp(win.HTMLLinkElement && win.HTMLLinkElement.prototype, "href", { css: true });
  if (win.HTMLLinkElement && win.HTMLLinkElement.prototype) {
    const relDesc = win.Object.getOwnPropertyDescriptor(win.HTMLLinkElement.prototype, "rel");
    if (relDesc && relDesc.set) {
      win.Object.defineProperty(win.HTMLLinkElement.prototype, "rel", {
        configurable: true,
        enumerable: relDesc.enumerable,
        get: core.native.label(function () { return relDesc.get.call(this); }, "get rel"),
        set: core.native.label(function (v) {
          relDesc.set.call(this, v);
          if (this.__swfRealUrl && linkFetchKind(this)) {
            loadDynamicLink(this, this.__swfRealUrl, (b) => realSetAttribute.call(this, "href", b));
          }
        }, "set rel"),
      });
    }
  }
  defineUrlProp(win.HTMLIFrameElement && win.HTMLIFrameElement.prototype, "src", {});
  let realSrcdocSet = null;
  if (win.HTMLIFrameElement && win.HTMLIFrameElement.prototype) {
    const sdDesc = win.Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "srcdoc");
    if (sdDesc && sdDesc.get && sdDesc.set) {
      realSrcdocSet = sdDesc.set;
      win.Object.defineProperty(win.HTMLIFrameElement.prototype, "srcdoc", {
        configurable: true,
        enumerable: sdDesc.enumerable,
        get: core.native.label(function () { return this.__swfRawSrcdoc != null ? this.__swfRawSrcdoc : sdDesc.get.call(this); }, "get srcdoc"),
        set: core.native.label(function (v) {
          const s = v == null ? "" : String(v);
          if (!needsSrcdocBoot(this, s)) {
            mark(this, "__swfRawSrcdoc", null);
            return sdDesc.set.call(this, v);
          }
          return sdDesc.set.call(this, wrapSrcdoc(this, s));
        }, "set srcdoc"),
      });
    }
    const sbDesc = win.Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "sandbox");
    if (sbDesc && sbDesc.get && sbDesc.set) {
      const wrappedLists = new WeakSet();
      win.Object.defineProperty(win.HTMLIFrameElement.prototype, "sandbox", {
        configurable: true,
        enumerable: sbDesc.enumerable,
        get: core.native.label(function () {
          const list = sbDesc.get.call(this);
          if (list && !wrappedLists.has(list)) {
            wrappedLists.add(list);
            const el = this;
            for (const m of ["add", "remove", "toggle", "replace"]) {
              if (typeof list[m] === "function") {
                const orig = list[m].bind(list);
                try {
                  win.Object.defineProperty(list, m, {
                    configurable: true,
                    value: core.native.label(function (...args) {
                      const r = orig(...args);
                      ensureOpaqueBootstrap(el);
                      return r;
                    }, m),
                  });
                } catch {}
              }
            }
          }
          return list;
        }, "get sandbox"),
        set: core.native.label(function (v) {
          sbDesc.set.call(this, v);
          ensureOpaqueBootstrap(this);
        }, "set sandbox"),
      });
    }
  }
  if (win.HTMLImageElement && win.HTMLImageElement.prototype) {
    const ldDesc = win.Object.getOwnPropertyDescriptor(win.HTMLImageElement.prototype, "loading");
    if (ldDesc && ldDesc.get && ldDesc.set) {
      win.Object.defineProperty(win.HTMLImageElement.prototype, "loading", {
        configurable: true,
        enumerable: ldDesc.enumerable,
        get: core.native.label(function () { return ldDesc.get.call(this); }, "get loading"),
        set: core.native.label(function (v) {
          ldDesc.set.call(this, v);
          if (String(v || "").toLowerCase() !== "lazy") flushLazy(this);
        }, "set loading"),
      });
    }
  }
  defineSrcsetProp(win.HTMLImageElement && win.HTMLImageElement.prototype);
  defineSrcsetProp(win.HTMLSourceElement && win.HTMLSourceElement.prototype);

  function patchSameOriginRealm(cw) {
    if (!cw || cw === win) return;
    try {
      if (cw.__swfRealmPatched || cw.__$swf) return;
      win.Object.defineProperty(cw, "__swfRealmPatched", { value: 1, enumerable: false, configurable: true });
      if (core.native && core.native.patchRealm) core.native.patchRealm(cw);
      if (core.patchHistory) core.patchHistory(cw);
      if (core.sf && core.sf.fetch) cw.fetch = core.sf.fetch;
      if (core.sf && core.sf.Request) cw.Request = core.sf.Request;
      if (core.sf && core.sf.XMLHttpRequest) cw.XMLHttpRequest = core.sf.XMLHttpRequest;
    } catch {}
  }

  let cwOrigGet = null;
  if (win.HTMLIFrameElement && win.HTMLIFrameElement.prototype) {
    const cwDesc = win.Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "contentWindow");
    if (cwDesc && cwDesc.get) {
      cwOrigGet = cwDesc.get;
      win.Object.defineProperty(win.HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        enumerable: cwDesc.enumerable,
        get: core.native.label(function () {
          mark(this, "__swfTouched", 1);
          const cw = cwDesc.get.call(this);
          if (cw) patchSameOriginRealm(cw);
          return cw;
        }, "get contentWindow"),
      });
    }
    const cdDesc = win.Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, "contentDocument");
    if (cdDesc && cdDesc.get) {
      win.Object.defineProperty(win.HTMLIFrameElement.prototype, "contentDocument", {
        configurable: true,
        enumerable: cdDesc.enumerable,
        get: core.native.label(function () {
          mark(this, "__swfTouched", 1);
          const cd = cdDesc.get.call(this);
          try { if (cd && cd.defaultView) patchSameOriginRealm(cd.defaultView); } catch {}
          return cd;
        }, "get contentDocument"),
      });
    }
  }

  function killAttr(proto, name) {
    if (!proto) return;
    try { win.Object.defineProperty(proto, name, { configurable: true, enumerable: true, get() { return ""; }, set() {} }); } catch {}
  }
  killAttr(win.HTMLScriptElement && win.HTMLScriptElement.prototype, "integrity");
  killAttr(win.HTMLLinkElement && win.HTMLLinkElement.prototype, "integrity");

  const realSetAttribute = win.Element.prototype.setAttribute;
  const realGetAttribute = win.Element.prototype.getAttribute;
  const realRemoveAttribute = win.Element.prototype.removeAttribute;
  const SRC_TAGS = new Set(["script", "img", "iframe", "video", "audio", "source", "embed", "track", "input"]);
  const HREF_ASSET_TAGS = new Set(["link", "image", "use"]);

  win.Element.prototype.removeAttribute = core.native.label(function removeAttribute(name) {
    if (this.ownerDocument && this.ownerDocument !== doc) return realRemoveAttribute.call(this, name);
    const n = String(name).toLowerCase();
    const tag = this.tagName && this.tagName.toLowerCase();
    if (n === "src" && SRC_TAGS.has(tag)) { mark(this, "__swfRealUrl", null); mark(this, "__swfRawUrl", null); }
    else if (n === "srcdoc" && tag === "iframe") { mark(this, "__swfRawSrcdoc", null); }
    else if (n === "srcset" && (tag === "img" || tag === "source")) { mark(this, "__swfRealSrcset", null); mark(this, "__swfPickedSrcset", null); }
    else if (n === "action" && tag === "form") {
      mark(this, "__swfRealAction", null);
      mark(this, "__swfRawAction", null);
      try { realRemoveAttribute.call(this, "data-swf-action"); } catch {}
    }
    else if (n === "loading" && tag === "img") { flushLazy(this); }
    else if ((n === "href" || n === "xlink:href") && HREF_ASSET_TAGS.has(tag)) { mark(this, "__swfRealUrl", null); mark(this, "__swfRawUrl", null); }
    else if (n === "href" && (tag === "a" || tag === "area")) {
      mark(this, "__swfHref", null);
      mark(this, "__swfRawHref", null);
      try { realRemoveAttribute.call(this, "data-swf-href"); realRemoveAttribute.call(this, "data-swf-raw-href"); } catch {}
    }
    return realRemoveAttribute.call(this, name);
  }, "removeAttribute");

  win.Element.prototype.getAttribute = core.native.label(function getAttribute(name) {
    const n = String(name).toLowerCase();
    const tag = this.tagName && this.tagName.toLowerCase();
    if (n === "src" && SRC_TAGS.has(tag) && (this.__swfRawUrl != null || this.__swfRealUrl != null)) return this.__swfRawUrl != null ? this.__swfRawUrl : this.__swfRealUrl;
    if (n === "srcdoc" && tag === "iframe" && this.__swfRawSrcdoc != null) return this.__swfRawSrcdoc;
    if (n === "srcset" && (tag === "img" || tag === "source") && this.__swfRealSrcset != null) return this.__swfRealSrcset;
    if (n === "action" && tag === "form") {
      if (this.__swfRawAction != null) return this.__swfRawAction;
      if (this.__swfRealAction != null) return this.__swfRealAction;
      const da = realGetAttribute.call(this, "data-swf-action");
      if (da != null) return da;
    }
    if ((n === "href" || n === "xlink:href") && HREF_ASSET_TAGS.has(tag) && (this.__swfRawUrl != null || this.__swfRealUrl != null)) return this.__swfRawUrl != null ? this.__swfRawUrl : this.__swfRealUrl;
    if (n === "href" && (tag === "a" || tag === "area")) {
      const rawH = this.__swfRawHref != null ? this.__swfRawHref : realGetAttribute.call(this, "data-swf-raw-href");
      if (rawH != null) return rawH;
      const h = this.__swfHref != null ? this.__swfHref : realGetAttribute.call(this, "data-swf-href");
      if (h != null) return h;
    }
    return realGetAttribute.call(this, name);
  }, "getAttribute");

  win.Element.prototype.setAttribute = core.native.label(function setAttribute(name, value) {
    if (this.ownerDocument && this.ownerDocument !== doc) return realSetAttribute.call(this, name, value);
    const n = String(name).toLowerCase();
    if (n === "integrity") return;
    const strVal = value == null ? "" : String(value);
    const tag = this.tagName && this.tagName.toLowerCase();
    if ((tag === "a" || tag === "area") && n === "href" && (!strVal || /^(data:|blob:|about:|javascript:|#|mailto:|tel:)/i.test(strVal))) {
      mark(this, "__swfHref", null);
      mark(this, "__swfRawHref", null);
      try { realRemoveAttribute.call(this, "data-swf-href"); realRemoveAttribute.call(this, "data-swf-raw-href"); } catch {}
      return realSetAttribute.call(this, name, value);
    }
    if (((n === "src" && SRC_TAGS.has(tag)) || ((n === "href" || n === "xlink:href") && HREF_ASSET_TAGS.has(tag))) && (!strVal || /^(data:|blob:|about:|javascript:|#|mailto:|tel:)/i.test(strVal))) {
      mark(this, "__swfRealUrl", null);
      mark(this, "__swfRawUrl", null);
      if (tag === "iframe" && n === "src" && this.__swfRawSrcdoc == null) {
        const sd = realGetAttribute.call(this, "srcdoc");
        if (sd && sd.includes("window.__swfBoot=")) { try { realRemoveAttribute.call(this, "srcdoc"); } catch {} }
      }
      return realSetAttribute.call(this, name, value);
    }
    if (tag === "iframe" && n === "sandbox") {
      realSetAttribute.call(this, name, value);
      ensureOpaqueBootstrap(this);
      return;
    }
    if (tag === "img" && n === "loading") {
      realSetAttribute.call(this, name, value);
      if (strVal.toLowerCase() !== "lazy") flushLazy(this);
      return;
    }
    if (tag === "iframe" && n === "srcdoc") {
      if (!needsSrcdocBoot(this, strVal)) {
        mark(this, "__swfRawSrcdoc", null);
        return realSetAttribute.call(this, name, value);
      }
      return realSetAttribute.call(this, name, wrapSrcdoc(this, strVal));
    }
    if (tag === "link" && n === "rel") {
      realSetAttribute.call(this, name, value);
      if (this.__swfRealUrl && linkFetchKind(this)) {
        loadDynamicLink(this, this.__swfRealUrl, (b) => realSetAttribute.call(this, "href", b));
      }
      return;
    }
    if (tag === "form" && n === "action") {
      if (!strVal || /^(javascript:|mailto:|tel:|data:|blob:)/i.test(strVal)) {
        mark(this, "__swfRealAction", null);
        mark(this, "__swfRawAction", null);
        try { realRemoveAttribute.call(this, "data-swf-action"); } catch {}
        return realSetAttribute.call(this, name, value);
      }
      const abs = core.resolve(strVal);
      mark(this, "__swfRealAction", abs);
      mark(this, "__swfRawAction", strVal);
      realSetAttribute.call(this, "data-swf-action", abs);
      try { realRemoveAttribute.call(this, "action"); } catch {}
      return;
    }
    if (n === "srcset" && (tag === "img" || tag === "source")) {
      if (!strVal || /^(data:|blob:)/i.test(strVal.trim())) {
        mark(this, "__swfRealSrcset", null);
        mark(this, "__swfPickedSrcset", null);
        return realSetAttribute.call(this, name, value);
      }
      applySrcsetBlob(this, strVal, (b) => realSetAttribute.call(this, name, b));
      return;
    }
    if ((n === "src" || n === "href" || n === "xlink:href") && strVal && !/^(data:|blob:|about:|javascript:|#|mailto:|tel:)/i.test(strVal)) {
      if ((tag === "a" || tag === "area") && n === "href") {
        const abs = core.resolve(strVal);
        mark(this, "__swfHref", abs);
        mark(this, "__swfRawHref", strVal);
        realSetAttribute.call(this, "data-swf-href", abs);
        realSetAttribute.call(this, "data-swf-raw-href", strVal);
        return realSetAttribute.call(this, "href", "javascript:void(0)");
      }
      if (tag === "iframe" && n === "src") {
        const abs = core.resolve(strVal);
        const op = isOpaqueSandbox(this);
        mark(this, "__swfRealUrl", abs);
        mark(this, "__swfRawUrl", strVal);
        mark(this, "__swfRawSrcdoc", null);
        mark(this, "__swfOpaqueSrc", op ? 1 : 0);
        try { realRemoveAttribute.call(this, "srcdoc"); } catch {}
        return realSetAttribute.call(this, name, core.bootUrlFor(abs, true, op));
      }
      if ((n === "src" && SRC_TAGS.has(tag)) || ((n === "href" || n === "xlink:href") && HREF_ASSET_TAGS.has(tag))) {
        const abs = core.resolve(strVal);
        mark(this, "__swfRealUrl", abs);
        mark(this, "__swfRawUrl", strVal);
        if (tag === "script" && n === "src") { loadDynamicScript(this, abs, (b) => realSetAttribute.call(this, name, b)); return; }
        if (tag === "link" && n === "href") { loadDynamicLink(this, abs, (b) => realSetAttribute.call(this, name, b)); return; }
        const assetDest = destForAsset(this, tag, n);
        scheduleAssetLoad(this, () => {
          if (this.__swfRealUrl !== abs) return;
          blobFor(abs, false, false, null, assetDest).then((b) => { if (this.__swfRealUrl === abs) realSetAttribute.call(this, name, b); }).catch(() => { if (this.__swfRealUrl === abs) fireError(this); });
        }, n);
        return;
      }
    }
    return realSetAttribute.call(this, name, value);
  }, "setAttribute");

  try {
    const realTextContentDesc = win.Node && win.Node.prototype ? win.Object.getOwnPropertyDescriptor(win.Node.prototype, "textContent") : null;
    const isInlineClassicScript = (el) => {
      if (!el || el.__swfDone || el.__swfRealUrl || realGetAttribute.call(el, "src") != null) return false;
      if (el.noModule || realGetAttribute.call(el, "nomodule") != null) return false;
      const typeLow = (el.type || realGetAttribute.call(el, "type") || "").toLowerCase().split(";")[0].trim();
      return RUNNABLE_SCRIPT_TYPES.has(typeLow) && typeLow !== "module";
    };
    const rewriteInlineScriptEl = (el) => {
      if (!isInlineClassicScript(el)) return;
      const txt = realTextContentDesc && realTextContentDesc.get ? realTextContentDesc.get.call(el) : el.textContent;
      if (!txt || !txt.trim()) return;
      mark(el, "__swfDone", 1);
      const rw = core.rewrite(txt);
      if (rw !== txt) {
        if (realTextContentDesc && realTextContentDesc.set) realTextContentDesc.set.call(el, rw);
        else el.textContent = rw;
      }
    };
    const prepareInsertedNode = (parent, node) => {
      if (!node || typeof node !== "object") return;
      if (parent && parent.nodeType === 1 && parent.tagName === "SCRIPT" && node.nodeType === 3) {
        if (isInlineClassicScript(parent) && node.nodeValue && node.nodeValue.trim()) {
          mark(parent, "__swfDone", 1);
          const rw = core.rewrite(node.nodeValue);
          if (rw !== node.nodeValue) node.nodeValue = rw;
        }
        return;
      }
      if (node.nodeType === 1) {
        if (node.tagName === "SCRIPT") rewriteInlineScriptEl(node);
        else if (node.firstElementChild) {
          const sc = node.getElementsByTagName("script");
          for (let i = 0; i < sc.length; i++) rewriteInlineScriptEl(sc[i]);
        }
      } else if (node.nodeType === 11 && node.firstElementChild) {
        const sc = node.querySelectorAll("script");
        for (let i = 0; i < sc.length; i++) rewriteInlineScriptEl(sc[i]);
      }
    };
    const NP = win.Node && win.Node.prototype;
    if (NP) {
      for (const m of ["appendChild", "insertBefore", "replaceChild"]) {
        const orig = NP[m];
        if (typeof orig !== "function") continue;
        NP[m] = core.native.label(function (...args) {
          if ((this === doc || this.ownerDocument === doc) && (this.isConnected || this === doc)) {
            prepareInsertedNode(this, args[0]);
          }
          return orig.apply(this, args);
        }, m);
      }
    }
    const EP = win.Element && win.Element.prototype;
    if (EP) {
      for (const m of ["append", "prepend", "before", "after", "replaceWith"]) {
        const orig = EP[m];
        if (typeof orig !== "function") continue;
        EP[m] = core.native.label(function (...args) {
          if (this.ownerDocument === doc && this.isConnected) {
            const targetParent = (m === "append" || m === "prepend") ? this : this.parentNode;
            for (let i = 0; i < args.length; i++) {
              if (typeof args[i] === "string" && targetParent && targetParent.nodeType === 1 && targetParent.tagName === "SCRIPT" && isInlineClassicScript(targetParent) && args[i].trim()) {
                mark(targetParent, "__swfDone", 1);
                args[i] = core.rewrite(args[i]);
              } else {
                prepareInsertedNode(targetParent, args[i]);
              }
            }
          }
          return orig.apply(this, args);
        }, m);
      }
      if (typeof EP.insertAdjacentElement === "function") {
        const origIAE = EP.insertAdjacentElement;
        EP.insertAdjacentElement = core.native.label(function insertAdjacentElement(pos, el) {
          if (this.ownerDocument === doc && this.isConnected && el) {
            const p = String(pos || "").toLowerCase();
            const targetParent = (p === "afterbegin" || p === "beforeend") ? this : this.parentNode;
            prepareInsertedNode(targetParent, el);
          }
          return origIAE.call(this, pos, el);
        }, "insertAdjacentElement");
      }
    }
    const SP = win.HTMLScriptElement && win.HTMLScriptElement.prototype;
    if (SP) {
      const innerDesc = EP ? win.Object.getOwnPropertyDescriptor(EP, "innerHTML") : null;
      if (innerDesc && innerDesc.get && innerDesc.set) {
        win.Object.defineProperty(SP, "innerHTML", {
          configurable: true,
          enumerable: innerDesc.enumerable,
          get: core.native.label(function () { return innerDesc.get.call(this); }, "get innerHTML"),
          set: core.native.label(function (v) {
            if (this.ownerDocument === doc && this.isConnected && isInlineClassicScript(this)) {
              const s = v == null ? "" : String(v);
              if (s.trim()) {
                mark(this, "__swfDone", 1);
                return innerDesc.set.call(this, core.rewrite(s));
              }
            }
            return innerDesc.set.call(this, v);
          }, "set innerHTML"),
        });
      }
      if (realTextContentDesc && realTextContentDesc.get && realTextContentDesc.set) {
        win.Object.defineProperty(SP, "textContent", {
          configurable: true,
          enumerable: realTextContentDesc.enumerable,
          get: core.native.label(function () { return realTextContentDesc.get.call(this); }, "get textContent"),
          set: core.native.label(function (v) {
            if (this.ownerDocument === doc && this.isConnected && isInlineClassicScript(this)) {
              const s = v == null ? "" : String(v);
              if (s.trim()) {
                mark(this, "__swfDone", 1);
                return realTextContentDesc.set.call(this, core.rewrite(s));
              }
            }
            return realTextContentDesc.set.call(this, v);
          }, "set textContent"),
        });
      }
      const textDesc = win.Object.getOwnPropertyDescriptor(SP, "text");
      if (textDesc && textDesc.get && textDesc.set) {
        win.Object.defineProperty(SP, "text", {
          configurable: true,
          enumerable: textDesc.enumerable,
          get: core.native.label(function () { return textDesc.get.call(this); }, "get text"),
          set: core.native.label(function (v) {
            if (this.ownerDocument === doc && this.isConnected && isInlineClassicScript(this)) {
              const s = v == null ? "" : String(v);
              if (s.trim()) {
                mark(this, "__swfDone", 1);
                return textDesc.set.call(this, core.rewrite(s));
              }
            }
            return textDesc.set.call(this, v);
          }, "set text"),
        });
      }
    }
  } catch {}

  try {
    if (win.Navigator && win.Navigator.prototype) {
      win.Navigator.prototype.sendBeacon = core.native.label(function sendBeacon(url, data) {
        try {
          const abs = core.resolve(String(url));
          core.fetch(abs, { method: "POST", body: data == null ? "" : data, keepalive: true, mode: "no-cors" }).catch(() => {});
        } catch {}
        return true;
      }, "sendBeacon");
    }
  } catch {}

  const mo = new win.MutationObserver((muts) => {
    for (const m of muts) for (const node of m.addedNodes) if (node.nodeType === 1) processTree(node);
  });
  mo.observe(doc, { childList: true, subtree: true });

  try {
    const realAttachShadow = win.Element.prototype.attachShadow;
    if (realAttachShadow) {
      win.Element.prototype.attachShadow = core.native.label(function attachShadow(init) {
        const root = realAttachShadow.call(this, init);
        try { processTree(root); } catch {}
        try {
          const smo = new win.MutationObserver((muts) => { for (const m of muts) for (const node of m.addedNodes) if (node.nodeType === 1) processTree(node); });
          smo.observe(root, { childList: true, subtree: true });
        } catch {}
        try { root.addEventListener("submit", handleSubmit); } catch {}
        try { if (core.handleNavClick) root.addEventListener("click", core.handleNavClick, false); } catch {}
        return root;
      }, "attachShadow");
    }
  } catch {}

  function anchorUrl(el) {
    const h = el.__swfHref != null ? el.__swfHref : realGetAttribute.call(el, "data-swf-href");
    if (h != null) return h;
    const raw = realGetAttribute.call(el, "href");
    if (raw && raw[0] === "#") return core.resolve(raw);
    return null;
  }

  function trapAnchor(proto) {
    if (!proto) return;
    const d = win.Object.getOwnPropertyDescriptor(proto, "href");
    if (!d || !d.get || !d.set) return;
    win.Object.defineProperty(proto, "href", {
      configurable: true,
      enumerable: d.enumerable,
      get() { const u = anchorUrl(this); return u != null ? u : d.get.call(this); },
      set(v) {
        const s = String(v);
        if (/^(javascript:|mailto:|tel:|#)/i.test(s)) { mark(this, "__swfHref", null); mark(this, "__swfRawHref", null); try { realRemoveAttribute.call(this, "data-swf-href"); realRemoveAttribute.call(this, "data-swf-raw-href"); } catch {} d.set.call(this, v); return; }
        const abs = core.resolve(s);
        mark(this, "__swfHref", abs);
        mark(this, "__swfRawHref", s);
        try { realSetAttribute.call(this, "data-swf-href", abs); realSetAttribute.call(this, "data-swf-raw-href", s); } catch {}
        d.set.call(this, "javascript:void(0)");
      },
    });
    for (const k of ["protocol", "host", "hostname", "port", "pathname", "search", "hash", "origin"]) {
      const pd = win.Object.getOwnPropertyDescriptor(proto, k);
      if (!pd || !pd.get) continue;
      win.Object.defineProperty(proto, k, {
        configurable: true,
        enumerable: pd.enumerable,
        get() {
          const u = anchorUrl(this);
          if (u != null) { try { return new win.URL(u)[k]; } catch {} }
          return pd.get.call(this);
        },
        set: pd.set ? function (val) {
          const u = anchorUrl(this);
          if (u != null) {
            try {
              const parsed = new win.URL(u);
              parsed[k] = val;
              mark(this, "__swfHref", parsed.href);
              mark(this, "__swfRawHref", parsed.href);
              try { realSetAttribute.call(this, "data-swf-href", parsed.href); realSetAttribute.call(this, "data-swf-raw-href", parsed.href); } catch {}
              return;
            } catch {}
          }
          pd.set.call(this, val);
        } : undefined,
      });
    }
  }
  trapAnchor(win.HTMLAnchorElement && win.HTMLAnchorElement.prototype);
  trapAnchor(win.HTMLAreaElement && win.HTMLAreaElement.prototype);

  const seenClicks = new WeakSet();
  function handleNavClick(ev) {
    if (seenClicks.has(ev) || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    let el = null;
    const path = ev.composedPath ? ev.composedPath() : null;
    if (path) { for (const node of path) { const tn = node && node.tagName; if (tn === "A" || tn === "AREA") { el = node; break; } } }
    if (!el) { el = ev.target; while (el && el.tagName !== "A" && el.tagName !== "AREA") el = el.parentElement || (el.getRootNode && el.getRootNode() && el.getRootNode().host); }
    if (!el || !el.getAttribute) return;
    const rawAttr = realGetAttribute.call(el, "href");
    const isHashOnly = Boolean(rawAttr && rawAttr[0] === "#");
    const isLiveHref = Boolean(rawAttr && !/^(javascript:|mailto:|tel:|#)/i.test(rawAttr));
    const real = el.__swfHref || realGetAttribute.call(el, "data-swf-href");
    const target = isHashOnly ? rawAttr : (real || (isLiveHref ? core.resolve(rawAttr) : null));
    if (!target) return;
    seenClicks.add(ev);
    const isBlank = realGetAttribute.call(el, "target") === "_blank";
    if (isBlank || isHashOnly || isLiveHref) ev.preventDefault();
    win.queueMicrotask(() => {
      if (ev.defaultPrevented && !isBlank && !isHashOnly && !isLiveHref) return;
      if (isBlank) core.openWindow(target);
      else core.navigate(target);
    });
  }
  core.handleNavClick = handleNavClick;
  win.addEventListener("click", handleNavClick, false);

  try { win.open = core.native.label(function open(u, ...rest) { return core.openWindow(u, ...rest); }, "open"); } catch {}

  const setRawSrcdoc = (iframe, html) => {
    mark(iframe, "__swfRawSrcdoc", null);
    if (realSrcdocSet) realSrcdocSet.call(iframe, html);
    else realSetAttribute.call(iframe, "srcdoc", html);
  };
  return { processTree, resetFouc, revealWhenStyled, holdScripts, releaseScripts, mark, setRawSrcdoc };
}
