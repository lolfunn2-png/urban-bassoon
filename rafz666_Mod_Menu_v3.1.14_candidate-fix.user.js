// ==UserScript==
// @name         rafz666 Mod Menu - NFS Underground 2 Revived
// @namespace    https://rafz666.local/
// @version      3.1.14
// @description  rafz666: v3.1.14 diagnostic candidate fix; validates exposed __nfsu2 memories before local Free Roam edits. No network calls, no save edits.
// @match        https://nfsu2.xyz/*
// @match        https://www.nfsu2.xyz/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
/* rafz666 Mod Menu: everything runs inside the page's own memory, nothing is sent anywhere and no save file is touched.
   Effects reset when the page is refreshed (the saved NOS refill choice is kept in localStorage).
   To use it on another host (for example your own server) add one more "// @match https://your-host/*" line above. */

/* ===== config ===== */
const RAFZ_ALLOW_ONLINE = false;  // Kept OFF: this game has real online races with other players, and live-memory
// patches that also work there are a multiplayer cheat, not a single-player tweak. Only local Free Roam (flow 6, kind 0) is allowed.
const RAFZ_WORKER_HOOK = true;    // hooks the game's Web Workers; set to false if the game stops loading.

/* The game listens to the keyboard on window and can swallow Backspace typed into the menu.
   This listener runs first (document-start) and hides key events coming from the menu from the game. */
(function rafzProtectMenuTyping() {
  const kill = e => {
    try {
      const t = e.target;
      if (t && t.id === 'rafz666-overlay' && e.key !== 'F6') e.stopImmediatePropagation();
    } catch (_) {}
  };
  for (const n of ['keydown', 'keyup', 'keypress']) { try { window.addEventListener(n, kill, true); } catch (_) {} }
})();

/* ===== engine part 1: finds the game's memory (WebAssembly.Memory / SharedArrayBuffer) ===== */
const RAFZ_MEM = (() => {
  /* V2.0.5: multi-route capture of the game's memory (WebAssembly.Memory OR its SharedArrayBuffer).
     Routes: Memory constructor, grow(), instantiate imports/exports, Worker messages (both directions),
     new SharedArrayBuffer, Atomics.* calls on the main thread, and a periodic scan of page globals.
     Size/shared checks are lazy. Diagnostics are exposed through describe(). */
  const entry = { hooked:false, error:'', captures:0, address:0x838441, seen:[], n:{ctor:0,grow:0,inst:0,posts:0,workers:0,sab:0,atom:0,glob:0,wh:0,whErr:0,relay:0}, bootKeys:'', t0:0, rs:'', wk:[], sig:[], wins:[] };
  const list = entry.seen;
  const G = (typeof globalThis!=='undefined') ? globalThis : window;
  try { entry.t0 = Math.round(performance.now()); entry.rs = (typeof document!=='undefined' && document.readyState) || '?'; } catch(_) {}
  const hasSAB = typeof SharedArrayBuffer !== 'undefined';
  const isMem = o => { try { return typeof WebAssembly!=='undefined' && o instanceof WebAssembly.Memory; } catch(_) { return false; } };
  const isSAB = o => { try { return Object.prototype.toString.call(o) === '[object SharedArrayBuffer]'; } catch(_) { return false; } };
  const isShared = m => { try { return isSAB(m.buffer); } catch(_) { return false; } };
  const big = m => { try { return m.buffer.byteLength > entry.address; } catch(_) { return false; } };
  function note(m, via) {
    try {
      if (!isMem(m) || list.some(x => x.m === m)) return;
      if (list.length >= 16) list.shift();
      list.push({ m, via }); entry.captures++;
    } catch(_) {}
  }
  function noteBuf(b, via) {
    try {
      if (!isSAB(b) || b.byteLength <= entry.address) return;
      if (list.some(x => { try { return x.m.buffer === b; } catch(_) { return false; } })) return;
      if (list.length >= 16) list.shift();
      list.push({ m:{ buffer:b, __pseudo:true }, via }); entry.captures++;
    } catch(_) {}
  }
  function scan(o, depth, via) {
    try {
      if (!o || typeof o !== 'object' || depth > 3) return;
      if (isMem(o)) { note(o, via || 'scan'); return; }
      if (isSAB(o)) { noteBuf(o, via || 'scan'); return; }
      if (ArrayBuffer.isView(o)) { if (isSAB(o.buffer)) noteBuf(o.buffer, via || 'scan'); return; }
      if (o instanceof ArrayBuffer) return;
      if (typeof EventTarget !== 'undefined' && o instanceof EventTarget) return;
      const keys = Object.keys(o).slice(0, 64);
      for (const k of keys) {
        let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch(_) { continue; }
        if (!d || !('value' in d)) continue;
        const v = d.value;
        if (v && typeof v === 'object') scan(v, depth + 1, via);
      }
    } catch(_) {}
  }
  Object.defineProperty(entry, 'memory', { enumerable:true, get() {
    const x = list.find(e => isShared(e.m) && big(e.m)); return x ? x.m : null; } });
  Object.defineProperty(entry, 'fallback', { enumerable:true, get() {
    const c = list.filter(e => big(e.m)).sort((a, b) => b.m.buffer.byteLength - a.m.buffer.byteLength)[0]; return c ? c.m : null; } });
  try { Object.defineProperty(G, '__rafzLive', { value:entry, configurable:true }); } catch(_) {}
  entry.foreign = () => {
    const out = [], seenW = new Set();
    const tryWin = w => { try { if (!w || w === G || seenW.has(w)) return; seenW.add(w); const o = w.__rafzLive; if (o && o !== entry && o.seen) for (const x of o.seen) out.push(x); } catch(_) {} };
    try { for (let i = 0; i < G.frames.length; i++) tryWin(G.frames[i]); } catch(_) {}
    try { tryWin(G.opener); } catch(_) {}
    try { tryWin(G.parent); } catch(_) {}
    try { tryWin(G.top); } catch(_) {}
    try { entry.wins.forEach(tryWin); } catch(_) {}
    return out;
  };
  try {
    const ow = G.open;
    if (typeof ow === 'function') G.open = function () { const w = ow.apply(this, arguments); try { if (w && entry.wins.length < 6) entry.wins.push(w); } catch(_) {} return w; };
  } catch(_) {}
  // V3.1.3: the game exposes its own debug object at window.__nfsu2 (Emscripten build: __nfsu2.module.wasmMemory /
  // __nfsu2.memory / __nfsu2.game.proc.memory). Reading it directly is far simpler and more future-proof than hooking
  // every possible JS API that could construct the memory - try this FIRST, before any of the hook-based candidates.
  function nfsu2Mems() {
    // V3.1.4: collect EVERY distinct buffer reachable from window.__nfsu2 (not just the first one), tagged with
    // where it came from. The real game/guest RAM and a small unrelated module (UI/photo/lobby, ~32MB) can both be
    // WebAssembly.Memory objects here - pointerContext() already tries every candidate in turn and keeps whichever
    // one actually contains a valid car, so returning them ALL (biggest first) lets that existing logic pick right.
    const out = [];
    try {
      const N = G.__nfsu2; if (!N || typeof N !== 'object') return out;
      const seen = new Set();
      const add = (b, label) => {
        try {
          if (!b || typeof b.byteLength !== 'number' || b.byteLength <= entry.address || seen.has(b)) return;
          seen.add(b); out.push({ buffer: b, __nfsu2From: label, bytes: b.byteLength });
        } catch (_) {}
      };
      try { add(N.memory && N.memory.buffer, 'memory'); } catch (_) {}
      try { add(N.module && N.module.wasmMemory && N.module.wasmMemory.buffer, 'module.wasmMemory'); } catch (_) {}
      try { add(N.game && N.game.proc && N.game.proc.memory && N.game.proc.memory.buffer, 'game.proc.memory'); } catch (_) {}
      try { add(N.session && N.session.proc && N.session.proc.memory && N.session.proc.memory.buffer, 'session.proc.memory'); } catch (_) {}
    } catch (_) {}
    return out.sort((a, b) => b.bytes - a.bytes);
  }
  entry.nfsu2Mems = nfsu2Mems;
  entry.candidates = () => {
    // Include memories explicitly exposed by the game's __nfsu2 debug bridge.
    // These are candidates only: pointerContext() still validates flow/kind,
    // player/car pointers and vehicle data before any modification is allowed.
    const exposed = nfsu2Mems().map(x => ({ m:x, via:'__nfsu2:' + x.__nfsu2From }));
    const all = list.concat(entry.foreign(), exposed);
    const seen = new Set();
    return all
      .filter(e => {
        try {
          const b = e && e.m && e.m.buffer;
          if (!b || b.byteLength <= entry.address || seen.has(b)) return false;
          seen.add(b);
          return true;
        } catch (_) { return false; }
      })
      .sort((a, b) =>
        (isShared(b.m) - isShared(a.m)) ||
        (b.m.buffer.byteLength - a.m.buffer.byteLength)
      )
      .map(e => e.m);
  };
  entry.describe = () => 'hook=' + (entry.hooked ? 'ok' : 'FAIL') + ' nfsu2mem=[' + nfsu2Mems().map(x => x.__nfsu2From + ' ' + Math.round(x.bytes / 1048576) + 'MB').join(', ') + ']' + ' t=' + entry.t0 + 'ms/' + entry.rs +
    ' top=' + (G.top === G) + ' fr=' + (function () { try { return G.frames.length; } catch(_) { return '?'; } })() + ' opener=' + (function () { try { return !!G.opener; } catch(_) { return '?'; } })() + ' iso=' + G.crossOriginIsolated +
    ' foreign=' + entry.foreign().length +
    ' memories=' + list.length +
    (list.length ? ' [' + list.map(e => (isShared(e.m) ? 'shared ' : 'plain ') + Math.round(e.m.buffer.byteLength / 1048576) + 'MB via ' + e.via).join(', ') + ']' : '') +
    ' n=' + Object.entries(entry.n).map(([k, v]) => k + v).join(',') +
    (entry.bootKeys ? ' boot{' + entry.bootKeys + '}' : '') +
    (entry.wk.length ? ' wk[' + entry.wk.join('; ') + ']' : '') +
    ' sw=' + (entry.n.sw||0) + '/h' + (entry.n.swh||0) + '/e' + (entry.n.swhErr||0) + (entry.swk && entry.swk.length ? ' swk[' + entry.swk.join('; ') + ']' : '') +
    (entry.sig.length ? ' msg{' + entry.sig.join(' / ') + '}' : '') +
    (entry.error ? ' err=' + entry.error : '');
  try {
    if (typeof WebAssembly !== 'undefined' && WebAssembly.Memory) {
      // 1) Memory constructor
      const NativeMemory = WebAssembly.Memory;
      let proxy;
      proxy = new Proxy(NativeMemory, {
        construct(target, args, newTarget) {
          const memory = Reflect.construct(target, args, newTarget === proxy ? target : newTarget);
          entry.n.ctor++; note(memory, 'ctor');
          return memory;
        }
      });
      try { WebAssembly.Memory = proxy; } catch (e) { entry.error = 'ctor:' + e; }
      entry.hooked = WebAssembly.Memory === proxy;
      // 2) grow()
      try {
        const P = NativeMemory.prototype, og = P.grow;
        P.grow = function (...a) { entry.n.grow++; note(this, 'grow'); return og.apply(this, a); };
      } catch (e) { entry.error += ' grow:' + e; }
      // 3) instantiate / instantiateStreaming / new Instance
      for (const name of ['instantiate', 'instantiateStreaming']) {
        try {
          const orig = WebAssembly[name];
          if (typeof orig !== 'function') continue;
          WebAssembly[name] = function (src, imports) {
            entry.n.inst++; scan(imports, 0, 'import');
            const p = orig.apply(this, arguments);
            return p && p.then ? p.then(r => {
              try { const inst = (r && r.instance) ? r.instance : r; scan(inst && inst.exports, 0, 'export'); } catch(_) {}
              return r;
            }) : p;
          };
        } catch (e) { entry.error += ' ' + name + ':' + e; }
      }
      try {
        const NativeInstance = WebAssembly.Instance;
        let iproxy;
        iproxy = new Proxy(NativeInstance, {
          construct(target, args, newTarget) {
            entry.n.inst++; scan(args[1], 0, 'import');
            const inst = Reflect.construct(target, args, newTarget === iproxy ? target : newTarget);
            scan(inst.exports, 0, 'export');
            return inst;
          }
        });
        WebAssembly.Instance = iproxy;
      } catch (e) { entry.error += ' Instance:' + e; }
    } else entry.error = 'WebAssembly.Memory is unavailable';
  } catch (error) { entry.error = String(error); }
  // Code injected at the top of every classic Worker (and nested Workers). Must be self-contained.
  function rafzWorkerPrelude(cfg) {
    try {
      var ADDR = cfg.addr, HREF = cfg.href, sent = new Set(), mems = [];
      var abs = function (u) { try { return new URL(String(u), HREF).href; } catch (e) { return u; } };
      var isSAB = function (o) { return typeof SharedArrayBuffer !== 'undefined' && o instanceof SharedArrayBuffer; };
      var isMem = function (o) { try { return o instanceof WebAssembly.Memory; } catch (e) { return false; } };
      var send = function (x) { try { self.postMessage({ __rafz: 1, mem: x }); } catch (e) {} };
      var offer = function (m) {
        try {
          var b = isMem(m) ? m.buffer : m;
          if (!isSAB(b) || b.byteLength <= ADDR || sent.has(b)) return;
          sent.add(b); send(isMem(m) ? m : b);
        } catch (e) {}
      };
      var track = function (m) { if (isMem(m) && mems.indexOf(m) < 0) { mems.push(m); offer(m); } };
      var scan = function (o, d) {
        try {
          if (!o || typeof o !== 'object' || d > 3) return;
          if (isMem(o)) { track(o); return; }
          if (isSAB(o)) { offer(o); return; }
          if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer) return;
          var ks = Object.keys(o).slice(0, 64);
          for (var i = 0; i < ks.length; i++) {
            var ds = Object.getOwnPropertyDescriptor(o, ks[i]);
            if (ds && 'value' in ds && ds.value && typeof ds.value === 'object') scan(ds.value, d + 1);
          }
        } catch (e) {}
      };
      // keep relative URLs working although the worker now runs from a blob: URL
      try { Object.defineProperty(self, 'location', { value: new URL(HREF), configurable: true }); } catch (e) {}
      try { var oi = self.importScripts; self.importScripts = function () { return oi.apply(self, Array.prototype.map.call(arguments, abs)); }; } catch (e) {}
      try { var of = self.fetch; self.fetch = function (i, o) { if (typeof i === 'string' || i instanceof URL) i = abs(i); return of.call(self, i, o); }; } catch (e) {}
      try { if (typeof XMLHttpRequest !== 'undefined') { var xo = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u) { var a = Array.prototype.slice.call(arguments); a[1] = abs(u); return xo.apply(this, a); }; } } catch (e) {}
      // WebAssembly.Memory constructor / grow / instantiate
      try {
        var NM = WebAssembly.Memory, mp;
        mp = new Proxy(NM, { construct: function (t, a, nt) { var m = Reflect.construct(t, a, nt === mp ? t : nt); track(m); return m; } });
        WebAssembly.Memory = mp;
        var og = NM.prototype.grow;
        NM.prototype.grow = function () { var r = og.apply(this, arguments); track(this); offer(this); return r; };
        ['instantiate', 'instantiateStreaming'].forEach(function (n) {
          var orig = WebAssembly[n]; if (typeof orig !== 'function') return;
          WebAssembly[n] = function (s, imp) {
            scan(imp, 0);
            var p = orig.apply(this, arguments);
            return p && p.then ? p.then(function (r) { try { scan((r && r.instance ? r.instance : r).exports, 0); } catch (e) {} return r; }) : p;
          };
        });
      } catch (e) {}
      // Atomics on a big shared buffer reveal the game memory (self-removing)
      try {
        var names = ['store', 'load', 'add', 'sub', 'and', 'or', 'xor', 'exchange', 'compareExchange', 'notify', 'wait'], origs = {}, done = false;
        names.forEach(function (n) {
          var f = Atomics[n]; if (typeof f !== 'function') return; origs[n] = f;
          Atomics[n] = function (ta) {
            if (!done) {
              try { var b = ta && ta.buffer; if (isSAB(b) && b.byteLength > ADDR) { done = true; offer(b); names.forEach(function (k) { if (origs[k]) Atomics[k] = origs[k]; }); } } catch (e) {}
            }
            return f.apply(this, arguments);
          };
        });
      } catch (e) {}
      // memories can also grow from inside wasm: re-check periodically
      try { var tries = 0, tm = setInterval(function () { mems.forEach(offer); if (++tries > 120) clearInterval(tm); }, 1500); } catch (e) {}
      // nested workers: inject the same prelude and relay our messages upwards
      try {
        if (typeof Worker !== 'undefined') {
          var NW = self.Worker, wp;
          wp = new Proxy(NW, { construct: function (t, a, nt) {
            var args = a;
            try {
              var u = abs(a[0]);
              if (!/^data:/.test(u)) {
                var pre = '(' + rafzWorkerPrelude.toString() + ')(' + JSON.stringify({ href: u, addr: ADDR }) + ');';
                if (a[1] && a[1].type === 'module') {
                  var pu = URL.createObjectURL(new Blob([pre], { type: 'text/javascript' }));
                  var mc = 'import ' + JSON.stringify(pu) + ';\nimport ' + JSON.stringify(u) + ';';
                  args = [URL.createObjectURL(new Blob([mc], { type: 'text/javascript' })), a[1]];
                } else {
                  args = [URL.createObjectURL(new Blob([pre + 'importScripts(' + JSON.stringify(u) + ');'], { type: 'text/javascript' })), a[1]];
                }
              }
            } catch (e) { args = a; }
            var w;
            try { w = Reflect.construct(t, args, nt === wp ? t : nt); } catch (e) { w = Reflect.construct(t, a, nt === wp ? t : nt); }
            try { w.addEventListener('message', function (ev) { var d = ev.data; if (d && d.__rafz) { try { self.postMessage(d); } catch (e) {} } }); } catch (e) {}
            return w;
          } });
          self.Worker = wp;
        }
      } catch (e) {}
    } catch (e) {}
  }
  // 4) Worker messages (to and from workers) + optional injection of the prelude above
  try {
    if (typeof Worker !== 'undefined') {
      const op = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (msg, ...rest) {
        entry.n.posts++;
        try { if (!entry.bootKeys && msg && typeof msg === 'object' && msg.cfg) entry.bootKeys = Object.keys(msg).slice(0, 14).join('|'); } catch(_) {}
        try { if (msg && typeof msg === 'object' && !ArrayBuffer.isView(msg) && entry.sig.length < 6) { const sg = Object.keys(msg).slice(0, 5).join('|').slice(0, 40); if (sg && !entry.sig.includes(sg)) entry.sig.push(sg); } } catch(_) {}
        scan(msg, 0, 'post');
        return op.call(this, msg, ...rest);
      };
      const NativeWorker = G.Worker;
      let wproxy;
      wproxy = new Proxy(NativeWorker, {
        construct(target, args, newTarget) {
          entry.n.workers++;
          const nt = newTarget === wproxy ? target : newTarget;
          let w = null;
          let href = '', isMod = !!(args[1] && args[1].type === 'module');
          try { href = new URL(String(args[0]), location.href).href; } catch (_) { href = String(args[0]).slice(0, 40); }
          try { if (entry.wk.length < 4) entry.wk.push((isMod ? 'module' : 'classic') + ':' + (/^(data|blob):/.test(href) ? href.slice(0, 5) + '..' : href.replace(/^https?:\/\/[^/]+/, '').slice(-34))); } catch (_) {}
          if (RAFZ_WORKER_HOOK && href && !/^data:/.test(href)) {
            try {
              const pre = '(' + rafzWorkerPrelude.toString() + ')(' + JSON.stringify({ href, addr:entry.address }) + ');';
              let blobUrl;
              if (isMod) {
                const pu = URL.createObjectURL(new Blob([pre], { type:'text/javascript' }));
                blobUrl = URL.createObjectURL(new Blob(['import ' + JSON.stringify(pu) + ';\nimport ' + JSON.stringify(href) + ';'], { type:'text/javascript' }));
              } else {
                blobUrl = URL.createObjectURL(new Blob([pre + 'importScripts(' + JSON.stringify(href) + ');'], { type:'text/javascript' }));
              }
              w = Reflect.construct(target, [blobUrl, args[1]], nt);
              entry.n.wh++;
            } catch (e) { entry.n.whErr++; w = null; entry.error = (entry.error + ' wh:' + e).slice(-160); }
          }
          if (!w) w = Reflect.construct(target, args, nt);
          try { w.addEventListener('message', e => { if (e.data && e.data.__rafz) entry.n.relay++; scan(e.data, 0, 'worker'); }); } catch(_) {}
          return w;
        }
      });
      G.Worker = wproxy;
    }
  } catch (e) { entry.error += ' Worker:' + e; }
  // 4b) SharedWorker - a DIFFERENT constructor from Worker, used for workers shared across tabs/pages. If the game's
  // worker files (game-worker, io-worker, net/worker, render-worker...) are SharedWorkers rather than plain Workers,
  // our Worker hook above would never see them at all - this is the one thing we have never checked for before.
  try {
    if (typeof SharedWorker !== 'undefined') {
      const NativeSW = G.SharedWorker;
      let swproxy;
      swproxy = new Proxy(NativeSW, {
        construct(target, args, newTarget) {
          entry.n.sw = (entry.n.sw || 0) + 1;
          const nt = newTarget === swproxy ? target : newTarget;
          let href = '', isMod = !!(args[1] && args[1].type === 'module');
          try { href = new URL(String(args[0]), location.href).href; } catch (_) { href = String(args[0]).slice(0, 40); }
          try { if (!entry.swk) entry.swk = []; if (entry.swk.length < 6) entry.swk.push((isMod ? 'module' : 'classic') + ':' + (/^(data|blob):/.test(href) ? href.slice(0, 5) + '..' : href.replace(/^https?:\/\/[^/]+/, '').slice(-34))); } catch (_) {}
          let w = null;
          if (RAFZ_WORKER_HOOK && href && !/^data:/.test(href)) {
            try {
              const pre = '(' + rafzWorkerPrelude.toString() + ')(' + JSON.stringify({ href, addr: entry.address }) + ');';
              let blobUrl;
              if (isMod) {
                const pu = URL.createObjectURL(new Blob([pre], { type: 'text/javascript' }));
                blobUrl = URL.createObjectURL(new Blob(['import ' + JSON.stringify(pu) + ';\nimport ' + JSON.stringify(href) + ';'], { type: 'text/javascript' }));
              } else {
                blobUrl = URL.createObjectURL(new Blob([pre + 'importScripts(' + JSON.stringify(href) + ');'], { type: 'text/javascript' }));
              }
              w = Reflect.construct(target, [blobUrl, args[1]], nt);
              entry.n.swh = (entry.n.swh || 0) + 1;
            } catch (e) { entry.n.swhErr = (entry.n.swhErr || 0) + 1; w = null; entry.error = (entry.error + ' swh:' + e).slice(-160); }
          }
          if (!w) w = Reflect.construct(target, args, nt);
          try { w.port.addEventListener('message', e => { if (e.data && e.data.__rafz) entry.n.relay++; scan(e.data, 0, 'sharedworker'); }); w.port.start && w.port.start(); } catch (_) {}
          return w;
        }
      });
      G.SharedWorker = swproxy;
    }
  } catch (e) { entry.error += ' SharedWorker:' + e; }
  // 5) new SharedArrayBuffer(...) of game-memory size
  try {
    if (hasSAB) {
      const NativeSAB = G.SharedArrayBuffer;
      let sproxy;
      sproxy = new Proxy(NativeSAB, {
        construct(target, args, newTarget) {
          const b = Reflect.construct(target, args, newTarget === sproxy ? target : newTarget);
          entry.n.sab++; noteBuf(b, 'sab-ctor');
          return b;
        }
      });
      G.SharedArrayBuffer = sproxy;
    }
  } catch (e) { entry.error += ' SAB:' + e; }
  // 6) Atomics.* on the main thread reveal the shared buffer (self-removing)
  try {
    if (typeof Atomics !== 'undefined' && hasSAB) {
      const names = ['store', 'load', 'add', 'sub', 'and', 'or', 'xor', 'exchange', 'compareExchange', 'notify', 'wait'];
      const origs = {};
      let done = false;
      const restore = () => { for (const n of names) if (origs[n]) { try { Atomics[n] = origs[n]; } catch(_) {} } };
      for (const n of names) {
        const orig = Atomics[n]; if (typeof orig !== 'function') continue;
        origs[n] = orig;
        Atomics[n] = function (ta) {
          if (!done) {
            try {
              const b = ta && ta.buffer;
              if (b && isSAB(b) && b.byteLength > entry.address) { entry.n.atom++; noteBuf(b, 'atomics'); done = true; restore(); }
            } catch(_) {}
          }
          return orig.apply(this, arguments);
        };
      }
    }
  } catch (e) { entry.error += ' Atomics:' + e; }
  // 7) periodic scan of page globals (data properties only; never invokes getters)
  try {
    let tries = 0;
    const SKIP = new Set(['window','self','top','parent','frames','opener','location','history','navigator','localStorage','sessionStorage','chrome','external','performance','screen','document']);
    const timer = setInterval(() => {
      if (entry.memory || ++tries > 90) { clearInterval(timer); return; }
      try {
        entry.n.glob++;
        for (const k of Object.keys(G)) {
          if (SKIP.has(k)) continue;
          let d; try { d = Object.getOwnPropertyDescriptor(G, k); } catch(_) { continue; }
          if (!d || !('value' in d) || !d.value || typeof d.value !== 'object') continue;
          scan(d.value, 1, 'global:' + k);
        }
      } catch(_) {}
    }, 1500);
  } catch (e) { entry.error += ' globals:' + e; }
  return entry;
})();

