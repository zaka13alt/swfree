const WORKER_PRELUDE = `(function(){
  var __id=0, __cbs={}, __wsMap={}, __buf=[], __ready=false;
  self.addEventListener("message", function(e){
    var d=e.data;
    if(d&&d.__swfw){
      if(e.stopImmediatePropagation) e.stopImmediatePropagation();
      if(d.kind==="net-response"){ if(__cbs[d.id]){__cbs[d.id](d);delete __cbs[d.id];} return; }
      if(d.kind==="ws-event"){
        var wcb=__wsMap[d.id];
        if(d.event==="close") delete __wsMap[d.id];
        if(wcb) wcb(d);
        return;
      }
      if(d.kind==="load-source"){
        __ready=true;
        try{
          if(d.module){ var bu=self.URL.createObjectURL(new self.Blob([d.code],{type:"application/javascript"})); self.__$swf["import"](bu); }
          else if(d.code){ (0,eval)(d.code); }
        }catch(err){ try{self.console&&self.console.error("swf worker load error",err);}catch(e2){} }
        var b=__buf; __buf=[];
        for(var i=0;i<b.length;i++){ try{ self.dispatchEvent(new self.MessageEvent("message",{data:b[i].data,ports:b[i].ports||[]})); }catch(e3){} }
        return;
      }
    }
    if(!__ready){ __buf.push({data:e.data,ports:e.ports}); if(e.stopImmediatePropagation) e.stopImmediatePropagation(); }
  });
  function relay(url,opts,transfer){return new Promise(function(res,rej){var id=++__id;__cbs[id]=function(m){m.error?rej(new Error(m.error)):res(m);};self.postMessage({__swfw:1,kind:"net-request",id:id,url:url,opts:opts||{}},transfer||[]);});}
  var realFetch=self.fetch?self.fetch.bind(self):null;
  var RealResponse=self.Response, RealRequest=self.Request;
  function hdrList(h){var a=[];if(!h)return a;if(Array.isArray(h)){for(var i=0;i<h.length;i++)if(Array.isArray(h[i])&&h[i].length>=2)a.push([String(h[i][0]),String(h[i][1])]);return a;}if(typeof h.forEach==="function"){try{h.forEach(function(v,k){a.push([String(k),String(v)]);});return a;}catch(e){}}for(var k in h)if(Object.prototype.hasOwnProperty.call(h,k))a.push([String(k),String(h[k])]);return a;}
  function cleanHdrs(raw){var drop={"content-encoding":1,"transfer-encoding":1,"connection":1,"set-cookie":1,"set-cookie2":1};var hasEnc=false;for(var i=0;i<(raw||[]).length;i++){var k=String(raw[i][0]).toLowerCase();if(k==="content-encoding"&&raw[i][1]&&String(raw[i][1]).toLowerCase()!=="identity")hasEnc=true;}var h=new Headers();for(var j=0;j<(raw||[]).length;j++){var lk=String(raw[j][0]).toLowerCase();if(drop[lk]||(hasEnc&&lk==="content-length"))continue;try{h.append(raw[j][0],raw[j][1]);}catch(e){}}return h;}
  function mkLoc(base){var u;try{u=new URL(base);}catch(e){u={href:String(base||""),origin:"null",protocol:"",host:"",hostname:"",port:"",pathname:"",search:"",hash:""};}return {href:u.href,origin:u.origin,protocol:u.protocol,host:u.host,hostname:u.hostname,port:u.port,pathname:u.pathname,search:u.search,hash:u.hash,toString:function(){return u.href;}};}
  function __idbpfx(){try{return "swf:idb:"+new URL(self.__swfBase).origin+":";}catch(e){return "swf:idb:null:";}}
  var __realidb=self.indexedDB, __nsidb=__realidb?{open:function(n,v){return v===undefined?__realidb.open(__idbpfx()+n):__realidb.open(__idbpfx()+n,v);},deleteDatabase:function(n){return __realidb.deleteDatabase(__idbpfx()+n);},cmp:function(a,b){return __realidb.cmp(a,b);},databases:__realidb.databases?function(){var p=__idbpfx();return __realidb.databases().then(function(l){return (l||[]).filter(function(d){return d.name&&d.name.indexOf(p)===0;}).map(function(d){return {name:d.name.slice(p.length),version:d.version};});});}:undefined}:__realidb;
  function resolveWs(u){try{var x=new URL(u,self.__swfBase);if(x.protocol==="http:")x.protocol="ws:";else if(x.protocol==="https:")x.protocol="wss:";return x.href;}catch(e){return String(u);}}
  function makeProxyWS(){
    var ET=self.EventTarget;
    class PWS extends ET {
      constructor(url,protocols){
        super();
        this.url=resolveWs(String(url));
        this.readyState=0;this.bufferedAmount=0;this.protocol="";this.extensions="";this.binaryType="blob";
        this.onopen=this.onmessage=this.onclose=this.onerror=null;
        var selfWs=this, wid=++__id; this._wid=wid;
        ["open","message","close","error"].forEach(function(t){
          selfWs.addEventListener(t,function(e){ var h=selfWs["on"+t]; if(typeof h==="function") h.call(selfWs,e); });
        });
        __wsMap[wid]=function(ev){
          if(ev.event==="open"){selfWs.readyState=1;selfWs.protocol=ev.protocol||"";selfWs.extensions=ev.extensions||"";selfWs._fire("open");}
          else if(ev.event==="message"){var data=ev.data;if(data instanceof ArrayBuffer&&selfWs.binaryType==="blob")data=new Blob([data]);selfWs._fire("message",{data:data});}
          else if(ev.event==="close"){if(selfWs.readyState===3)return;selfWs.readyState=3;var c=typeof ev.code==="number"?ev.code:1006;selfWs._fire("close",{code:c,reason:ev.reason||"",wasClean:c===1000});}
          else if(ev.event==="error"){selfWs._fire("error");}
        };
        self.postMessage({__swfw:1,kind:"ws-open",id:wid,url:this.url,protocols:protocols?[].concat(protocols):[]});
      }
      _fire(t,p){var e;if(t==="message"&&typeof MessageEvent==="function"){var orig="";try{orig=new URL(this.url).origin;}catch(er){}e=new MessageEvent("message",{data:p&&p.data,origin:orig});}else if(t==="close"&&typeof CloseEvent==="function")e=new CloseEvent("close",{code:(p&&p.code)||1000,reason:(p&&p.reason)||"",wasClean:Boolean(p&&p.wasClean)});else{e=new Event(t);if(p)Object.assign(e,p);}this.dispatchEvent(e);}
      send(data){
        var wid=this._wid;
        if(typeof data==="string"){self.postMessage({__swfw:1,kind:"ws-send",id:wid,data:data});}
        else if(data instanceof ArrayBuffer){var cp=data.slice(0);self.postMessage({__swfw:1,kind:"ws-send",id:wid,data:cp},[cp]);}
        else if(ArrayBuffer.isView(data)){var cp2=data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);self.postMessage({__swfw:1,kind:"ws-send",id:wid,data:cp2},[cp2]);}
        else if(typeof Blob!=="undefined"&&data instanceof Blob){data.arrayBuffer().then(function(b){self.postMessage({__swfw:1,kind:"ws-send",id:wid,data:b},[b]);});}
        else{self.postMessage({__swfw:1,kind:"ws-send",id:wid,data:String(data)});}
      }
      close(code,reason){if(this.readyState>=2)return;this.readyState=2;self.postMessage({__swfw:1,kind:"ws-close",id:this._wid,code:code,reason:reason});}
    }
    PWS.CONNECTING=0;PWS.OPEN=1;PWS.CLOSING=2;PWS.CLOSED=3;
    PWS.prototype.CONNECTING=0;PWS.prototype.OPEN=1;PWS.prototype.CLOSING=2;PWS.prototype.CLOSED=3;
    return PWS;
  }
  var __pws=makeProxyWS();
  var __wloc=mkLoc(self.__swfBase);
  self.__$swf={
    resolve:function(u){try{return new URL(u, self.__swfBase).href;}catch(e){return u;}},
    indexedDB:__nsidb,
    window:self, location:__wloc,
    fetch:function(input,init){
      init=init||{};
      var isReq=Boolean(RealRequest&&input instanceof RealRequest);
      var raw=typeof input==="string"?input:isReq?input.url:(input&&input.url)||String(input);
      if(/^(blob:|data:)/i.test(raw)&&realFetch)return realFetch(input,init);
      var u=self.__$swf.resolve(raw);
      if(/^(blob:|data:)/i.test(u)&&realFetch)return realFetch(u,init);
      var method=String(init.method||(isReq&&input.method)||"GET").toUpperCase();
      var hdrs=hdrList(init.headers!==undefined?init.headers:(isReq?input.headers:null));
      var encP;
      if(init.body!=null&&method!=="GET"&&method!=="HEAD"){
        var rTmp=new RealResponse(init.body);
        var ct=rTmp.headers.get("content-type");
        if(ct&&!hdrs.some(function(p){return p[0].toLowerCase()==="content-type";}))hdrs.push(["content-type",ct]);
        encP=rTmp.arrayBuffer();
      }else if(isReq&&method!=="GET"&&method!=="HEAD"&&input.body!=null&&!input.bodyUsed){
        encP=input.clone().arrayBuffer();
      }else{encP=Promise.resolve(null);}
      return encP.then(function(buf){
        return relay(u,{method:method,headers:hdrs,body:buf,dest:"fetch"},buf instanceof ArrayBuffer?[buf]:[]);
      }).then(function(m){
        var nullBody=(m.status===101||m.status===204||m.status===205||m.status===304);
        var safe=(m.status>=200&&m.status<=599)?m.status:200;
        var resp=new RealResponse(nullBody?null:m.body,{status:safe,statusText:m.statusText||"",headers:cleanHdrs(m.headers)});
        try{Object.defineProperty(resp,"url",{value:m.url||u});}catch(e){}
        return resp;
      });
    },
    importScripts:function(){for(var i=0;i<arguments.length;i++){try{var x=new XMLHttpRequest();x.open("GET",self.__$swf.resolve(arguments[i]),false);x.send();(0,eval)(x.responseText);}catch(e){}}},
    js:function(c){return c;}, eval:function(c){return (0,eval)(c);}, Function:self.Function,
    postMessage:self.postMessage.bind(self), Worker:self.Worker, SharedWorker:self.SharedWorker,
    WebSocket:__pws, EventSource:self.EventSource, XMLHttpRequest:self.XMLHttpRequest,
    Request:(function(){var R=self.Request;if(!R)return R;return function(input,init){if(input instanceof R)return new R(input,init);var ref=String((input&&typeof input==="object"&&"url" in input)?input.url:input);return new R(/^(blob:|data:)/i.test(ref)?ref:self.__$swf.resolve(ref),init);};})(),
    loc:function(o){return o===self?self.__$swf.location:o.location;},
    setLoc:function(o,v){return o===self?v:(o.location=v);},
    pick:function(o){if(o===self){try{return new self.Proxy(o,{get:function(t,k){return k==="location"?self.__$swf.location:self.Reflect.get(t,k,t);}});}catch(e){return o;}}return o;},
    meta:function(u){return {url:u,resolve:function(s){try{return new URL(s,u).href;}catch(e){return String(s);}}};},
    importFrom:function(b){return function(s){try{return import(new URL(s,b).href);}catch(e){return import(s);}};},
    parent:self, top:self, "import":function(s){return import(self.__$swf.resolve(s));}
  };
  try{self.fetch=self.__$swf.fetch;self.WebSocket=__pws;}catch(e){}
})();`;

