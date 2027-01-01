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

  return { label, hide: (name) => HIDDEN.add(name), isHidden: (name) => HIDDEN.has(name) };
}