/* ===== engine part 2: reads and writes the car (boost, top speed, NOS, tires, speed cap) ===== */
const RAFZ_LIVE = (() => {
   const PLAYER=0x00d00000, FLOW=0x008654a4, KIND=0x0089e7b0;
   const NOS_FULL=0x454, NOS_LEFT=0x45c, TORQUE=0x230, PI_NOS=0x2dc, PHYS_TORQUE=0x200;
   const state={nos:false,boost:1,status:'Start Free Roam with any car',reads:0,
     refills:0,applied:0,error:'',why:'',flow:null,kind:null,carType:null,vehicle:'',eligible:null,nosNote:'',nosFull:0,nosLeft:0,nosFix:null,nosTest:{running:false,idx:-1,next:0,label:''},topSpeed:1,gearNote:'',scalar:{nosDur:1,nosPow:1,gripA:1,gripB:1,redline:1,tireP1:1,tireP2:1,tireP3:1,tireK:1,tireD:1,speedCap:1},scalarNote:{nosDur:'',nosPow:'',gripA:'',gripB:'',redline:'',tireP1:'',tireP2:'',tireP3:'',tireK:'',tireD:'',speedCap:''}};
   let memo=null;
   const allowed=new Set([1,1.10,1.20,1.5,2,3]);
   const near=(a,b)=>Math.abs(a-b)<=0.0005*Math.max(1,Math.abs(a),Math.abs(b));
   // ---- V3.1.5: the game's own fixed addresses (FLOW/KIND/PLAYER) can go stale after a game update, even though the
   // internal layout of a car's performance block (gear ratios -> redline pair -> torque curve) stays the same (same
   // compiled struct, just placed somewhere else in memory). This scans for that unmistakable byte pattern directly,
   // with no dependency on any fixed address, and is used only when the normal fixed-address chain fails.
   let scanCache=null, scanCooldown=0, scanAttempts=0;
   function f32view(memory){ try{ return new Float32Array(memory.buffer); }catch(_){ return null; } }
   function scanDiag(memory,capMs){
     const f32=f32view(memory); const t0=Date.now();
     if(!f32)return {timedOut:false,error:'no f32 view',gearRuns:0,maxLen:0,torqueFound:0,redlineFound:0,both:0,samples:[]};
     const n=f32.length;
     let gearRuns=0,maxLen=0,torqueFound=0,redlineFound=0,both=0;
     const samples=[];
     for(let i=0;i+4<=n;i++){
       if((i&0x3FFFFF)===0&&Date.now()-t0>capMs)return {timedOut:true,gearRuns,maxLen,torqueFound,redlineFound,both,samples,ms:Date.now()-t0,scannedWords:i,totalWords:n};
       const f0=f32[i];
       if(!(f0>=0.25&&f0<=9))continue;
       let len=1,prev=f0;
       while(len<8&&i+len<n){
         const f=f32[i+len];
         if(!(f>=0.25&&f<=9&&f<prev&&prev/f>=1.04&&prev/f<=2.6))break;
         prev=f;len++;
       }
       if(len<4)continue;
       gearRuns++;if(len>maxLen)maxLen=len;
       const gi=i+len;
       let torqueI=-1;
       for(let g=0;g<=16&&gi+g+9<=n;g++){
         const a=gi+g; let okc=true,mx=-Infinity,mi=-1;
         for(let k=0;k<9;k++){const f=f32[a+k];if(!(f>=0&&f<1000)){okc=false;break;}if(f>mx){mx=f;mi=k;}}
         if(okc&&mi>0&&mi<8&&f32[a]<mx*1.5){torqueI=a;break;}
       }
       if(torqueI>=0)torqueFound++;
       let redlineOK=false;
       for(let g=0;g<=16&&gi+g+2<=n;g++){
         const r1=f32[gi+g],r2=f32[gi+g+1];
         if(r1>=2000&&r1<=20000&&r2>=2000&&r2<=20000){const rr=r1/r2;if(rr>=0.6&&rr<=1.3){redlineOK=true;break;}}
       }
       if(redlineOK)redlineFound++;
       if(torqueI>=0&&redlineOK)both++;
       if(samples.length<12)samples.push({off:'0x'+(i*4).toString(16),len,gearVals:Array.from({length:len},(_,k)=>+f32[i+k].toPrecision(4)),torqueOff:torqueI>=0?'0x'+(torqueI*4).toString(16):null,redlineOK});
     }
     return {timedOut:false,gearRuns,maxLen,torqueFound,redlineFound,both,samples,ms:Date.now()-t0,scannedWords:n,totalWords:n};
   }
   function scanOnce(memory){
     const f32=f32view(memory); if(!f32)return null;
     const n=f32.length,size=n*4;
     const ok=(a,l=4)=>Number.isSafeInteger(a)&&a>=0&&l>0&&a+l<=size;
     const curveIdxAt=i=>{ if(i<0||i+9>n)return null; let okc=true; const c=new Array(9); for(let k=0;k<9;k++){const f=f32[i+k];if(!(f>=0&&f<1000)){okc=false;break;}c[k]=f;} return okc?c:null; };
     let best=null;
     for(let i=0;i+4<=n;i++){
       const f0=f32[i];
       if(!(f0>=0.25&&f0<=9))continue;
       let len=1,prev=f0;
       while(len<8&&i+len<n){
         const f=f32[i+len];
         if(!(f>=0.25&&f<=9&&f<prev&&prev/f>=1.04&&prev/f<=2.6))break;
         prev=f;len++;
       }
       if(len<4)continue;
       const gi=i+len;
       const curveCands=[];
       for(let g=0;g<=16&&gi+g+9<=n;g++){
         const a=gi+g,c=curveIdxAt(a);
         if(c){ let mx=-Infinity,mi=-1; for(let k=0;k<9;k++)if(c[k]>mx){mx=c[k];mi=k;} if(mi>0&&mi<8&&c[0]<mx*1.5)curveCands.push({a,g}); }
       }
       if(!curveCands.length)continue;
       const preceded=curveCands.filter(x=>x.a-1>=0&&Math.abs(f32[x.a-1])<5);
       const pick=(preceded.length?preceded:curveCands).sort((a,b)=>a.g-b.g)[0];
       const torqueI=pick.a;
       let redlineOK=false;
       for(let g=0;gi+g+2<=torqueI;g++){
         const r1=f32[gi+g],r2=f32[gi+g+1];
         if(r1>=2000&&r1<=20000&&r2>=2000&&r2<=20000){const rr=r1/r2;if(rr>=0.6&&rr<=1.3){redlineOK=true;break;}}
       }
       if(!redlineOK)continue;
       const pi=torqueI*4-TORQUE;
       if(pi<0||!ok(pi+PI_NOS,4))continue;
       if(!best||len>best.gearLen)best={pi,torqueI,gearLen:len};
       if(best.gearLen>=6)break;
     }
     if(!best)return null;
     const refIdx=best.torqueI;
     const refCurve=Array.from({length:9},(_,k)=>f32[refIdx+k]);
     let physics=best.pi;
     for(let i=0;i+9<=n;i++){
       if(i===refIdx)continue;
       if(!near(f32[i],refCurve[0]))continue;
       let match=true;
       for(let k=1;k<9;k++){ if(!near(f32[i+k],refCurve[k])){match=false;break;} }
       if(match){physics=i*4-PHYS_TORQUE;break;}
     }
     return {pi:best.pi,physics,gearLen:best.gearLen,mirror:physics!==best.pi};
   }
   function scannedContext(memory){
     if(scanCache&&scanCache.memory===memory){
       const v=new DataView(memory.buffer);
       const c=Array.from({length:9},(_,i)=>v.getFloat32(scanCache.pi+TORQUE+i*4,true));
       if(validCurve(c))return {memory,v,car:scanCache.pi,pi:scanCache.pi,physics:scanCache.physics,carType:-1,mirror:scanCache.mirror,
         ok:(a,l=4)=>Number.isSafeInteger(a)&&a>=0&&l>0&&a+l<=v.byteLength};
       scanCache=null;
     }
     if(Date.now()<scanCooldown||scanAttempts>=5)return null;
     scanCooldown=Date.now()+5000;scanAttempts++;
     const found=scanOnce(memory);
     if(found)scanAttempts=0;
     if(!found)return null;
     scanCache={memory,pi:found.pi,physics:found.physics,mirror:found.mirror};
     const v=new DataView(memory.buffer);
     return {memory,v,car:found.pi,pi:found.pi,physics:found.physics,carType:-1,mirror:found.mirror,
       ok:(a,l=4)=>Number.isSafeInteger(a)&&a>=0&&l>0&&a+l<=v.byteLength};
   }

   // ---- V3.1.11: whole-memory before/after recorder. Makes NO assumption about data format or layout at all -
   // takes a full snapshot, then another a few seconds later while the player is actually driving, and reports
   // every region that changed, grouped into contiguous clusters (a real moving value - speed, position, RPM -
   // changes together with its neighbouring struct fields). This finds car/physics data even if its byte layout
   // or encoding has changed completely, since it never assumes any particular shape.
   let wholeSnap=null;
   function wholeRecordStart(memory){
     const f32=f32view(memory); if(!f32)return false;
     wholeSnap={memory,data:f32.slice(),t0:Date.now()};
     return true;
   }
   function wholeRecordDiff(memory){
     if(!wholeSnap||wholeSnap.memory!==memory)return {error:'call wholeRecordStart first, on the same memory'};
     const f32=f32view(memory); if(!f32)return {error:'no f32 view'};
     const before=wholeSnap.data,n=Math.min(before.length,f32.length);
     const changed=[]; // index -> true, bounded by MAX_CHANGED to avoid blowing up on an unrelated animated region
     const MAX_CHANGED=400000;
     for(let i=0;i<n;i++){
       const a=before[i],b=f32[i];
       if(a!==b&&!(Number.isNaN(a)&&Number.isNaN(b))){ changed.push(i); if(changed.length>MAX_CHANGED)break; }
     }
     // group into contiguous (or near-contiguous, small gaps allowed) clusters
     const GAP=8; // words
     const clusters=[];
     let cur=null;
     for(const i of changed){
       if(cur&&i-cur.end<=GAP){ cur.end=i; cur.count++; }
       else { if(cur)clusters.push(cur); cur={start:i,end:i,count:1}; }
     }
     if(cur)clusters.push(cur);
     clusters.sort((a,b)=>(b.end-b.start)-(a.end-a.start));
     const top=clusters.slice(0,30).map(c=>{
       const s=Math.max(0,c.start-1),e=Math.min(n-1,c.end+1);
       return {
         addr:'0x'+(c.start*4).toString(16),
         words:c.end-c.start+1,changedWords:c.count,
         before:Array.from({length:Math.min(e-s+1,24)},(_,k)=>+before[s+k].toPrecision(5)),
         after:Array.from({length:Math.min(e-s+1,24)},(_,k)=>+f32[s+k].toPrecision(5)),
       };
     });
     const seconds=Math.round((Date.now()-wholeSnap.t0)/1000);
     const result={seconds,totalChangedWords:changed.length,clusterCount:clusters.length,truncated:changed.length>MAX_CHANGED,clusters:top};
     wholeSnap=null;
     return result;
   }
   function pointerContext(){
     const cands=RAFZ_MEM.candidates();
     if(!cands.length){state.why='game memory not captured: '+RAFZ_MEM.describe();return null;}
     if(document.body?.dataset.phase!=='playing'){state.why='phase='+(document.body?.dataset.phase||'?')+', not playing yet';return null;}
     const whys=[];
     for(const m of cands){
       const r=tryMemory(m);if(r)return r;
       const fixedWhy=state.why;
       const sc=scannedContext(m);
       if(sc){state.why='';return sc;}
       whys.push('('+Math.round((m.buffer?m.buffer.byteLength:0)/1048576)+'MB) '+fixedWhy);
     }
     state.why=whys.slice(0,4).join(' | ')+' ['+cands.length+' memory candidate(s)]';
     return null;
   }
   function tryMemory(memory){
     const no=why=>{state.why=why;return null;};
     const v=new DataView(memory.buffer),size=v.byteLength;
     const ok=(addr,len=4)=>Number.isSafeInteger(addr)&&addr>0&&len>0&&addr+len<=size;
     const u32=addr=>v.getUint32(addr,true);
     const hx=n=>'0x'+(n>>>0).toString(16);
     if(!ok(FLOW)||!ok(KIND)||!ok(PLAYER))return no('addr out of range: size='+hx(size)+' (need >'+hx(PLAYER)+')');
     state.flow=u32(FLOW);state.kind=u32(KIND);
     if(!RAFZ_ALLOW_ONLINE&&(state.flow!==6||state.kind!==0))return no('not in local Free Roam (flow='+state.flow+', kind='+state.kind+')');
     const player=u32(PLAYER);
     if(!ok(player,8))return no('player ptr invalid: '+hx(player)+' (size '+hx(size)+')');
     const car=u32(player+4);
     if(!ok(car,0x470))return no('car ptr invalid: '+hx(car)+' player='+hx(player));
     const ride=u32(car+0x10),physics=u32(car+0x20);
     if(!ok(ride,0x350)||!ok(physics,0x2a4))return no('ride/physics invalid: ride='+hx(ride)+' phys='+hx(physics)+' car='+hx(car));
     const pi=ride+0x10;
     if(!ok(pi+TORQUE,36)||!ok(pi+PI_NOS))return no('perf block invalid: pi='+hx(pi));
     const carType=u32(ride);
     const mass=v.getFloat32(pi+0x140,true);
     if(carType>130||!Number.isFinite(mass)||mass<0.1||mass>500)return no('car sanity check failed (type='+carType+', mass='+mass+')');
     state.why='';
     return {memory,v,car,pi,physics,carType,ok};
   }
   function torque(c){return Array.from({length:9},(_,i)=>c.v.getFloat32(c.pi+TORQUE+i*4,true));}
   function validCurve(a){return a.length===9&&a.every(v=>Number.isFinite(v)&&v>=0&&v<1000);}
   function sameMemo(c){return memo&&memo.memory===c.memory&&memo.car===c.car&&memo.pi===c.pi;}
   function physCurve(c){return Array.from({length:9},(_,i)=>c.v.getFloat32(c.physics+PHYS_TORQUE+i*4,true));}
   function restore(c){
     if(!memo)return;
     if(c&&sameMemo(c)){
       const actual=torque(c);
       if(actual.every((x,i)=>near(x,memo.applied[i])))
         memo.original.forEach((x,i)=>c.v.setFloat32(c.pi+TORQUE+i*4,x,true));
       // V2.0.11: the game's physics keeps its own live copy of the torque curve (physics+0x200)
       if(c.mirror!==false&&memo.physOriginal&&c.ok(c.physics+PHYS_TORQUE,36)){
         const pc=physCurve(c);
         if(pc.every((x,i)=>near(x,Math.fround(memo.physOriginal[i]*memo.factor))))
           memo.physOriginal.forEach((x,i)=>c.v.setFloat32(c.physics+PHYS_TORQUE+i*4,x,true));
       }
     }
     memo=null;
   }
   function applyPhys(c){
     // Write the boosted curve into the physics copy too, but only when that copy
     // is proven to be a copy of this car's original curve.
     if(!memo||c.mirror===false||!c.ok(c.physics+PHYS_TORQUE,36))return;
     const cur=physCurve(c);
     if(!memo.physOriginal){
       if(!memo.original.every((x,i)=>near(x,cur[i])))return;
       memo.physOriginal=cur.slice();
     }
     const want=memo.physOriginal.map(v=>Math.fround(v*memo.factor));
     if(!validCurve(want))return;
     if(!want.every((x,i)=>near(x,cur[i])))want.forEach((x,i)=>c.v.setFloat32(c.physics+PHYS_TORQUE+i*4,x,true));
   }
   // ---- V2.0.15 (EXPERIMENTAL): top speed = stretch the gear table. Auto-detects a run of decreasing gear ratios in the
   // performance block (outside the torque curve) and divides it by the multiplier; the physics copy is kept in sync.
   let gearMemo=null;
   const GEAR_LO=0x1c0,GEAR_HI=0x340;
   function readRun(c,base,off,len){return Array.from({length:len},(_,i)=>c.v.getFloat32(base+off+i*4,true));}
   function findGears(c){
     let best=null;
     for(let off=GEAR_LO;off<GEAR_HI-12;off+=4){
       if(off>=TORQUE-0x1c&&off<TORQUE+0x28)continue;
       let len=0,prev=Infinity;
       while(len<8){
         const o=off+len*4;if(o>=GEAR_HI||(o>=TORQUE&&o<TORQUE+0x24))break;
         const a=c.pi+o;if(!c.ok(a,4))break;
         const f=c.v.getFloat32(a,true);
         if(!(Number.isFinite(f)&&f>=0.25&&f<=9&&f<prev&&(prev===Infinity||(prev/f>=1.04&&prev/f<=2.6))))break;
         prev=f;len++;
       }
       if(len>=4&&c.v.getFloat32(c.pi+off,true)>=1.5&&(!best||len>best.len))best={off,len};
     }
     return best;
   }
   function findInPhysics(c,seq){
     for(let o=0;o<0x800;o+=4){
       const a=c.physics+o;if(!c.ok(a,seq.length*4))break;
       let m=0;for(let i=0;i<seq.length;i++)if(near(c.v.getFloat32(a+i*4,true),seq[i]))m++;
       if(m===seq.length)return o;
     }
     return -1;
   }
   function restoreGears(c){
     if(!gearMemo)return;
     if(c&&gearMemo.car===c.car&&gearMemo.pi===c.pi){
       const g=gearMemo;
       if(readRun(c,c.pi,g.off,g.len).every((x,i)=>near(x,g.applied[i])))g.original.forEach((x,i)=>c.v.setFloat32(c.pi+g.off+i*4,x,true));
       if(g.physOff>=0&&c.ok(c.physics+g.physOff,g.len*4)&&readRun(c,c.physics,g.physOff,g.len).every((x,i)=>near(x,g.applied[i])))
         g.original.forEach((x,i)=>c.v.setFloat32(c.physics+g.physOff+i*4,x,true));
     }
     gearMemo=null;state.gearNote='';
   }
   function applyGears(c){
     if(state.topSpeed===1){restoreGears(c);return;}
     let same=gearMemo&&gearMemo.car===c.car&&gearMemo.pi===c.pi;
     if(same&&gearMemo.factor!==state.topSpeed){restoreGears(c);same=false;}
     if(same){
       const g=gearMemo;
       if(g.physOff>=0&&c.ok(c.physics+g.physOff,g.len*4)){
         const pc=readRun(c,c.physics,g.physOff,g.len);
         if(!pc.every((x,i)=>near(x,g.applied[i]))&&pc.every((x,i)=>near(x,g.original[i])))
           g.applied.forEach((x,i)=>c.v.setFloat32(c.physics+g.physOff+i*4,x,true));
       }
       return;
     }
     const g=findGears(c);
     if(!g){state.gearNote='gear table not found - use Copy debug report and send it';return;}
     const original=readRun(c,c.pi,g.off,g.len);
     const applied=original.map(v=>Math.fround(v/state.topSpeed));
     if(!applied.every(v=>Number.isFinite(v)&&v>=1e-4)){state.gearNote='top speed value out of safe range';return;}
     applied.forEach((x,i)=>c.v.setFloat32(c.pi+g.off+i*4,x,true));
     const physOff=findInPhysics(c,original);
     if(physOff>=0)applied.forEach((x,i)=>c.v.setFloat32(c.physics+physOff+i*4,x,true));
     gearMemo={car:c.car,pi:c.pi,off:g.off,len:g.len,original,applied,factor:state.topSpeed,physOff};
     state.gearNote='gears@pi+0x'+g.off.toString(16)+' x'+g.len+(physOff>=0?' +physics copy':' (no physics copy)');
   }
   // ---- V2.0.17: scalar multipliers on performance-block values. The physics keeps a copy at (pi offset - 0x30).
   // nosDur/nosPow: NOS duration (pi+0x2d0) and power (pi+0x2dc). gripA/gripB: the two groups of tire numbers seen in the
   // probe (front/rear: 7.0/7.526/7.144 and 6.5/6.75/6.58, and 76/60.8). redline: rpm limits (pi+0x224/0x228).
   const SCALARS={
     nosDur:{offs:[0x2d0],label:'NOS duration'},
     nosPow:{offs:[0x2dc],label:'NOS power'},
     gripA:{offs:[0x1a0,0x1a8,0x1ac,0x1c0,0x1c8,0x1cc],label:'Tire grip A'},
     gripB:{offs:[0x1a4,0x1c4,0x1b0,0x1d0],label:'Tire grip B'},
     redline:{offs:[0x224,0x228],label:'Redline'},
     tireP1:{offs:[0x1a0,0x1c0],label:'Tire value 1 (7.0/6.5)'},
     tireP2:{offs:[0x1a8,0x1c8],label:'Tire value 2 (7.5/6.75)'},
     tireP3:{offs:[0x1ac,0x1cc],label:'Tire value 3 (7.1/6.58)'},
     tireK:{offs:[0x1a4,0x1c4],label:'Tire value 76'},
     tireD:{offs:[0x1b0,0x1d0],label:'Tire value 60.8'},
     speedCap:{offs:[],label:'Speed cap',custom:true}
   };
   // Speed cap: multiplies every 200.0 (m/s) / 720.0 (km/h) float constant in the game's static data (720 km/h = 200 m/s).
   let capMemo=null;
   function scanCaps(c){
     const end=Math.min(c.v.byteLength,0xb00000),f32=new Float32Array(c.v.buffer,0x400000,(end-0x400000)>>2),hits=[];
     for(let i=0;i<f32.length&&hits.length<400;i++){const f=f32[i];if(Math.abs(f-200)<1e-4||Math.abs(f-720)<1e-3)hits.push({addr:0x400000+i*4,orig:f});}
     return hits;
   }
   function restoreCap(c){
     if(!capMemo)return;
     if(c)for(const h of capMemo.list)if(c.ok(h.addr,4)&&near(c.v.getFloat32(h.addr,true),h.applied))c.v.setFloat32(h.addr,h.orig,true);
     capMemo=null;state.scalarNote.speedCap='';
   }
   function applyCap(c){
     const f=state.scalar.speedCap;
     if(f===1){restoreCap(c);return;}
     if(capMemo&&capMemo.factor!==f)restoreCap(c);
     if(!capMemo){capMemo={list:scanCaps(c).map(h=>({...h,applied:Math.fround(h.orig*f)})),factor:f};}
     for(const h of capMemo.list)if(c.ok(h.addr,4)&&!near(c.v.getFloat32(h.addr,true),h.applied))c.v.setFloat32(h.addr,h.applied,true);
     state.scalarNote.speedCap=capMemo.list.length?('changed '+capMemo.list.length+' constants (200 / 720) x'+f):'no 200 / 720 constants found';
   }
   const scalarMemo={};
   function restoreScalar(c,key){
     if(SCALARS[key].custom){restoreCap(c);return;}
     const m=scalarMemo[key];if(!m)return;
     if(c&&m.car===c.car&&m.pi===c.pi){
       SCALARS[key].offs.forEach((off,i)=>{
         const pa=c.pi+off,qa=c.physics+off-0x30;
         if(c.ok(pa,4)&&near(c.v.getFloat32(pa,true),m.applied[i]))c.v.setFloat32(pa,m.original[i],true);
         if(m.physOK[i]&&c.ok(qa,4)&&near(c.v.getFloat32(qa,true),m.applied[i]))c.v.setFloat32(qa,m.original[i],true);
       });
     }
     delete scalarMemo[key];state.scalarNote[key]='';
   }
   function applyScalar(c,key){
     const sp=SCALARS[key],f=state.scalar[key];
     if(sp.custom){applyCap(c);return;}
     if(f===1){restoreScalar(c,key);return;}
     let m=scalarMemo[key];
     let same=m&&m.car===c.car&&m.pi===c.pi;
     if(same&&m.factor!==f){restoreScalar(c,key);m=null;same=false;}
     if(!sp.offs.every(off=>c.ok(c.pi+off,4)))return;
     if(!same){
       const original=sp.offs.map(off=>c.v.getFloat32(c.pi+off,true));
       if(!original.every(x=>Number.isFinite(x)&&x>0)){state.scalarNote[key]='values not found in this car';return;}
       const physOK=sp.offs.map((off,i)=>{const qa=c.physics+off-0x30;return c.ok(qa,4)&&near(c.v.getFloat32(qa,true),original[i]);});
       m={car:c.car,pi:c.pi,original,physOK,factor:f,applied:original.map(x=>Math.fround(x*f))};
       scalarMemo[key]=m;
     }
     sp.offs.forEach((off,i)=>{
       const pa=c.pi+off,qa=c.physics+off-0x30;
       if(!near(c.v.getFloat32(pa,true),m.applied[i]))c.v.setFloat32(pa,m.applied[i],true);
       if(m.physOK[i]&&c.ok(qa,4)&&!near(c.v.getFloat32(qa,true),m.applied[i]))c.v.setFloat32(qa,m.applied[i],true);
     });
     state.scalarNote[key]=sp.label+' '+m.original.map(x=>+x.toPrecision(4)).join('/')+' -> '+m.applied.map(x=>+x.toPrecision(4)).join('/')+(m.physOK.every(Boolean)?' (+physics copy)':' (physics copy: '+m.physOK.filter(Boolean).length+'/'+m.physOK.length+')');
   }
   function setScalar(key,level){
     const n=Number(level);if(!SCALARS[key])throw Error('Unknown setting');
     if(!Number.isFinite(n)||n<1||n>50)throw Error(SCALARS[key].label+' multiplier must be between 1.00 and 50.00');
     state.scalar[key]=n;tick();return true;
   }
   const SCALAR_KEYS=Object.keys(SCALARS);
   const scalarsIdle=()=>SCALAR_KEYS.every(k=>state.scalar[k]===1);
   function tick(){
     try{
       const c=pointerContext();
       if(!c){
         restore(null);restoreGears(null);for(const k of Object.keys(scalarMemo))delete scalarMemo[k];
         state.eligible=null;state.vehicle='';state.carType=null;
         state.status='Waiting for local Free Roam vehicle'+(state.why?' ['+state.why+']':'');
         state.nosNote='';state.nosFull=0;state.nosLeft=0;
         return;
       }
       state.carType=c.carType;
       state.vehicle='Car type '+c.carType;
       state.eligible=true; // V2.0.1: all cars allowed in local Free Roam
       state.reads++;state.error='';
       if(!state.nos&&state.boost===1&&state.topSpeed===1&&scalarsIdle()&&!state.nosTest.running){
         restore(c);restoreGears(c);SCALAR_KEYS.forEach(k=>restoreScalar(c,k));
         state.status=state.vehicle+' · live effects OFF';state.nosNote='';
         return;
       }
       if(state.nosTest.running){
         const now=Date.now(),T=state.nosTest,list=allCands();
         if(now>=T.next){T.idx++;T.t0=now;T.next=now+4000;}
         if(T.idx>=list.length){T.running=false;T.label='none of the candidates moved the NOS bar';}
         else{
           const cd=list[T.idx],emptying=(now-T.t0)<2000;
           T.label='Testing '+(T.idx+1)+'/'+list.length+' ['+(emptying?'EMPTYING':'FILLING')+'] '+cd.label;
           writeCand(c,cd,emptying);
         }
       }
       if(state.nos&&!state.recording&&state.nosFix){
         applyNosFix(c);
       }else if(state.nos&&!state.recording){
         // Car's native NOS reservoir (+0x454 full, +0x45c remaining),
         // time units 1/4000 sec. No fake nitrous force and no save edits.
         let full=c.v.getUint32(c.car+NOS_FULL,true);
         let left=c.v.getUint32(c.car+NOS_LEFT,true);
         const duration=c.v.getFloat32(c.physics+0x2a0,true);
         const nosTorque=c.v.getFloat32(c.pi+PI_NOS,true);
         const validDuration=Number.isFinite(duration)&&duration>0.1&&duration<=120;
         let init=false;
         // Traffic cars can enter Free Roam with an uninitialised reservoir
         // despite carrying a valid native NOS package. Initialise only when
         // the physics' own duration AND NOS force both prove it exists.
         if(full===0&&left===0&&validDuration&&Number.isFinite(nosTorque)&&nosTorque>0){
           const fromPhysics=Math.round(duration*4000);
           if(fromPhysics>0&&fromPhysics<=480000){
             c.v.setUint32(c.car+NOS_FULL,fromPhysics,true);
             c.v.setUint32(c.car+NOS_LEFT,fromPhysics,true);
             full=fromPhysics;left=fromPhysics;state.refills++;init=true;
           }
         }
         state.nosFull=full;state.nosLeft=left;
         let status='NOS full='+full+' / left='+left+' / duration='+
           (Number.isFinite(duration)?duration.toFixed(2):'?')+'s';
         if(full===0)status+=' · no active NOS reservoir';
         else if(full>480000)status+=' · invalid reservoir size';
         else if(left>full)status+=' · native reservoir settling';
         else{
           if(left<full){c.v.setUint32(c.car+NOS_LEFT,full,true);state.refills++;status+=' · RECHARGED';}
           else if(init)status+=' · INITIALISED';
           else status+=' · full';
         }
         state.nosNote=status;
       }else{state.nosNote='';state.nosFull=0;state.nosLeft=0;}
       if(state.boost===1){restore(c);}
       else{
         const current=torque(c);
         if(!validCurve(current)){restore(c);state.status='Invalid engine curve; no write';return;}
         if(!(sameMemo(c)&&memo.factor===state.boost&&current.every((x,i)=>near(x,memo.applied[i])))){
           const base=sameMemo(c)&&current.every((x,i)=>near(x,memo.applied[i]))?memo.original:current;
           const applied=base.map(v=>Math.fround(v*state.boost));
           if(validCurve(applied)){
             applied.forEach((x,i)=>c.v.setFloat32(c.pi+TORQUE+i*4,x,true));
             const prevPhys=sameMemo(c)?memo.physOriginal:null;
             memo={memory:c.memory,car:c.car,pi:c.pi,original:base.slice(),applied,factor:state.boost,physOriginal:prevPhys};
             state.applied++;
           }else{restore(c);state.status='Torque boost out of safe range';return;}
         }
         applyPhys(c);
       }
       applyGears(c);SCALAR_KEYS.forEach(k=>applyScalar(c,k));
       state.status=state.vehicle+' · Engine '+(state.boost>1?'x'+state.boost.toFixed(2):'stock')+
         (state.topSpeed>1?' · Top speed x'+state.topSpeed.toFixed(2)+(state.gearNote?' ['+state.gearNote+']':''):'')+
         SCALAR_KEYS.filter(k=>state.scalar[k]>1).map(k=>' · '+SCALARS[k].label+' x'+state.scalar[k].toFixed(2)).join('')+
         ' · Infinite NOS '+(state.nos?'ON':'OFF')+' · car '+c.carType+' · flow '+state.flow+'/kind '+state.kind;
     }catch(e){memo=null;state.error=String(e?.message||e);state.status='Live feature error: '+state.error;}
   }
   // ---- V2.0.14: NOS refill finder. The old reservoir (+0x454/+0x45c) does not drive the game's NOS gauge.
   // Each candidate is EMPTIED for 2 s and then FILLED for 2 s, so the bar visibly reacts even while you drift.
   const NOS_CANDS=[]; // 0x3dc/0x3e0/0x418/0x8a4 were tested in-game: they follow the NOS button, not the tank
   state.dynCands=[];
   state.comboCand=null;state.topCand=null;
   const allCands=()=>(state.topCand?[state.topCand]:[]).concat(NOS_CANDS,state.dynCands,state.comboCand?[state.comboCand]:[]);
   const okPart=x=>x&&(x.t==='f32'||x.t==='u32')&&Array.isArray(x.offs)&&x.offs.length>0&&x.offs.every(o=>Number.isInteger(o)&&o>=0&&o<(x.abs?0x4000000:0x1000))&&Number.isFinite(x.v)&&Number.isFinite(x.e)&&(x.ptr===undefined||(Number.isInteger(x.ptr)&&x.ptr>=0&&x.ptr<0x900));
   const okCand=x=>x&&(x.parts?(Array.isArray(x.parts)&&x.parts.length>0&&x.parts.every(okPart)):okPart(x));
   const candBase=(c,cd)=>{if(cd.abs)return 0;if(cd.ptr===undefined)return c.car;if(!c.ok(c.car+cd.ptr,4))return -1;const p=c.v.getUint32(c.car+cd.ptr,true);return(p>=0x900000&&p<c.v.byteLength-0x1000&&(p&3)===0)?p:-1;};
   try{localStorage.removeItem('hmzNosFix');}catch(_){}
   try{const raw=localStorage.getItem('hmzNosFix2');if(raw){const f=JSON.parse(raw);if(okCand(f))state.nosFix=f;}}catch(_){}
   function writeCand(c,cd,emptying){
     if(cd.parts){for(const p of cd.parts)writeCand(c,p,emptying);return;}
     const base=candBase(c,cd);if(base<0)return;
     const val=emptying?cd.e:cd.v;
     for(const o of cd.offs){const a=base+o;if(!c.ok(a,4))continue;
       if(cd.t==='f32')c.v.setFloat32(a,val,true);else c.v.setUint32(a,Math.round(val)>>>0,true);}
   }
   function fillCand(c,cd){
     if(cd.parts){let w=0;for(const p of cd.parts)w+=fillCand(c,p);return w;}
     const base=candBase(c,cd);if(base<0)return 0;
     let wrote=0;
     for(const o of cd.offs){
       const a=base+o;if(!c.ok(a,4))continue;
       if(cd.t==='f32'){const cur=c.v.getFloat32(a,true);if(!(cur>=cd.v*0.999)){c.v.setFloat32(a,cd.v,true);wrote++;}}
       else{const cur=c.v.getUint32(a,true);if(cur<cd.v){c.v.setUint32(a,cd.v>>>0,true);wrote++;}}
     }
     return wrote;
   }
   function applyNosFix(c){
     const cd=state.nosFix;
     const wrote=fillCand(c,cd);
     if(wrote)state.refills++;
     state.nosNote='NOS refill: '+cd.label+(wrote?' · RECHARGED':' · full');
   }
   function startNosTest(){if(!allCands().length){state.nosTest={running:false,idx:-1,t0:0,next:0,label:'no candidates yet - Start NOS recording, USE the NOS, stop, then try again'};return false;}const t=Date.now();state.nosTest={running:true,idx:0,t0:t,next:t+4000,label:''};state.nosFix=null;try{localStorage.removeItem('hmzNosFix2');}catch(_){}return true;}
   function stopNosTest(){state.nosTest.running=false;}
   function acceptNosTest(){
     if(!state.nosTest.running)return false;
     const cd=allCands()[state.nosTest.idx];if(!cd)return false;
     state.nosFix=cd;state.nosTest.running=false;state.nos=true;
     try{localStorage.setItem('hmzNosFix2',JSON.stringify(cd));}catch(_){}
     state.nosTest.label='saved: '+cd.label;return true;
   }
   function clearNosFix(){state.nosFix=null;try{localStorage.removeItem('hmzNosFix2');}catch(_){}}
   function setNos(on){
     state.nos=!!on;tick();return true;
   }
   function setTopSpeed(level){
     const n=Number(level);if(!Number.isFinite(n)||n<1||n>50)throw Error('Top speed multiplier must be between 1.00 and 50.00');
     state.topSpeed=n;tick();return true;
   }
   function setBoost(level){
     const n=Number(level);if(!Number.isFinite(n)||n<1||n>50)throw Error('Boost must be between 1.00 and 50.00');
     state.boost=n;tick();return true;
   }
   // ---- V2.0.10 diagnostics: find which memory words change while NOS is used, and where torque copies live
   function startRecord(ms,done){
     // ms = 0 -> record until stopRecord() is called (hard cap 10 minutes)
     if(state.recording)return false;
     state.recording=true;state.stopReq=false;state.recStart=Date.now();
     const cap=ms>0?ms:600000;
     const words=new Map();let ctx0=null,samples=0,ptrRegs=null,lastFull=0,wide=null,wideTick=0;
     const mkTracker=(buf,base,n)=>{
       const U=new Uint32Array(buf,base,n),F=new Float32Array(buf,base,n);
       const t={base,n,U,F,prev:new Uint32Array(n),chg:new Uint16Array(n),dec:new Uint16Array(n),inc:new Uint16Array(n),turn:new Uint16Array(n),dir:new Int8Array(n),umin:new Uint32Array(n),umax:new Uint32Array(n),fmin:new Float32Array(n),fmax:new Float32Array(n)};
       for(let i=0;i<n;i++){const u=U[i];t.prev[i]=u;t.umin[i]=u;t.umax[i]=u;}
       t.fmin.fill(Infinity);t.fmax.fill(-Infinity);return t;
     };
     const stepTracker=t=>{
       const {U,F,prev,chg,dec,inc,turn,dir,umin,umax,fmin,fmax,n}=t;
       for(let i=0;i<n;i++){
         const u=U[i],p=prev[i];if(u===p)continue;
         prev[i]=u;chg[i]++;const d=u<p?-1:1;if(d<0)dec[i]++;else inc[i]++;
         if(dir[i]&&dir[i]!==d)turn[i]++;dir[i]=d;
         if(u<umin[i])umin[i]=u;if(u>umax[i])umax[i]=u;
         const f=F[i];if(f===f&&f>-1e9&&f<1e9){if(f<fmin[i])fmin[i]=f;if(f>fmax[i])fmax[i]=f;}
       }
     };
     const regions=c=>[['car',c.car,0x0,576],['phys',c.physics,0x0,512],['ride',c.pi-0x10,0x0,212]];
     const t0=Date.now();
     const id=setInterval(()=>{
       try{
         const c=pointerContext();
         if(c){
           if(!ctx0)ctx0={car:c.car};
           if(c.car===ctx0.car){
             samples++;
             lastFull=c.v.getUint32(c.car+NOS_FULL,true);
             if(!wide){
               wide=[];const size=c.v.byteLength,b=c.v.buffer;
               if(size>0xa80000)wide.push(mkTracker(b,0x7f0000,(0xa80000-0x7f0000)>>2));
               const hb=(c.car-0x20000)&~3;if(hb>0x900000&&hb+0x50000<size)wide.push(mkTracker(b,hb,0x50000>>2));
             }
             if((wideTick++&1)===0)for(const t of wide)stepTracker(t);
             if(!ptrRegs){
               ptrRegs=[];const seenP=new Set([c.car,c.pi-0x10,c.physics]);
               for(let o=0;o<0x900&&ptrRegs.length<24;o+=4){
                 const p=c.v.getUint32(c.car+o,true);
                 if(p>=0x900000&&p<c.v.byteLength-0x400&&(p&3)===0&&!seenP.has(p)){seenP.add(p);ptrRegs.push(['p@'+o.toString(16),p,0x0,128]);}
               }
             }
             for(const [name,base,off,n] of regions(c).concat(ptrRegs)){
               for(let i=0;i<n;i++){
                 const a=base+off+i*4;if(!c.ok(a,4))continue;
                 const key=name+'+0x'+(off+i*4).toString(16);
                 const u=c.v.getUint32(a,true),f=c.v.getFloat32(a,true),fin=Number.isFinite(f);
                 let w=words.get(key);
                 if(!w){w={uf:u,ul:u,uch:0,udec:0,uinc:0,umin:u,umax:u,ff:fin?f:0,fl:fin?f:0,fch:0,fdec:0,finc:0,fmin:fin?f:0,fmax:fin?f:0,ud:0,uturn:0,fd:0,fturn:0};words.set(key,w);}
                 if(u!==w.ul){const d=u<w.ul?-1:1;if(w.ud&&d!==w.ud)w.uturn++;w.ud=d;w.uch++;if(d<0)w.udec++;else w.uinc++;w.ul=u;if(u<w.umin)w.umin=u;if(u>w.umax)w.umax=u;}
                 if(fin&&Math.abs(f-w.fl)>1e-6){const d=f<w.fl?-1:1;if(w.fd&&d!==w.fd)w.fturn++;w.fd=d;w.fch++;if(d<0)w.fdec++;else w.finc++;w.fl=f;if(f<w.fmin)w.fmin=f;if(f>w.fmax)w.fmax=f;}
               }
             }
           }
         }
       }catch(_){}
       if(state.stopReq||Date.now()-t0>=cap){
         clearInterval(id);state.recording=false;state.stopReq=false;
         const hx=n=>'0x'+(n>>>0).toString(16);
         const all=[...words.entries()];
         // NOS-like counters: small non-negative values that mostly go down
         const decU=all.filter(([k,w])=>w.uf>0&&w.uf<=480000&&w.udec>=3&&w.udec>=w.uch*0.6&&w.ul<w.uf).sort((a,b)=>b[1].udec-a[1].udec).slice(0,14)
           .map(([k,w])=>k+' u32 '+w.uf+' -> '+w.ul+' (changes '+w.uch+', decreases '+w.udec+')');
         const decF=all.filter(([k,w])=>w.ff>=0&&w.ff<=1000000&&w.fl>=0&&w.fdec>=3&&w.fdec>=w.fch*0.6&&w.fl<w.ff).sort((a,b)=>b[1].fdec-a[1].fdec).slice(0,14)
           .map(([k,w])=>k+' f32 '+w.ff.toFixed(4)+' -> '+w.fl.toFixed(4)+' (changes '+w.fch+', decreases '+w.fdec+')');
         // used AND regenerated: goes down and up inside a small range (a real NOS tank behaves like this)
         const regU=all.filter(([k,w])=>w.udec>=3&&w.uinc>=3&&w.umax>0&&w.umax<=480000).sort((a,b)=>(b[1].udec+b[1].uinc)-(a[1].udec+a[1].uinc)).slice(0,12)
           .map(([k,w])=>k+' u32 range '+w.umin+'..'+w.umax+' (down '+w.udec+', up '+w.uinc+')');
         const regF=all.filter(([k,w])=>w.fdec>=3&&w.finc>=3&&w.fmin>=0&&w.fmax>0&&w.fmax<=1000000).sort((a,b)=>(b[1].fdec+b[1].finc)-(a[1].fdec+a[1].finc)).slice(0,12)
           .map(([k,w])=>k+' f32 range '+w.fmin.toFixed(3)+'..'+w.fmax.toFixed(3)+' (down '+w.fdec+', up '+w.finc+')');
         const busy=all.filter(([k,w])=>w.uch>=2).sort((a,b)=>b[1].uch-a[1].uch).slice(0,10)
           .map(([k,w])=>k+' '+hx(w.uf)+' -> '+hx(w.ul)+' (changes '+w.uch+')');
         // Smooth movers (few direction changes) look like a tank; noisy physics values are filtered out.
         const parseKey=k=>{
           if(k.startsWith('car+0x'))return {ptr:undefined,off:parseInt(k.slice(6),16)};
           const m=/^p@([0-9a-f]+)\+0x([0-9a-f]+)$/.exec(k);return m?{ptr:parseInt(m[1],16),off:parseInt(m[2],16)}:null;
         };
         const group=(arr,t)=>{
           const m=new Map();
           for(const [k,w] of arr){
             const pk=parseKey(k);if(!pk)continue;
             const lo=t==='f32'?w.fmin:w.umin,hi=t==='f32'?w.fmax:w.umax,ch=t==='f32'?w.fch:w.uch;
             const sig=t+':'+(pk.ptr===undefined?'car':pk.ptr)+':'+lo.toFixed(3)+':'+hi.toFixed(3)+':'+ch;
             if(!m.has(sig))m.set(sig,{t,ptr:pk.ptr,offs:[],lo,hi,ch});
             m.get(sig).offs.push(pk.off);
           }
           return [...m.values()].slice(0,6);
         };
         const hasKey=k=>k.startsWith('car+0x')||k.startsWith('p@');
         const smF=all.filter(([k,w])=>hasKey(k)&&w.fch>=6&&w.fturn<=8&&w.fmin>=0&&w.fmax<=50&&(w.fmax-w.fmin)>=(w.fmax<=1.0001?0.12:0.6))
           .sort((a,b)=>(b[1].fmax-b[1].fmin)-(a[1].fmax-a[1].fmin)).slice(0,14);
         const smU=all.filter(([k,w])=>hasKey(k)&&w.uch>=6&&w.uturn<=8&&w.umax<=480000&&(w.umax-w.umin)>=3)
           .sort((a,b)=>(b[1].umax-b[1].umin)-(a[1].umax-a[1].umin)).slice(0,14);
         const dyn=[];
         const nm=g=>(g.ptr===undefined?'':'[ptr car+0x'+g.ptr.toString(16)+'] ')+g.offs.map(o=>'0x'+o.toString(16)).join('+');
         const idp=g=>(g.ptr===undefined?'c':'p'+g.ptr.toString(16))+'-'+g.offs[0].toString(16);
         for(const g of group(smF,'f32')){const o={id:'dyn-f32-'+idp(g),label:'float '+nm(g)+' ('+g.lo.toFixed(2)+'..'+g.hi.toFixed(2)+')',t:'f32',offs:g.offs,v:+(g.hi<=1.0001&&g.hi>=0.95?1:g.hi).toFixed(4),e:0};if(g.ptr!==undefined)o.ptr=g.ptr;dyn.push(o);}
         for(const g of group(smU,'u32')){const o={id:'dyn-u32-'+idp(g),label:'int '+nm(g)+' ('+g.lo+'..'+g.hi+')',t:'u32',offs:g.offs,v:g.hi,e:g.lo};if(g.ptr!==undefined)o.ptr=g.ptr;dyn.push(o);}
         // 'full' value: the tank seems to be stored in the same units as car+0x454 (raw) or raw/1000 (float)
         // global data / heap candidates seen by the wide scan (absolute addresses)
         const wideDyn=[];
         for(const t of (wide||[])){
           const rows=new Map();
           for(let i=0;i<t.n;i++){
             if(t.chg[i]<8||t.turn[i]>6||t.dec[i]<2)continue;
             const lo=t.umin[i],hi=t.umax[i],addr=t.base+i*4,act=t.dec[i]+t.inc[i];
             let row=null;
             if(hi<=480000&&hi-lo>=3)row={t:'u32',lo,hi};
             else{const fl=t.fmin[i],fh=t.fmax[i];if(fl>=0&&fh<=50&&fh-fl>=(fh<=1.0001?0.12:0.6))row={t:'f32',lo:fl,hi:fh};}
             if(!row)continue;
             const sig=row.t+':'+row.lo.toFixed(3)+':'+row.hi.toFixed(3)+':'+t.chg[i];
             if(!rows.has(sig))rows.set(sig,{...row,offs:[],act});
             rows.get(sig).offs.push(addr);
           }
           for(const g of [...rows.values()].sort((a,b)=>b.act-a.act).slice(0,6)){
             wideDyn.push({id:'dw-'+g.t+'-'+g.offs[0].toString(16),label:'global '+g.t+' '+g.offs.slice(0,3).map(o=>'0x'+o.toString(16)).join('+')+(g.offs.length>3?'+..':'')+' ('+(+g.lo.toFixed(2))+'..'+(+g.hi.toFixed(2))+')',t:g.t,abs:true,offs:g.offs.slice(0,8),v:g.t==='f32'?+(g.hi<=1.0001&&g.hi>=0.95?1:g.hi).toFixed(4):g.hi,e:g.t==='f32'?0:g.lo});
           }
         }
         for(const d of wideDyn)dyn.push(d);
         const fullRaw=lastFull;
         for(const d of dyn)d.hi0=d.v;
         for(const d of dyn){
           if(fullRaw>0&&d.t==='f32'&&d.v>1.0001){const fk=fullRaw/1000;if(d.v/fk>=0.5&&d.v/fk<=1.05)d.v=+fk.toFixed(4);}
           if(fullRaw>0&&d.t==='u32'&&d.v>1000){if(d.v/fullRaw>=0.3&&d.v/fullRaw<=1.05)d.v=fullRaw;}
         }
         const fullK=fullRaw/1000;
         const isTank=d=>{if(!(fullRaw>0))return false;const r=d.t==='u32'?d.hi0/fullRaw:d.hi0/fullK;return r>=0.8&&r<=1.4;};
         const carAbs=new Set();
         if(ctx0)for(const d of dyn)if(!d.abs&&d.ptr===undefined)for(const o of d.offs)carAbs.add(ctx0.car+o);
         const uniq=dyn.filter(d=>!(d.abs&&d.offs.every(o=>carAbs.has(o))));
         for(const d of uniq)if(isTank(d))d.label='★ '+d.label;
         uniq.sort((a,b)=>(isTank(b)?1:0)-(isTank(a)?1:0));
         dyn.length=0;for(const d of uniq)dyn.push(d);
         const tanks=dyn.filter(isTank);
         state.topCand=tanks.length>=2?{id:'dyn-top',label:'★ TOP likely tank candidates together',parts:tanks.slice(0,3).map(x=>({...x}))}:null;
         state.dynCands=dyn.filter(okCand);
         state.comboCand=state.dynCands.length>=2?{id:'dyn-combo',label:'ALL candidates together',parts:state.dynCands.map(x=>({...x}))}:null;
         const res={samples,seconds:Math.round((Date.now()-t0)/1000),smoothTankCandidates:dyn.map(x=>x.label+' full='+x.v),wideScan:(wide||[]).map(t=>'0x'+t.base.toString(16)+' +'+t.n+' words'),addedToFinder:state.dynCands.length+(state.comboCand?1:0)+(state.topCand?1:0),likelyTanks:tanks.map(x=>x.label),nosFullRaw:lastFull,usedAndRegenU32:regU,usedAndRegenF32:regF,decreasingU32:decU,decreasingF32:decF,mostChanging:busy};
         try{done&&done(res);}catch(_){}
       }
     },100);
     return true;
   }
   function stopRecord(){if(state.recording){state.stopReq=true;return true;}return false;}
   function probe(){
     const c=pointerContext();
     if(!c)return {err:'no context: '+state.why};
     const hx=n=>'0x'+(n>>>0).toString(16);
     const out={car:hx(c.car),physics:hx(c.physics),pi:hx(c.pi),carType:c.carType};
     const cur=torque(c),orig=memo?memo.original:cur;
     out.torqueNow=cur.map(x=>+x.toFixed(4));out.torqueOriginal=orig.map(x=>+x.toFixed(4));
     out.nos={full:c.v.getUint32(c.car+NOS_FULL,true),left:c.v.getUint32(c.car+NOS_LEFT,true),
       duration:+c.v.getFloat32(c.physics+0x2a0,true).toFixed(3),nosTorque:+c.v.getFloat32(c.pi+PI_NOS,true).toFixed(4),
       refills:state.refills,applied:state.applied,note:state.nosNote};
     const distinct=new Set(orig.map(x=>x.toFixed(4))).size;
     out.torqueCopies=[];
     if(distinct>=4){
       const scan=(name,base,len)=>{
         for(let o=0;o<len;o+=4){
           const a=base+o;if(!c.ok(a,36))break;
           let m=0;for(let i=0;i<9;i++)if(near(c.v.getFloat32(a+i*4,true),orig[i]))m++;
           if(m>=7&&!(name==='ride'&&o===0x10+TORQUE))out.torqueCopies.push(name+'+'+hx(o)+' match '+m+'/9');
         }
       };
       scan('car',c.car,0x1000);scan('phys',c.physics,0x1000);scan('ride',c.pi-0x10,0x700);
     }
     // V2.0.15: performance block dump + which pi values the physics keeps copies of + 256 mph / 412 km/h constants
     out.piDump=(()=>{const o=[];for(let off=0x1c0;off<0x340;off+=4){const a=c.pi+off;if(!c.ok(a,4))break;const f=c.v.getFloat32(a,true);if(Number.isFinite(f)&&f!==0&&Math.abs(f)<1e7)o.push(off.toString(16)+':'+(+f.toPrecision(5)));}return o.join(' ');})();
     out.piLow=(()=>{const o=[];for(let off=0x40;off<0x1c0;off+=4){const a=c.pi+off;if(!c.ok(a,4))break;const f=c.v.getFloat32(a,true);if(Number.isFinite(f)&&f!==0&&Math.abs(f)<1e7&&Math.abs(f)>1e-6)o.push(off.toString(16)+':'+(+f.toPrecision(5)));}return o.join(' ');})();
     out.physLow=(()=>{const o=[];for(let off=0;off<0x190;off+=4){const a=c.physics+off;if(!c.ok(a,4))break;const f=c.v.getFloat32(a,true);if(Number.isFinite(f)&&f!==0&&Math.abs(f)<1e7&&Math.abs(f)>1e-6)o.push(off.toString(16)+':'+(+f.toPrecision(5)));}return o.join(' ');})();
     out.piCopies=(()=>{
       const runs=[],used=new Set();
       for(let p=0x1c0;p<0x340;p+=4){
         const pa=c.pi+p;if(!c.ok(pa,4))break;
         const pf=c.v.getFloat32(pa,true);if(!Number.isFinite(pf)||Math.abs(pf)<1e-6)continue;
         for(let q=0;q<0x800;q+=4){
           const qa=c.physics+q;if(!c.ok(qa,4))break;
           if(used.has(p+':'+q)||!near(c.v.getFloat32(qa,true),pf))continue;
           let n=0;
           while(p+n*4<0x340&&q+n*4<0x800&&near(c.v.getFloat32(c.physics+q+n*4,true),c.v.getFloat32(c.pi+p+n*4,true)))n++;
           for(let k=0;k<n;k++)used.add((p+k*4)+':'+(q+k*4));
           if(n>=3)runs.push('pi+0x'+p.toString(16)+' <-> phys+0x'+q.toString(16)+' x'+n+': '+readRun(c,c.pi,p,Math.min(n,9)).map(x=>+x.toPrecision(4)).join(' '));
         }
       }
       return runs.slice(0,14);
     })();
     out.speedConsts=(()=>{
       const hits=[];const size=c.v.byteLength;
       const chk=(f,label)=>{if(Math.abs(f-114.4094)<0.06||Math.abs(f-411.97)<0.3||Math.abs(f-412)<0.3||Math.abs(f-200)<1e-4||Math.abs(f-720)<1e-3)hits.push(label+'='+(+f.toPrecision(7)));};
       try{
         const end=Math.min(size,0xb00000),f32=new Float32Array(c.v.buffer,0x400000,(end-0x400000)>>2);
         for(let i=1;i<f32.length-1&&hits.length<60;i++)chk(f32[i],'static 0x'+(0x400000+i*4).toString(16)+'(prev '+(+f32[i-1].toPrecision(4))+', next '+(+f32[i+1].toPrecision(4))+')');
       }catch(_){}
       for(const [name,base,len] of [['car',c.car,0x1000],['phys',c.physics,0x1000],['ride',c.pi-0x10,0x700]])
         for(let o=0;o<len&&hits.length<40;o+=4){const a=base+o;if(!c.ok(a,4))break;chk(c.v.getFloat32(a,true),name+'+0x'+o.toString(16));}
       return hits;
     })();
     return out;
   }
   function disable(){state.nos=false;state.boost=1;state.topSpeed=1;SCALAR_KEYS.forEach(k=>{state.scalar[k]=1;});tick();}
   function resetScan(){scanCache=null;scanCooldown=0;scanAttempts=0;}
   return Object.freeze({state,tick,setNos,setBoost,setTopSpeed,setScalar,resetScan,scanDiag,wholeRecordStart,wholeRecordDiff,disable,startRecord,stopRecord,probe,startNosTest,stopNosTest,acceptNosTest,clearNosFix});
 })();