export function makeWorker(core, shared) {
  const win = core.realWindow;
  const RealWorker = shared ? win.SharedWorker : win.Worker;
  if (!RealWorker) return RealWorker;

  const Ctor = function (scriptUrl, options) {
    const rawStr = String(scriptUrl);
    const isBlobOrData = /^(blob:|data:)/i.test(rawStr);
    const abs = isBlobOrData ? rawStr : core.resolve(rawStr);
    const baseUrl = isBlobOrData ? core.currentUrl() : abs;
    const isModule = !!(options && options.type === "module");
    const blobUrl = buildBootstrapBlob(core, baseUrl);
    const w = new RealWorker(blobUrl, options);
    const target = shared ? w.port : w;
    const wsConns = new Map();
    target.addEventListener("message", (e) => {
      const d = e.data;
      if (!d || !d.__swfw) return;
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (d.kind === "net-request") {
        core.bridge.request(d.url, d.opts || {}).then(
          (res) => target.postMessage({ __swfw: 1, kind: "net-response", id: d.id, url: res.url, status: res.status, statusText: res.statusText, headers: res.headers, body: res.body }, res.body instanceof ArrayBuffer ? [res.body] : []),
          (err) => target.postMessage({ __swfw: 1, kind: "net-response", id: d.id, error: String(err) })
        );
      } else if (d.kind === "ws-open") {
        const wsHeaders = core.wsHeadersFor ? core.wsHeadersFor(d.url) : [];
        const conn = core.bridge.wsOpen(d.url, d.protocols || [], wsHeaders, (ev) => {
          if (ev.event === "close") wsConns.delete(d.id);
          try {
            const msg = {
              __swfw: 1,
              kind: "ws-event",
              id: d.id,
              event: ev.event,
              protocol: ev.protocol,
              extensions: ev.extensions,
              data: ev.data,
              code: ev.code,
              reason: ev.reason,
              error: ev.error,
            };
            target.postMessage(msg, ev.data instanceof ArrayBuffer ? [ev.data] : []);
          } catch {}
        });
        wsConns.set(d.id, conn);
      } else if (d.kind === "ws-send") {
        const conn = wsConns.get(d.id);
        if (conn) conn.send(d.data);
      } else if (d.kind === "ws-close") {
        const conn = wsConns.get(d.id);
        if (conn) { conn.close(d.code, d.reason); wsConns.delete(d.id); }
      }
    });
    if (!shared && typeof w.terminate === "function") {
      const origTerm = w.terminate.bind(w);
      w.terminate = () => {
        for (const c of wsConns.values()) { try { c.close(1001, ""); } catch {} }
        wsConns.clear();
        try { win.URL.revokeObjectURL(blobUrl); } catch {}
        return origTerm();
      };
    }
    if (shared && target.start) target.start();
    (async () => {
      let code = "";
      try {
        if (isBlobOrData && core.realFetch) {
          code = await core.realFetch(rawStr).then((r) => r.text());
        } else {
          code = await fetchText(core, abs);
        }
        code = await inlineImports(core, code, baseUrl, 0);
        code = core.rewrite(code, { module: isModule, baseUrl });
      } catch {}
      try { target.postMessage({ __swfw: 1, kind: "load-source", code, module: isModule }); } catch {}
    })();
    return w;
  };
  Ctor.prototype = RealWorker.prototype;
  return Ctor;
}

