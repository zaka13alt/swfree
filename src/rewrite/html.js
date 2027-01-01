const URL_ATTRS = {
  src: ["img", "script", "source", "video", "audio", "iframe", "embed", "track", "input"],
  href: ["link", "a", "area", "base"],
  poster: ["video"],
  "xlink:href": ["image", "use"],
  action: ["form"],
  formaction: ["button", "input"],
  data: ["object"],
  background: ["body", "table", "td"],
};

const AUTOLOAD = new Set(["img", "script", "link", "source", "video", "audio", "iframe", "embed", "track", "object", "image", "use", "input"]);
const STRIP = ["integrity", "nonce", "crossorigin"];
let sidSeq = 0;

function parseMetaRefresh(content, core) {
  const s = String(content || "").trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?([\s\S]*))?$/i);
  if (!m) return null;
  const sec = Number(m[1]);
  if (!Number.isFinite(sec) || sec < 0) return null;
  let rawUrl = (m[2] || "").trim();
  if ((rawUrl.startsWith('"') && rawUrl.endsWith('"')) || (rawUrl.startsWith("'") && rawUrl.endsWith("'"))) {
    rawUrl = rawUrl.slice(1, -1).trim();
  }
  const url = rawUrl ? core.resolve(rawUrl) : null;
  if (url && !/^https?:/i.test(url)) return null;
  return { delayMs: Math.round(sec * 1000), url };
}

export function rewriteHtmlDoc(html, core) {
  const doc = new core.realWindow.DOMParser().parseFromString(html, "text/html");
  const scripts = [];
  const importmap = {};
  let metaRefresh = null;

  for (const ns of doc.querySelectorAll("noscript")) {
    if (ns.firstElementChild) ns.textContent = ns.innerHTML;
  }

  const base = doc.querySelector("base[href]");
  if (base) core.setDocBase(base.getAttribute("href"));

  const all = doc.querySelectorAll("*");
  for (const el of all) {
    const tag = el.tagName.toLowerCase();

    for (const s of STRIP) if (el.hasAttribute(s)) el.removeAttribute(s);

    if (tag === "meta") {
      const he = (el.getAttribute("http-equiv") || "").toLowerCase().trim();
      if (he === "content-security-policy" || he === "content-security-policy-report-only" || he === "x-frame-options") { el.remove(); continue; }
      if (he === "refresh") {
        if (!metaRefresh) metaRefresh = parseMetaRefresh(el.getAttribute("content") || "", core);
        el.removeAttribute("http-equiv");
        el.removeAttribute("content");
        continue;
      }
    }
    if (tag === "base") { el.remove(); continue; }
    if (tag === "noscript") continue;

    for (const attr in URL_ATTRS) {
      if (!URL_ATTRS[attr].includes(tag)) continue;
      if (!el.hasAttribute(attr)) continue;
      const raw = el.getAttribute(attr);
      if (!raw || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(raw)) continue;
      const abs = core.resolve(raw);
      const attrKey = attr.replace(":", "-");
      el.setAttribute("data-swf-" + attrKey, abs);
      if (tag === "a" || tag === "area") { el.setAttribute("data-swf-raw-href", raw); el.setAttribute("data-swf-href", abs); el.setAttribute(attr, "javascript:void(0)"); continue; }
      if (tag === "form") { el.setAttribute("data-swf-action", abs); el.removeAttribute(attr); continue; }
      if (attr === "src" || attr === "href" || attr === "xlink:href") el.setAttribute("data-swf-raw-" + attrKey, raw);
      if (AUTOLOAD.has(tag)) el.removeAttribute(attr);
    }

    if (el.hasAttribute("srcset")) {
      const rawSrcset = el.getAttribute("srcset");
      el.setAttribute("data-swf-raw-srcset", rawSrcset);
      el.setAttribute("data-swf-srcset", rawSrcset);
      el.removeAttribute("srcset");
    }
    if (tag === "iframe" && el.hasAttribute("srcdoc")) {
      const sd = el.getAttribute("srcdoc");
      if (sd && !sd.includes("window.__swfBoot=")) {
        el.setAttribute("data-swf-srcdoc", sd);
        el.removeAttribute("srcdoc");
      }
    }
    if (tag === "link" && el.hasAttribute("imagesrcset")) el.removeAttribute("imagesrcset");

    if (tag === "style" && el.textContent) el.textContent = core.rewriteCss(el.textContent);
    if (el.hasAttribute("style")) el.setAttribute("style", core.rewriteCss(el.getAttribute("style")));

    if (tag === "script") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "importmap") {
        try { Object.assign(importmap, JSON.parse(el.textContent || "{}")); } catch {}
        el.textContent = "";
        el.setAttribute("data-swf-neutralized", "1");
        continue;
      }
      if (el.hasAttribute("nomodule")) {
        el.textContent = "";
        el.removeAttribute("data-swf-src");
        el.removeAttribute("data-swf-raw-src");
        el.setAttribute("data-swf-neutralized", "1");
        continue;
      }
      const runnable = type === "" || type === "text/javascript" || type === "application/javascript" || type === "module" || type === "text/ecmascript";
      if (runnable) {
        const sid = "s" + (++sidSeq);
        scripts.push({
          sid,
          external: el.hasAttribute("data-swf-src"),
          src: el.getAttribute("data-swf-src") || null,
          rawSrc: el.getAttribute("data-swf-raw-src") || null,
          text: el.textContent || "",
          module: type === "module",
          async: el.hasAttribute("async"),
          defer: el.hasAttribute("defer"),
        });
        el.textContent = "";
        el.removeAttribute("data-swf-src");
        el.removeAttribute("data-swf-raw-src");
        el.setAttribute("data-swf-sid", sid);
        el.setAttribute("data-swf-neutralized", "1");
      }
    }
  }

  const head = doc.head || doc.documentElement;
  if (head) {
    const st = doc.createElement("style");
    st.id = "swf-fouc";
    st.textContent = "html{visibility:hidden!important}";
    head.insertBefore(st, head.firstChild);
  }

  return { doc, scripts, importmap, metaRefresh };
}