/* ===== menu ===== */
(function rafzMenu() {
  if (window.top !== window) return;               // menu only in the top frame; the hooks above still run everywhere
  const L = RAFZ_LIVE;
  const SVG_LOGO = '<svg viewBox="0 0 270 58" width="176" height="38" aria-label="rafz666"><defs><linearGradient id="rg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6fff0"/><stop offset=".55" stop-color="#b9f23a"/><stop offset="1" stop-color="#4f8a00"/></linearGradient><filter id="rs" x="-20%" y="-40%" width="140%" height="180%"><feDropShadow dx="0" dy="0" stdDeviation="3" flood-color="#7dff00" flood-opacity=".75"/></filter></defs><text x="135" y="43" text-anchor="middle" font-family="Impact,\'Arial Black\',sans-serif" font-size="44" font-style="italic" font-weight="900" fill="url(#rg)" stroke="#10200a" stroke-width="1.6" paint-order="stroke" filter="url(#rs)">rafz666</text></svg>';
  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .fab{position:fixed;left:6px;top:42%;height:34px;padding:0 8px;display:flex;align-items:center;justify-content:center;border-radius:17px;border:1.5px solid #9be22b;background:#101410e6;
      opacity:.75;touch-action:none;user-select:none;-webkit-user-select:none;cursor:pointer;box-shadow:0 0 10px #6bd10066}
    .fab svg{display:block;pointer-events:none}
    .fab:active,.fab.open{opacity:1}
    .panel{position:fixed;right:8px;top:8px;width:min(94vw,410px);max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);display:none;flex-direction:column;
      background:#161a16f2;border:1.5px solid #8bd422;border-radius:16px;color:#e6efe0;box-shadow:0 8px 30px #000a;overflow:hidden}
    .panel.show{display:flex}
    .head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 6px 12px;border-bottom:1px solid #2c3a22;flex:0 0 auto}
    .x{width:36px;height:36px;border-radius:10px;border:1px solid #4a5a3a;background:#20281c;color:#e6efe0;font-size:18px}
    .body{overflow-y:auto;padding:8px 12px 14px;flex:1 1 auto;-webkit-overflow-scrolling:touch}
    .status{font-size:12.5px;line-height:1.35;color:#c8e6a0;background:#10150f;border:1px solid #2c3a22;border-radius:10px;padding:8px 10px;margin-bottom:8px;word-break:break-word}
    .err{color:#ff8a7a;font-size:12.5px;min-height:0;margin:0 0 6px}
    details{border:1px solid #2c3a22;border-radius:12px;margin:8px 0;background:#12170f}
    summary{padding:10px 12px;font-weight:700;color:#b9f23a;cursor:pointer;list-style:none}
    summary::-webkit-details-marker{display:none}
    summary::after{content:'▾';float:right;opacity:.7}
    .sec{padding:2px 12px 12px}
    .row{margin:10px 0 2px}
    label{display:block;font-size:13px;font-weight:600;margin-bottom:5px}
    .line{display:flex;gap:6px}
    input{flex:1 1 auto;min-width:0;height:40px;border-radius:10px;border:1px solid #4a5a3a;background:#0b0e0a;color:#f1f7ec;padding:0 10px;font-size:16px}
    button{height:40px;min-width:42px;padding:0 10px;border-radius:10px;border:1px solid #4a5a3a;background:#232c1d;color:#e6efe0;font-size:14px;font-weight:600}
    button:active{background:#33421f}
    button.on,.row.on button.set{border-color:#9be22b;background:#32491a;color:#e9ffc8}
    .row.on input{border-color:#9be22b}
    .note{font-size:11.5px;line-height:1.3;color:#98a68c;margin-top:4px}
    .wide{width:100%;margin:8px 0 0;text-align:center;height:auto;min-height:40px;padding:8px 10px;white-space:normal}
    textarea{width:100%;margin-top:8px;height:120px;background:#0b0e0a;color:#cfe;border:1px solid #4a5a3a;border-radius:10px;font:11px/1.3 monospace;padding:8px;display:none}
  `;
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) for (const k of Object.keys(props)) {
      if (k === 'class') e.className = props[k];
      else if (k === 'text') e.textContent = props[k];
      else e[k] = props[k];
    }
    if (kids) for (const c of kids) e.appendChild(c);
    return e;
  }
  const fmt = n => Number(n).toFixed(2);
  const parse = s => Number(String(s).trim().replace(',', '.'));

  function build() {
    if (document.getElementById('rafz666-overlay')) return;
    const host = el('div', { id: 'rafz666-overlay' });
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    (document.body || document.documentElement).appendChild(host);
    let styled = false;
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet]; styled = true; } catch (_) {}
    if (!styled) root.appendChild(el('style', { textContent: CSS }));

    const fab = el('div', { class: 'fab', title: 'rafz666 menu (F6)' });
    fab.innerHTML = SVG_LOGO.replace('width="176" height="38"', 'width="96" height="21"').replace('id="rg"', 'id="rg2"').replace('url(#rg)', 'url(#rg2)').replace('id="rs"', 'id="rs2"').replace('url(#rs)', 'url(#rs2)');
    fab.style.cssText = 'position:fixed;left:6px;top:42%;cursor:pointer;z-index:1;background:#101410;border:1.5px solid #9be22b;border-radius:17px;padding:0 8px;height:34px;display:flex;align-items:center';
    const panel = el('div', { class: 'panel' });
    panel.style.cssText = 'position:fixed;right:8px;top:8px;width:min(94vw,410px);max-height:calc(100vh - 16px);overflow:hidden;display:none;flex-direction:column;background:#161a16;border:1.5px solid #8bd422;border-radius:16px;color:#e6efe0;font-family:system-ui,sans-serif;z-index:1';
    const logo = el('div'); logo.innerHTML = SVG_LOGO;
    const closeBtn = el('button', { class: 'x', text: '✕', title: 'Close' });
    const head = el('div', { class: 'head' }, [logo, closeBtn]);
    const body = el('div', { class: 'body' });
    body.style.cssText = 'overflow-y:auto;flex:1 1 auto;padding:8px 12px 14px';
    const statusEl = el('div', { class: 'status', text: 'Start Free Roam with any car' });
    const errEl = el('div', { class: 'err' });
    body.appendChild(statusEl); body.appendChild(errEl);
    panel.appendChild(head); panel.appendChild(body);
    root.appendChild(fab); root.appendChild(panel);

    let open = false, errTimer = null;
    const showErr = m => { errEl.textContent = m; clearTimeout(errTimer); errTimer = setTimeout(() => { errEl.textContent = ''; }, 4000); };
    const section = (title, isOpen) => {
      const d = el('details'); if (isOpen) d.open = true;
      d.appendChild(el('summary', { text: title }));
      const s = el('div', { class: 'sec' }); d.appendChild(s); body.appendChild(d);
      return s;
    };
    const rows = [];
    // numeric row: [input] [Set] [-] [+] [Off]
    function numRow(parent, cfg) {
      const inp = el('input', { type: 'text', inputMode: 'decimal', placeholder: cfg.ph || 'e.g. ' + (cfg.eg || '1.50') });
      const set = el('button', { class: 'set', text: 'Set' }), minus = el('button', { text: '−' }), plus = el('button', { text: '+' }), off = el('button', { text: 'Off' });
      const note = el('div', { class: 'note', text: cfg.hint });
      const row = el('div', { class: 'row' }, [el('label', { text: cfg.label }), el('div', { class: 'line' }, [inp, set, minus, plus, off]), note]);
      parent.appendChild(row);
      const cur = () => cfg.get();
      const apply = n => { try { cfg.set(n); inp.value = fmt(n); } catch (e) { showErr(String(e.message || e)); } refresh(); };
      const read = () => { const n = parse(inp.value); return Number.isFinite(n) && n > 0 ? n : cur(); };
      set.addEventListener('click', () => apply(parse(inp.value)));
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') apply(parse(inp.value)); });
      minus.addEventListener('click', () => apply(Math.max(1, +(read() - cfg.step).toFixed(4))));
      plus.addEventListener('click', () => apply(Math.min(50, +(read() + cfg.step).toFixed(4))));
      off.addEventListener('click', () => apply(1));
      rows.push(() => {
        const v = cur(), n = cfg.note ? cfg.note() : '';
        row.classList.toggle('on', v > 1);
        note.textContent = v > 1 ? 'x' + fmt(v) + (n ? ' - ' + n : '') : cfg.hint;
      });
    }
    const S = L.state;
    const scalar = key => ({ get: () => S.scalar[key], set: n => L.setScalar(key, n), note: () => S.scalarNote[key] });

    // ---- Engine
    const eng = section('Engine', true);
    numRow(eng, { label: 'Engine boost (torque)', step: 0.5, eg: '5.00', hint: 'Multiplies engine torque. Try 3 - 6 first.', get: () => S.boost, set: n => L.setBoost(n) });
    numRow(eng, { label: 'Top speed (longer gears)', step: 0.1, eg: '1.30', hint: 'Stretches the gear ratios. Use together with boost.', get: () => S.topSpeed, set: n => L.setTopSpeed(n), note: () => S.gearNote });
    numRow(eng, Object.assign({ label: 'Redline / rev limit', step: 0.1, eg: '1.20', hint: 'Raises the rpm limit.' }, scalar('redline')));
    numRow(eng, Object.assign({ label: 'Speed cap (720 km/h limit)', step: 0.5, eg: '1.50', hint: 'Raises the 200 m/s constants. 1.5 = 1080 km/h.' }, scalar('speedCap')));

    // ---- NOS
    const nos = section('NOS', true);
    const nosBtn = el('button', { class: 'wide', text: '⚡ Infinite NOS: OFF' });
    nosBtn.addEventListener('click', () => { try { L.setNos(!S.nos); } catch (e) { showErr(String(e.message || e)); } refresh(); });
    nos.appendChild(nosBtn);
    numRow(nos, Object.assign({ label: 'NOS duration', step: 5, eg: '5.00', hint: 'Makes the tank last longer.' }, scalar('nosDur')));
    numRow(nos, Object.assign({ label: 'NOS power', step: 0.5, eg: '2.00', hint: 'Makes the NOS push harder.' }, scalar('nosPow')));
    const findBtn = el('button', { class: 'wide', text: '🧪 Find NOS refill (watch the bar empty, then fill)' });
    findBtn.addEventListener('click', () => { if (S.nosTest.running) L.acceptNosTest(); else L.startNosTest(); refresh(); });
    nos.appendChild(findBtn);
    nos.appendChild(el('div', { class: 'note', text: 'First use "Start NOS recording" (Tools) once: use NOS until empty, then drift to refill it, then stop. The finder then tests the candidates.' }));

    // ---- Tires
    const tires = section('Tires (experimental)', false);
    numRow(tires, Object.assign({ label: 'Tire grip A', step: 0.1, eg: '1.20', hint: 'Group of tire values 6.5 - 7.5. Too high = bouncy.' }, scalar('gripA')));
    numRow(tires, Object.assign({ label: 'Tire grip B', step: 0.1, eg: '1.20', hint: 'Group of tire values 76 / 60.8. Too high = bouncy.' }, scalar('gripB')));
    const adv = el('details'); adv.appendChild(el('summary', { text: 'Single tire values' }));
    const advBody = el('div', { class: 'sec' }); adv.appendChild(advBody); tires.appendChild(adv);
    [['tireP1', 'Tire value 1 (7.0 / 6.5)'], ['tireP2', 'Tire value 2 (7.5 / 6.75)'], ['tireP3', 'Tire value 3 (7.1 / 6.58)'], ['tireK', 'Tire value 76'], ['tireD', 'Tire value 60.8']]
      .forEach(([k, label]) => numRow(advBody, Object.assign({ label, step: 0.1, eg: '1.20', hint: 'Test one at a time.' }, scalar(k))));

    // ---- Tools
    const tools = section('Tools', false);
    const recBtn = el('button', { class: 'wide', text: '🔬 Start NOS recording' });
    const wholeBtn = el('button', { class: 'wide', text: '🔎 Start whole-memory recording' });
    const dbgBtn = el('button', { class: 'wide', text: '📋 Copy debug report' });
    const clrBtn = el('button', { class: 'wide', text: 'Clear saved NOS refill' });
    const rstBtn = el('button', { class: 'wide', text: 'Reset everything to stock' });
    const out = el('textarea', { readOnly: true });
    tools.appendChild(el('div', { class: 'note', text: 'Whole-memory recording: use this if boost/NOS do nothing. Tap Start, then actually DRIVE (accelerate, turn, brake) for 5-10s, then tap Stop - it reports every part of memory that changed while you drove, with no assumptions about format.' }));
    [recBtn, wholeBtn, dbgBtn, clrBtn, rstBtn, out].forEach(x => tools.appendChild(x));
    async function copyText(text) {
      out.style.display = 'block'; out.value = text;
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {}
      if (!ok) { try { out.focus(); out.select(); ok = document.execCommand('copy'); } catch (_) {} }
      return ok;
    }
    let recTimer = null;
    const recLabel = t => '⏹ Recording ' + t + ' - use NOS until empty, then DRIFT to refill it, then TAP TO STOP';
    recBtn.addEventListener('click', () => {
      if (S.recording) { L.stopRecord(); recBtn.textContent = '⏳ Finishing...'; return; }
      const started = L.startRecord(0, async res => {
        clearInterval(recTimer);
        const ok = await copyText(JSON.stringify(res, null, 1));
        recBtn.textContent = ok ? '✅ Copied - paste it into the chat (tap to record again)' : '🔬 Done - copy the text below (tap to record again)';
      });
      if (!started) return;
      const t0 = Date.now();
      const clock = () => { const s = Math.floor((Date.now() - t0) / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
      recBtn.textContent = recLabel(clock());
      recTimer = setInterval(() => { if (S.recording) recBtn.textContent = recLabel(clock()); }, 1000);
    });
    wholeBtn.addEventListener('click', async () => {
      const cands = RAFZ_MEM.candidates();
      if (!cands.length) { showErr('no memory candidate yet'); return; }
      const mem = cands[0];
      if (!wholeBtn.__recording) {
        const ok = L.wholeRecordStart(mem);
        if (!ok) { showErr('could not snapshot memory'); return; }
        wholeBtn.__recording = true; wholeBtn.__mem = mem;
        wholeBtn.textContent = '⏹ Recording... DRIVE NOW (accelerate/turn/brake), then TAP TO STOP';
      } else {
        wholeBtn.textContent = '⏳ Comparing...';
        await new Promise(r => setTimeout(r, 0));
        const res = L.wholeRecordDiff(wholeBtn.__mem);
        wholeBtn.__recording = false;
        const text = JSON.stringify(res, null, 1);
        const ok = await copyText(text);
        wholeBtn.textContent = ok ? '✅ Copied - paste it into the chat (tap to record again)' : '🔎 Done - copy the text below (tap to record again)';
      }
    });
    dbgBtn.addEventListener('click', async () => {
      let text = '';
      try { text = await debugReport(); } catch (e) { text = 'report failed: ' + e; }
      const ok = await copyText(text);
      dbgBtn.textContent = ok ? '✅ Copied - paste it into the chat' : '📋 Select the text below and copy it manually';
    });
    clrBtn.addEventListener('click', () => { L.clearNosFix(); refresh(); });
    rstBtn.addEventListener('click', () => { L.disable(); L.resetScan(); refresh(); });

    async function debugReport() {
      const G = window, o = {};
      const sh = (s, n = 90) => String(s).replace(location.origin, '').slice(0, n);
      try {
        o.live = { scalars: S.scalar, top: S.topSpeed, gear: S.gearNote, status: S.status, why: S.why, flow: S.flow, kind: S.kind, carType: S.carType, boost: S.boost, nos: S.nos };
        o.mem = RAFZ_MEM.describe(); o.probe = L.probe(); o.nosNote = S.nosNote; o.refills = S.refills;
        if (o.probe && o.probe.err) {
          try {
            const cands = RAFZ_MEM.candidates();
            o.scanDiag = cands.slice(0, 2).map(m => L.scanDiag(m, 6000));
          } catch (e) { o.scanDiagErr = String(e); }
          // Read-only: poll game.proc.ctl (an Int32Array, likely a thread-signalling control block) and
          // game.status.ptr every 200ms for 4s. Never writes to them, only reads. Run this WHILE DRIVING for it
          // to mean anything - if nothing changes while sitting at the main menu, that tells us nothing either way.
          try {
            const N = G.__nfsu2;
            if (N && N.game && N.game.proc && N.game.proc.ctl) {
              const ctl = N.game.proc.ctl, samples = [], seenPtr = new Set();
              const t0 = Date.now();
              await new Promise(resolve => {
                const iv = setInterval(() => {
                  try {
                    const row = Array.from(ctl);
                    const ptr = N.game.status ? N.game.status.ptr : null;
                    if (samples.length === 0 || row.some((v, i) => v !== samples[samples.length - 1].ctl[i]) || ptr !== samples[samples.length - 1].ptr) {
                      samples.push({ t: Date.now() - t0, ctl: row, ptr });
                    }
                    seenPtr.add(ptr);
                  } catch (_) {}
                  if (Date.now() - t0 > 4000) { clearInterval(iv); resolve(); }
                }, 200);
              });
              o.ctlPoll = { changedSamples: samples.slice(0, 20), distinctPtrValues: [...seenPtr], totalDistinctSamples: samples.length };
            }
          } catch (e) { o.ctlPollErr = String(e); }
          // Read-only: dump the SOURCE TEXT of game.proc / game.status's function-shaped members (readData, ctl,
          // read) via toString() - this only shows what the code does, it never calls/executes any of it.
          try {
            const N = G.__nfsu2, out = {};
            const srcOf = f => { try { return typeof f === 'function' ? f.toString().slice(0, 600) : ('<not a function: ' + typeof f + '>'); } catch (e) { return '<error: ' + e + '>'; } };
            const shallow = o2 => { const r = {}; try { for (const k of Object.keys(o2).slice(0, 20)) { let d; try { d = Object.getOwnPropertyDescriptor(o2, k); } catch (_) { continue; } r[k] = (d && 'value' in d) ? (typeof d.value === 'function' ? 'function/' + d.value.length : typeof d.value === 'object' && d.value ? ((d.value.constructor && d.value.constructor.name) || 'Object') + '{' + Object.keys(d.value).slice(0, 15).join(',') + '}' : d.value) : '<getter>'; } } catch (e) { r._err = String(e); } return r; };
            if (N && N.game && N.game.proc) {
              out.procShape = shallow(N.game.proc);
              out.readDataSrc = srcOf(N.game.proc.readData);
              out.ctlShape = (N.game.proc.ctl && typeof N.game.proc.ctl === 'object') ? shallow(N.game.proc.ctl) : typeof N.game.proc.ctl;
            }
            if (N && N.game && N.game.status) {
              out.statusShape = shallow(N.game.status);
              out.statusPtr = N.game.status.ptr;
              out.statusReadSrc = srcOf(N.game.status.read);
            }
            o.procProbe = out;
          } catch (e) { o.procProbeErr = String(e); }
        }
        o.page = { url: sh(location.href, 120), isolated: G.crossOriginIsolated, cores: navigator.hardwareConcurrency, ua: navigator.userAgent.slice(0, 80) };
        o.body = document.body ? Object.assign({}, document.body.dataset) : null;
      } catch (e) { o.err = String(e); }
      // ---- extra diagnostics (read-only, no effect on capture) to figure out where the wasm/memory now lives
      try {
        const rs = performance.getEntriesByType('resource');
        o.resourceCount = rs.length;
        o.resources = rs.map(r => ({ u: sh(r.name, 90), t: r.initiatorType, sz: r.transferSize || r.decodedBodySize || 0, dur: Math.round(r.duration) }))
          .sort((a, b) => b.sz - a.sz).slice(0, 40);
      } catch (e) { o.resErr = String(e); }
      const skip = new Set(['window','self','top','parent','frames','opener','document','location','history','navigator','localStorage','sessionStorage','performance','screen','__rafzLive','__rafzMenu','console','RAFZ_MEM','RAFZ_LIVE']);
      try {
        const globals = [];
        for (const k of Object.keys(G)) {
          if (skip.has(k)) continue;
          let d; try { d = Object.getOwnPropertyDescriptor(G, k); } catch (_) { continue; }
          if (!d || !('value' in d) || d.value == null) continue;
          globals.push(k + ':' + (typeof d.value === 'object' ? (d.value.constructor && d.value.constructor.name) : typeof d.value));
        }
        o.pageGlobals = globals.slice(0, 80);
      } catch (e) { o.globErr = String(e); }
      try {
        const found = [], seen = new Set();
        const isMem = x => { try { return x instanceof WebAssembly.Memory; } catch (_) { return false; } };
        const tag = x => Object.prototype.toString.call(x);
        const walk = (x, path, d, maxd) => {
          try {
            if (!x || typeof x !== 'object' || d > maxd || seen.has(x)) return; seen.add(x);
            if (isMem(x)) { found.push(path + ' = Memory ' + Math.round(x.buffer.byteLength / 1048576) + 'MB'); return; }
            if (tag(x) === '[object SharedArrayBuffer]') { found.push(path + ' = SAB ' + Math.round(x.byteLength / 1048576) + 'MB'); return; }
            if (ArrayBuffer.isView(x) || x instanceof ArrayBuffer || x instanceof EventTarget) return;
            for (const k of Object.keys(x).slice(0, 60)) {
              let d2; try { d2 = Object.getOwnPropertyDescriptor(x, k); } catch (_) { continue; }
              if (d2 && 'value' in d2 && d2.value && typeof d2.value === 'object') walk(d2.value, path + '.' + k, d + 1, maxd);
            }
          } catch (_) {}
        };
        for (const k of Object.keys(G)) { if (skip.has(k)) continue; let d; try { d = Object.getOwnPropertyDescriptor(G, k); } catch (_) { continue; } if (d && d.value && typeof d.value === 'object') walk(d.value, 'window.' + k, 1, 4); }
        o.memoryFoundInGlobals = found.slice(0, 15);
      } catch (e) { o.memScanErr = String(e); }
      // ---- deep, read-only dump of window.__nfsu2 (the only non-browser global): list its shape a few levels down,
      // including any Memory/SharedArrayBuffer found anywhere inside it, without invoking any getters.
      try {
        if (G.__nfsu2 && typeof G.__nfsu2 === 'object') {
          const seen2 = new Set(); const lines = [];
          const isMem2 = x => { try { return x instanceof WebAssembly.Memory; } catch (_) { return false; } };
          const tag2 = x => Object.prototype.toString.call(x);
          const shape = (x, path, d) => {
            try {
              if (seen2.has(x)) { lines.push(path + ' = <repeat>'); return; }
              if (d > 6 || lines.length > 300) return;
              seen2.add(x);
              if (isMem2(x)) { lines.push(path + ' = WebAssembly.Memory ' + Math.round(x.buffer.byteLength / 1048576) + 'MB (' + tag2(x.buffer) + ')'); return; }
              if (tag2(x) === '[object SharedArrayBuffer]' || tag2(x) === '[object ArrayBuffer]') { lines.push(path + ' = ' + tag2(x).slice(8, -1) + ' ' + Math.round(x.byteLength / 1024) + 'KB'); return; }
              if (ArrayBuffer.isView(x)) { lines.push(path + ' = ' + x.constructor.name + '[' + x.length + '] on ' + tag2(x.buffer).slice(8, -1)); return; }
              if (x instanceof EventTarget) { lines.push(path + ' = ' + (x.constructor && x.constructor.name || 'EventTarget') + ' (not expanded)'); return; }
              if (typeof x === 'function') { lines.push(path + ' = function ' + (x.name || '') + '/' + x.length); return; }
              const keys = Object.keys(x);
              lines.push(path + ' = ' + (Array.isArray(x) ? 'Array[' + x.length + ']' : (x.constructor && x.constructor.name || 'Object')) + ' {' + keys.slice(0, 30).join(',') + (keys.length > 30 ? ',...' : '') + '}');
              for (const k of keys.slice(0, 30)) {
                let dsc; try { dsc = Object.getOwnPropertyDescriptor(x, k); } catch (_) { continue; }
                if (!dsc || !('value' in dsc)) continue;
                const v = dsc.value;
                if (v && (typeof v === 'object' || typeof v === 'function')) shape(v, path + '.' + k, d + 1);
              }
            } catch (e) { lines.push(path + ' = <error: ' + e + '>'); }
          };
          shape(G.__nfsu2, '__nfsu2', 0);
          o.nfsu2Shape = lines.slice(0, 300);

          // Several top-level keys (memory, game, module, cheats, dev, debug, env, session) are getters,
          // so the generic dump above could not see inside them. Read each one (read-only: never call it as
          // a function, never write anything) and describe what it returns.
          const describeVal = (v) => {
            try {
              if (v == null) return String(v);
              if (isMem2(v)) return 'WebAssembly.Memory ' + Math.round(v.buffer.byteLength / 1048576) + 'MB (' + tag2(v.buffer) + ')';
              const t2 = tag2(v);
              if (t2 === '[object SharedArrayBuffer]' || t2 === '[object ArrayBuffer]') return t2.slice(8, -1) + ' ' + Math.round(v.byteLength / 1024) + 'KB';
              if (ArrayBuffer.isView(v)) return v.constructor.name + '[' + v.length + ']';
              if (typeof v === 'function') return 'function ' + (v.name || '(anon)') + '/' + v.length;
              if (typeof v !== 'object') return typeof v + ' ' + JSON.stringify(v).slice(0, 80);
              const keys = Object.keys(v);
              const nested = {};
              for (const k of keys.slice(0, 25)) {
                let d3; try { d3 = Object.getOwnPropertyDescriptor(v, k); } catch (_) { continue; }
                if (!d3) continue;
                if ('value' in d3) {
                  const vv = d3.value;
                  nested[k] = (vv == null) ? String(vv)
                    : isMem2(vv) ? ('Memory ' + Math.round(vv.buffer.byteLength / 1048576) + 'MB')
                    : (tag2(vv) === '[object SharedArrayBuffer]') ? ('SAB ' + Math.round(vv.byteLength / 1048576) + 'MB')
                    : ArrayBuffer.isView(vv) ? (vv.constructor.name + '[' + vv.length + ']')
                    : typeof vv === 'function' ? 'function/' + vv.length
                    : typeof vv === 'object' ? ((vv.constructor && vv.constructor.name) || 'Object') + '{' + Object.keys(vv).slice(0, 15).join(',') + '}'
                    : typeof vv === 'string' ? vv.slice(0, 60) : vv;
                } else nested[k] = '<getter>';
              }
              return ((v.constructor && v.constructor.name) || 'Object') + ' ' + JSON.stringify(nested);
            } catch (e) { return '<error reading: ' + e + '>'; }
          };
          const probeKeys = ['memory', 'module', 'game', 'cheats', 'dev', 'debug', 'env', 'session', 'log', 'notice', 'phase'];
          const got = {};
          for (const k of probeKeys) {
            try { got[k] = describeVal(G.__nfsu2[k]); } catch (e) { got[k] = '<threw: ' + e + '>'; }
          }
          o.nfsu2Values = got;
        } else { o.nfsu2Shape = '(window.__nfsu2 not found or not an object)'; }
      } catch (e) { o.nfsu2Err = String(e); }
      try { o.serviceWorkers = (await navigator.serviceWorker.getRegistrations()).map(r => sh(r.scope)); } catch (_) { o.serviceWorkers = 'n/a'; }
      return JSON.stringify(o, null, 1);
    }

    const refresh = () => {
      const st = L.state;
      statusEl.textContent = st.status + (st.nosNote ? ' · ' + st.nosNote : '') + (st.refills ? ' · refills ' + st.refills : '');
      rows.forEach(f => f());
      nosBtn.textContent = '⚡ Infinite NOS: ' + (st.nos ? 'ON' : 'OFF'); nosBtn.classList.toggle('on', !!st.nos);
      if (st.nosTest.running) findBtn.textContent = '✅ Does the NOS bar follow this? TAP NOW — ' + st.nosTest.label;
      else if (st.nosTest.label && !st.nosFix) findBtn.textContent = '🧪 ' + st.nosTest.label + ' (tap to retry)';
      else if (st.nosFix) findBtn.textContent = '🧪 NOS refill saved: ' + st.nosFix.label + ' (tap to find again)';
      else findBtn.textContent = '🧪 Find NOS refill (watch the bar empty, then fill)';
    };
    const toggle = force => {
      open = typeof force === 'boolean' ? force : !open;
      panel.classList.toggle('show', open); fab.classList.toggle('open', open);
      panel.style.display = open ? 'flex' : 'none';
      if (open) refresh();
    };
    fab.addEventListener('click', () => { if (!fab.__moved) toggle(); });
    closeBtn.addEventListener('click', () => toggle(false));
    document.addEventListener('keydown', e => { if (e.key === 'F6') { e.preventDefault(); toggle(); } }, true);

    // draggable button (position remembered)
    try {
      const p = JSON.parse(localStorage.getItem('rafz666Pos') || 'null');
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) { fab.style.left = Math.max(0, Math.min(p.x, innerWidth - (fab.offsetWidth || 110))) + 'px'; fab.style.top = Math.max(0, Math.min(p.y, innerHeight - (fab.offsetHeight || 36))) + 'px'; }
    } catch (_) {}
    let drag = null;
    fab.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, l: parseFloat(fab.style.left) || 6, t: parseFloat(fab.style.top) || innerHeight * 0.42 }; fab.__moved = false; try { fab.setPointerCapture(e.pointerId); } catch (_) {} });
    fab.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!fab.__moved && Math.hypot(dx, dy) < 8) return;
      fab.__moved = true;
      fab.style.left = Math.max(0, Math.min(drag.l + dx, innerWidth - (fab.offsetWidth || 110))) + 'px';
      fab.style.top = Math.max(0, Math.min(drag.t + dy, innerHeight - (fab.offsetHeight || 36))) + 'px';
    });
    const endDrag = () => {
      if (drag && fab.__moved) { try { localStorage.setItem('rafz666Pos', JSON.stringify({ x: parseFloat(fab.style.left), y: parseFloat(fab.style.top) })); } catch (_) {} setTimeout(() => { fab.__moved = false; }, 0); }
      drag = null;
    };
    fab.addEventListener('pointerup', endDrag); fab.addEventListener('pointercancel', endDrag);

    // Only run tick() (and the memory scan/pointer lookup it triggers) while the menu is open, or while a feature
    // is actually turned on - never in the background the instant the page loads. With everything off and the menu
    // closed, this stays completely silent, so it can never compete with the game's own loading for the CPU.
    const idle = () => {
      const s = L.state;
      return !s.nos && s.boost === 1 && s.topSpeed === 1 && Object.values(s.scalar).every(v => v === 1) && !s.nosTest.running && !s.recording;
    };
    setInterval(() => { if (open || !idle()) { try { L.tick(); } catch (_) {} } if (open) refresh(); }, 125);
    refresh();
    window.__rafzMenu = { toggle, refresh };      // handy for tests
  }
  const start = () => { try { build(); } catch (e) { console.error('rafz666 menu failed', e); } };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
})();