async function fetchText(core, url) {
  const res = await core.bridge.request(url, {});
  try { return new core.realWindow.TextDecoder().decode(new Uint8Array(res.body || new ArrayBuffer(0))); } catch { return ""; }
}

async function inlineImports(core, code, baseUrl, depth) {
  if (depth > 6 || !code) return code;
  const re = /importScripts\s*\(\s*(['"])([^'"\\]+)\1\s*\)/g;
  const found = [];
  let m;
  while ((m = re.exec(code))) {
    let abs;
    try { abs = new core.realWindow.URL(m[2], baseUrl).href; } catch { continue; }
    found.push({ match: m[0], abs });
  }
  for (const f of found) {
    try {
      let sub = await fetchText(core, f.abs);
      sub = await inlineImports(core, sub, f.abs, depth + 1);
      code = code.split(f.match).join(";\n" + sub + ";\n");
    } catch {}
  }
  return code;
}

function buildBootstrapBlob(core, absUrl) {
  const head = 'self.__swfBase=' + JSON.stringify(absUrl) + ';\n' + WORKER_PRELUDE + '\n';
  const blob = new core.realWindow.Blob([head], { type: "application/javascript" });
  return core.realWindow.URL.createObjectURL(blob);
}

export function makeImportScripts(core) {
  return function importScripts(...urls) {
    for (const u of urls) {
      try {
        const abs = core.resolve(String(u));
        const xhr = new core.realWindow.XMLHttpRequest();
        xhr.open("GET", abs, false);
        xhr.send();
        core.realWindow.eval(core.rewrite(xhr.responseText));
      } catch {}
    }
  };
}
