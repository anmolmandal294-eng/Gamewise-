/*!
 * GameWise Resilience Layer v62 — connection, presence and auth self-healing
 * Copyright (c) 2026 Arvind Kumar — GameWise Official Platform. All Rights Reserved.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * app.js runs its whole session setup (anonymous sign-in, presence write, every
 * realtime listener) inside ONE async onAuthStateChanged callback. A single
 * failed network call in there — very common on slow mobile data, on a VPN or
 * right after switching Wi-Fi/mobile data — throws, and the rest of the setup
 * never runs. The player then sits on "Connecting..." forever, never appears
 * online, and matchmaking never finds an opponent: the "kabhi kabhi problem".
 *
 * This layer runs BEFORE app.js (classic script, no build step) and repairs
 * that class of failure at runtime:
 *
 *   1. Real connection state from Firebase `.info/connected` (not navigator.onLine,
 *      which lies when a VPN / proxy / captive portal is in front of the socket).
 *   2. Watchdog that re-cycles the Firebase transport with backoff when the
 *      socket silently dies (typical VPN drop / network switch).
 *   3. Presence keeper: keeps `presence/<deviceId>` fresh even if the app's own
 *      heartbeat stops, and refreshes it on reconnect, tab focus and network
 *      change. Uses the exact same schema as app.js, so it is invisible to the
 *      rest of the platform.
 *   4. Anonymous sign-in retry with backoff — app.js only ever tries once.
 *   5. Non-blocking status banner + header dot (never blocks gameplay).
 *   6. Boot guard: if app.js itself fails to load (broken/stale PWA cache) the
 *      player gets a friendly retry card with a hard cache reset instead of a
 *      blank screen.
 *   7. Small helpers (GameWiseNet.withTimeout / retry / getState) for game code.
 *
 * Install: add ONE line in index.html, before the app.js module script:
 *   <script src="./gamewise-resilience.js?v=62"></script>
 */

(function (global) {
  "use strict";

  var VERSION = "62.0.0";
  var FB_CDN = "https://www.gstatic.com/firebasejs/10.12.2/";
  var DB_URL_FALLBACK = "https://gamewise-5e33a-default-rtdb.firebaseio.com";
  var DEVICE_KEY_RE = /^GW-DEV-[A-Z0-9]{6,}$/;
  var SESSION_ID = "gw_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  var CONFIG = {
    connectGraceMs: 9000,          // how long a "disconnected" signal is tolerated before we act
    watchdogTickMs: 5000,
    reconnectBackoffMs: [0, 2500, 6000, 14000, 26000, 45000],
    probeTimeoutMs: 7000,
    presenceStaleMs: 26000,        // app.js heartbeats every 15s; 26s = safe margin
    presenceTickMs: 5000,
    authGraceMs: 6000,             // give app.js time to do its own first attempt
    authRetryMs: [5000, 9000, 16000, 30000, 60000],
    bannerAutoHideMs: 2600,
    bootGuardMs: 20000
  };

  var STRINGS = {
    en: {
      offline: "No internet. Game will reconnect automatically.",
      blocked: "Network or VPN is blocking the game server. Turn off VPN or switch network.",
      reconnecting: "Reconnecting…",
      restored: "Back online",
      retry: "Retry",
      hardRetry: "Reset & retry",
      loadFail: "GameWise could not finish loading. Check your internet and try again.",
      loadFailHint: "If this keeps happening, tap Reset & retry — it clears the old cached copy of the app.",
      statusConnecting: "● Connecting...",
      statusLive: "● Live Synced",
      statusReconnecting: "● Reconnecting...",
      statusOffline: "● Offline"
    },
    hi: {
      offline: "इंटरनेट नहीं है। गेम अपने आप दोबारा जुड़ जाएगा।",
      blocked: "नेटवर्क या VPN गेम सर्वर को ब्लॉक कर रहा है। VPN बंद करें या नेटवर्क बदलें।",
      reconnecting: "दोबारा जुड़ रहे हैं…",
      restored: "फिर से ऑनलाइन",
      retry: "दोबारा कोशिश",
      hardRetry: "रीसेट करें",
      loadFail: "गेमवाइज़ पूरी तरह लोड नहीं हो पाया। इंटरनेट चेक करके दोबारा कोशिश करें।",
      loadFailHint: "अगर बार-बार ऐसा हो, तो 'रीसेट करें' दबाएं — पुराना कैश साफ हो जाएगा।",
      statusConnecting: "● कनेक्ट हो रहा है...",
      statusLive: "● लाइव सिंक",
      statusReconnecting: "● दोबारा जुड़ रहे हैं...",
      statusOffline: "● ऑफलाइन"
    },
    bn: {
      offline: "ইন্টারনেট নেই। গেম নিজে থেকেই আবার যুক্ত হবে।",
      blocked: "নেটওয়ার্ক বা VPN গেম সার্ভার আটকে দিচ্ছে। VPN বন্ধ করুন বা নেটওয়ার্ক বদলান।",
      reconnecting: "আবার যুক্ত হচ্ছে…",
      restored: "আবার অনলাইন",
      retry: "আবার চেষ্টা",
      hardRetry: "রিসেট করুন",
      loadFail: "গেমওয়াইজ সম্পূর্ণ লোড হয়নি। ইন্টারনেট দেখে আবার চেষ্টা করুন।",
      loadFailHint: "বারবার হলে 'রিসেট করুন' চাপুন — পুরনো ক্যাশ মুছে যাবে।",
      statusConnecting: "● কানেক্ট হচ্ছে...",
      statusLive: "● লাইভ সিঙ্ক",
      statusReconnecting: "● আবার যুক্ত হচ্ছে...",
      statusOffline: "● অফলাইন"
    },
    es: {
      offline: "Sin internet. El juego se reconectará solo.",
      blocked: "La red o la VPN bloquea el servidor. Desactiva la VPN o cambia de red.",
      reconnecting: "Reconectando…",
      restored: "En línea de nuevo",
      retry: "Reintentar",
      hardRetry: "Restablecer",
      loadFail: "GameWise no pudo terminar de cargar. Revisa tu internet e inténtalo otra vez.",
      loadFailHint: "Si sigue pasando, pulsa Restablecer: borra la copia antigua en caché.",
      statusConnecting: "● Conectando...",
      statusLive: "● Sincronizado",
      statusReconnecting: "● Reconectando...",
      statusOffline: "● Sin conexión"
    }
  };

  var state = {
    installed: false,
    fb: null,                 // { appMod, dbMod, authMod, app, db, auth }
    connected: null,          // true | false | null (unknown yet)
    online: navigatorOnline(),
    serverReachable: null,    // true | false | null  (Firebase host reachable at HTTP level)
    lastConnectedAt: 0,
    disconnectedSince: 0,
    reconnectAttempt: 0,
    lastReconnectAt: 0,
    reconnectTimer: null,
    presenceDeviceId: "",
    presenceUid: "",
    presenceLastTs: 0,
    presenceWrites: 0,
    presenceFails: 0,
    presenceBound: false,
    authUid: "",
    authAttempts: 0,
    lastAuthAttemptAt: 0,
    bannerMode: "",
    bannerHideTimer: null,
    recoveryShown: false,
    bootErrors: 0,
    bootFailureTimer: null
  };

  var bannerEl = null;
  var styleInjected = false;

  // ------------------------------------------------------------------ utils

  function navigatorOnline() {
    try {
      return !(typeof navigator !== "undefined" && navigator.onLine === false);
    } catch (e) {
      return true;
    }
  }

  function now() {
    return Date.now();
  }

  function safeGet(key) {
    try {
      return global.localStorage ? global.localStorage.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, val) {
    try {
      if (global.localStorage) global.localStorage.setItem(key, val);
    } catch (e) {}
  }

  function sessionGet(key) {
    try {
      return global.sessionStorage ? global.sessionStorage.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function sessionSet(key, val) {
    try {
      if (global.sessionStorage) global.sessionStorage.setItem(key, val);
    } catch (e) {}
  }

  function currentLang() {
    var l = (safeGet("gw_lang") || "en").toLowerCase();
    return STRINGS[l] ? l : "en";
  }

  function t(key) {
    var lang = currentLang();
    return (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.en[key] || key;
  }

  function log() {
    if (!global.console || !global.console.warn) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift("[GameWise Resilience]");
    global.console.warn.apply(global.console, args);
  }

  function emit(evtName, detail) {
    try {
      if (typeof global.dispatchEvent === "function" && typeof global.CustomEvent === "function") {
        global.dispatchEvent(new global.CustomEvent("gw:net-" + evtName, { detail: detail || {} }));
      }
    } catch (e) {}
  }

  /**
   * Rejects with code "timeout" if the promise does not settle in time.
   * Use it around any Firebase call that must not hang a player forever.
   */
  function withTimeout(promise, ms, label) {
    var limit = Number(ms) > 0 ? Number(ms) : 12000;
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        var err = new Error("Timed out" + (label ? " (" + label + ")" : "") + " after " + limit + "ms");
        err.code = "timeout";
        err.isTimeout = true;
        reject(err);
      }, limit);
      Promise.resolve(promise).then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      }, function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  function isRetryableError(err) {
    if (!err) return false;
    if (err.isTimeout || err.code === "timeout") return true;
    var code = String(err.code || "");
    if (!code) return true; // plain network TypeError
    return (
      code === "auth/network-request-failed" ||
      code === "database/unavailable" ||
      code === "database/disconnected" ||
      code === "unavailable" ||
      code === "network-request-failed" ||
      code === "ETIMEDOUT" ||
      code === "ENOTFOUND"
    );
  }

  /**
   * Runs fn with exponential backoff. Never retries permanent (auth/permission)
   * errors, so a real "permission denied" is surfaced immediately.
   */
  function retry(fn, opts) {
    var o = opts || {};
    var attempts = Math.max(1, Number(o.attempts) || 3);
    var base = Number(o.baseDelay) || 600;
    var max = Number(o.maxDelay) || 8000;
    var i = 0;
    function run() {
      i += 1;
      return Promise.resolve()
        .then(fn)
        .catch(function (err) {
          var canRetry = i < attempts && (o.retryAll === true || isRetryableError(err));
          if (!canRetry) throw err;
          if (typeof o.onAttempt === "function") {
            try { o.onAttempt(i, err); } catch (e) {}
          }
          var wait = Math.min(max, Math.round(base * Math.pow(1.8, i - 1))) + Math.round(Math.random() * 120);
          return new Promise(function (r) { setTimeout(r, wait); }).then(run);
        });
    }
    return run();
  }

  // --------------------------------------------------------------- device id
  // Same scheme as app.js so both writers address the SAME presence node.
  function resolveDeviceId() {
    var existing = safeGet("gw_device_id");
    if (existing && DEVICE_KEY_RE.test(existing)) return existing;
    var hwSig = [
      (typeof navigator !== "undefined" && navigator.platform) || "P",
      (typeof screen !== "undefined" ? screen.width + "x" + screen.height : "0x0"),
      (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4,
      (function () {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        } catch (e) {
          return "UTC";
        }
      })()
    ].join("|");
    var h = 2166136261;
    for (var i = 0; i < hwSig.length; i++) {
      h ^= hwSig.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    var randPart = (global.crypto && global.crypto.getRandomValues)
      ? Array.prototype.map.call(global.crypto.getRandomValues(new Uint32Array(2)), function (n) {
          return n.toString(36).toUpperCase();
        }).join("").slice(0, 8)
      : Math.random().toString(36).slice(2, 10).toUpperCase();
    var fresh = "GW-DEV-" + (h >>> 0).toString(36).toUpperCase() + randPart;
    safeSet("gw_device_id", fresh);
    return fresh;
  }

  // ---------------------------------------------------------------- UI bits

  function injectStyle() {
    if (styleInjected || typeof document === "undefined" || !document.head) return;
    styleInjected = true;
    var css = "" +
      "#gwNetBanner{position:fixed;left:50%;bottom:calc(88px + env(safe-area-inset-bottom,0px));transform:translateX(-50%) translateY(16px);" +
      "z-index:2147482900;display:flex;align-items:center;gap:10px;max-width:min(92vw,470px);padding:10px 14px;border-radius:14px;" +
      "font:600 12.5px/1.4 'Plus Jakarta Sans',system-ui,-apple-system,sans-serif;color:#f8fafc;background:rgba(15,23,42,.97);" +
      "border:1px solid rgba(148,163,184,.35);box-shadow:0 18px 42px rgba(0,0,0,.72);opacity:0;pointer-events:none;" +
      "transition:opacity .18s ease,transform .18s ease;}" +
      "#gwNetBanner.gw-show{opacity:1;transform:translateX(-50%) translateY(0);pointer-events:auto;}" +
      "#gwNetBanner.gw-bad{border-color:rgba(244,63,94,.6);}" +
      "#gwNetBanner.gw-good{border-color:rgba(16,185,129,.6);}" +
      "#gwNetBanner .gw-net-txt{flex:1 1 auto;}" +
      "#gwNetBanner .gw-net-btn{flex:0 0 auto;border:0;cursor:pointer;padding:6px 12px;border-radius:10px;font:800 11.5px/1.2 'Plus Jakarta Sans',system-ui,sans-serif;" +
      "background:#4f46e5;color:#fff;}" +
      "#gwNetBanner .gw-net-btn:active{transform:scale(.97);}" +
      "#gwNetRecovery{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;" +
      "background:rgba(2,6,23,.94);font:600 13px/1.5 'Plus Jakarta Sans',system-ui,-apple-system,sans-serif;color:#e2e8f0;}" +
      "#gwNetRecovery .gw-rec-card{max-width:420px;width:100%;background:linear-gradient(160deg,#0f172a,#070d1d);border:1px solid rgba(148,163,184,.28);" +
      "border-radius:18px;padding:20px;box-shadow:0 24px 64px rgba(0,0,0,.85);text-align:center;}" +
      "#gwNetRecovery h2{margin:0 0 8px;font-size:15px;font-weight:800;color:#fff;}" +
      "#gwNetRecovery p{margin:0 0 14px;font-size:12px;color:#94a3b8;}" +
      "#gwNetRecovery button{width:100%;margin-top:8px;border:0;cursor:pointer;padding:11px 14px;border-radius:12px;" +
      "font:800 12.5px/1.2 'Plus Jakarta Sans',system-ui,sans-serif;background:#4f46e5;color:#fff;}" +
      "#gwNetRecovery button.gw-rec-ghost{background:rgba(148,163,184,.16);color:#cbd5e1;}";
    var style = document.createElement("style");
    style.id = "gwNetStyle";
    style.textContent = css;
    document.head.appendChild(style);
  }

  function ensureBanner() {
    if (typeof document === "undefined" || !document.body) return null;
    if (bannerEl && bannerEl.parentNode) return bannerEl;
    injectStyle();
    bannerEl = document.createElement("div");
    bannerEl.id = "gwNetBanner";
    bannerEl.setAttribute("role", "status");
    bannerEl.setAttribute("aria-live", "polite");
    bannerEl.innerHTML = '<span class="gw-net-txt"></span><button type="button" class="gw-net-btn hidden"></button>';
    document.body.appendChild(bannerEl);
    return bannerEl;
  }

  function showBanner(mode, text, action) {
    var el = ensureBanner();
    if (!el) return;
    var txt = el.querySelector(".gw-net-txt");
    var btn = el.querySelector(".gw-net-btn");
    if (!txt || !btn) return;

    clearTimeout(state.bannerHideTimer);
    txt.textContent = text || "";
    el.className = "gw-show " + (mode === "good" ? "gw-good" : mode === "bad" ? "gw-bad" : "");

    if (action && action.label) {
      btn.textContent = action.label;
      btn.classList.remove("hidden");
      btn.onclick = function (ev) {
        ev.preventDefault();
        try { action.onClick(); } catch (e) {}
      };
    } else {
      btn.classList.add("hidden");
      btn.onclick = null;
    }
    state.bannerMode = mode;
  }

  function hideBanner() {
    if (!bannerEl) return;
    clearTimeout(state.bannerHideTimer);
    bannerEl.className = "";
    state.bannerMode = "";
  }

  function flashRestored() {
    showBanner("good", t("restored"), null);
    clearTimeout(state.bannerHideTimer);
    state.bannerHideTimer = setTimeout(hideBanner, CONFIG.bannerAutoHideMs);
  }

  function setHeaderStatus(kind) {
    if (typeof document === "undefined") return;
    var el = document.getElementById("dbConnectionStatus");
    if (!el) return;
    var map = {
      live: ["statusLive", "text-[10px] text-emerald-400 font-semibold"],
      connecting: ["statusConnecting", "text-[10px] text-amber-300 font-semibold"],
      reconnecting: ["statusReconnecting", "text-[10px] text-amber-300 font-semibold"],
      offline: ["statusOffline", "text-[10px] text-rose-400 font-semibold"]
    };
    var entry = map[kind] || map.connecting;
    var label = t(entry[0]);
    if (el.textContent !== label) el.textContent = label;
    if (el.className !== entry[1]) el.className = entry[1];
  }

  // ------------------------------------------------------------ firebase load

  function waitForFirebaseApp(appMod) {
    var started = now();
    return new Promise(function (resolve, reject) {
      (function poll() {
        var apps = [];
        try {
          apps = appMod.getApps();
        } catch (e) {
          apps = [];
        }
        if (apps && apps.length) {
          resolve(apps[0]);
          return;
        }
        if (now() - started > 90000) {
          reject(new Error("Firebase app never initialised"));
          return;
        }
        setTimeout(poll, 250);
      })();
    });
  }

  function attachFirebase() {
    if (state.fb) return Promise.resolve(state.fb);
    return Promise.all([
      import(FB_CDN + "firebase-app.js"),
      import(FB_CDN + "firebase-database.js"),
      import(FB_CDN + "firebase-auth.js")
    ]).then(function (mods) {
      var appMod = mods[0];
      var dbMod = mods[1];
      var authMod = mods[2];
      return waitForFirebaseApp(appMod).then(function (app) {
        var bundle = {
          appMod: appMod,
          dbMod: dbMod,
          authMod: authMod,
          app: app,
          db: dbMod.getDatabase(app),
          auth: authMod.getAuth(app)
        };
        state.fb = bundle;
        return bundle;
      });
    }).catch(function (err) {
      // Dynamic import failure = CDN blocked (VPN/proxy/DNS). Retry later instead
      // of dying silently: the boot guard keeps the player informed.
      log("Firebase modules not reachable yet:", err && err.message);
      state.serverReachable = false;
      updateHealthUI();
      setTimeout(function () {
        attachFirebase().catch(function () {});
      }, 8000);
      throw err;
    });
  }

  // ----------------------------------------------------------------- probing

  function probeServer() {
    if (typeof fetch !== "function") return Promise.resolve(null);
    var url = DB_URL_FALLBACK + "/.json?shallow=true";
    var controller = null;
    var opts = { method: "GET", mode: "no-cors", cache: "no-store", credentials: "omit" };
    try {
      if (typeof AbortController === "function") {
        controller = new AbortController();
        opts.signal = controller.signal;
      }
    } catch (e) {}
    var p = fetch(url, opts).then(function () {
      return true;
    }).catch(function () {
      return false;
    });
    return withTimeout(p, CONFIG.probeTimeoutMs, "probe").catch(function () {
      return false;
    }).then(function (reachable) {
      state.serverReachable = reachable;
      return reachable;
    });
  }

  // --------------------------------------------------------- connection core

  function cycleTransport(reason) {
    var fb = state.fb;
    if (!fb) return;
    var attempt = state.reconnectAttempt;
    var wait = CONFIG.reconnectBackoffMs[Math.min(attempt, CONFIG.reconnectBackoffMs.length - 1)];
    state.reconnectAttempt = attempt + 1;
    state.lastReconnectAt = now();
    log("re-cycling Firebase transport (" + (reason || "watchdog") + "), attempt " + (attempt + 1));

    if (wait > 0) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = setTimeout(function () {
        hardCycle();
      }, wait);
    } else {
      hardCycle();
    }

    function hardCycle() {
      try {
        fb.dbMod.goOffline(fb.db);
      } catch (e) {}
      setTimeout(function () {
        try {
          fb.dbMod.goOnline(fb.db);
        } catch (e) {}
      }, 350 + Math.round(Math.random() * 400));
    }
  }

  function markConnected(isConnected) {
    var changed = state.connected !== isConnected;
    state.connected = isConnected;
    if (isConnected) {
      state.lastConnectedAt = now();
      state.disconnectedSince = 0;
      state.reconnectAttempt = 0;
      // A fresh socket can be a fresh auth session (VPN switch, token refresh).
      touchPresence("connected");
      if (changed && state.bannerMode !== "good") flashRestored();
    } else {
      if (!state.disconnectedSince) state.disconnectedSince = now();
    }
    if (changed) {
      setHeaderStatus(isConnected ? (state.authUid ? "live" : "connecting") : "reconnecting");
      emit(isConnected ? "connected" : "disconnected", { at: now() });
    }
    updateHealthUI();
  }

  function updateHealthUI() {
    if (state.connected === true) {
      setHeaderStatus(state.authUid ? "live" : "connecting");
      return;
    }
    if (state.online === false) {
      setHeaderStatus("offline");
      showBanner("bad", t("offline"), {
        label: t("retry"),
        onClick: function () {
          probeServer().then(function (ok) {
            if (ok) forceReconnect("manual");
          });
        }
      });
      return;
    }
    if (state.serverReachable === false) {
      setHeaderStatus("reconnecting");
      showBanner("bad", t("blocked"), {
        label: t("retry"),
        onClick: function () {
          forceReconnect("manual");
        }
      });
      return;
    }
    if (state.disconnectedSince && now() - state.disconnectedSince > CONFIG.connectGraceMs) {
      setHeaderStatus("reconnecting");
      showBanner("reconnecting", t("reconnecting"), null);
      return;
    }
    setHeaderStatus("connecting");
  }

  function forceReconnect(reason) {
    state.reconnectAttempt = 0;
    cycleTransport(reason || "manual");
    probeServer();
  }

  function startWatchdog() {
    setInterval(function () {
      if (!state.fb) return;
      if (state.connected === true) return;
      if (state.online === false) {
        updateHealthUI();
        return;
      }
      var silence = state.disconnectedSince ? now() - state.disconnectedSince : 0;
      if (silence >= CONFIG.connectGraceMs) {
        // Socket is dead but the browser thinks it is online: this is the VPN /
        // proxy / network-switch case. Probe, then cycle the transport.
        probeServer().then(function () {
          updateHealthUI();
          cycleTransport("silent-drop");
        });
      }
    }, CONFIG.watchdogTickMs);
  }

  // ---------------------------------------------------------------- presence

  function presencePayload() {
    var uid = state.presenceUid || state.authUid;
    return {
      uid: uid,
      deviceId: state.presenceDeviceId,
      sessionId: SESSION_ID,
      name: (safeGet("gw_player_name") || "Player").slice(0, 20),
      online: true,
      ts: now()
    };
  }

  function writePresence(reason) {
    var fb = state.fb;
    if (!fb || !state.presenceDeviceId) return Promise.resolve(false);
    var uid = state.authUid || (fb.auth.currentUser && fb.auth.currentUser.uid) || "";
    if (!uid) return Promise.resolve(false);
    state.presenceUid = uid;

    var nodeRef = fb.dbMod.ref(fb.db, "presence/" + state.presenceDeviceId);
    var payload = presencePayload();
    // `update` merges, so if app.js already owns this node with role/avatar/name
    // we only refresh freshness fields and never clobber its data.
    var op = state.presenceLastTs
      ? fb.dbMod.update(nodeRef, { uid: payload.uid, deviceId: payload.deviceId, sessionId: payload.sessionId, online: true, ts: payload.ts })
      : fb.dbMod.set(nodeRef, payload);

    return withTimeout(Promise.resolve(op), 10000, "presence-write").then(function () {
      state.presenceLastTs = payload.ts;
      state.presenceWrites += 1;
      state.presenceFails = 0;
      emit("presence-ok", { reason: reason, ts: payload.ts });
      return true;
    }).catch(function (err) {
      state.presenceFails += 1;
      if (state.presenceFails === 1 || state.presenceFails % 5 === 0) {
        log("presence write failed (" + state.presenceFails + "x):", err && (err.code || err.message));
      }
      return false;
    });
  }

  function touchPresence(reason) {
    if (state.connected !== true) return;
    var age = state.presenceLastTs ? now() - state.presenceLastTs : Infinity;
    if (age < 3000) return; // just written, no need to spam
    writePresence(reason);
  }

  function bindPresence(fb) {
    if (state.presenceBound) return;
    state.presenceBound = true;
    state.presenceDeviceId = resolveDeviceId();
    var nodeRef = fb.dbMod.ref(fb.db, "presence/" + state.presenceDeviceId);

    // One cheap listener: tells us whether the server still sees us as fresh,
    // including when app.js wrote it (so we only step in when it stops).
    fb.dbMod.onValue(nodeRef, function (snap) {
      var val = snap && snap.val ? snap.val() : null;
      var ts = Number(val && val.ts) || 0;
      if (ts > state.presenceLastTs) state.presenceLastTs = ts;
    }, function () {});

    setInterval(function () {
      if (!state.fb) return;
      var uid = state.authUid || (state.fb.auth.currentUser && state.fb.auth.currentUser.uid) || "";
      if (!uid || state.connected !== true) return;
      var age = state.presenceLastTs ? now() - state.presenceLastTs : Infinity;
      if (age > CONFIG.presenceStaleMs) writePresence("keeper");
    }, CONFIG.presenceTickMs);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") {
          touchPresence("visible");
          if (state.connected !== true && state.online) cycleTransport("visibility");
        }
      });
    }
    global.addEventListener("pageshow", function () { touchPresence("pageshow"); });
    global.addEventListener("focus", function () { touchPresence("focus"); });
  }

  // -------------------------------------------------------------------- auth

  function redirectPending() {
    try {
      var q = String((global.location && global.location.search) || "");
      var h = String((global.location && global.location.hash) || "");
      if (/apiKey=|mode=signIn|oobCode=|link=/.test(q + h)) return true;
    } catch (e) {}
    return sessionGet("gw_google_redirect_pending") === "1";
  }

  function startAuthKeeper(fb) {
    fb.authMod.onAuthStateChanged(fb.auth, function (user) {
      var uid = user ? user.uid : "";
      var changed = uid !== state.authUid;
      state.authUid = uid;
      if (uid) {
        state.authAttempts = 0;
        state.lastAuthAttemptAt = 0;
        if (state.presenceDeviceId) {
          fb.dbMod.onDisconnect(fb.dbMod.ref(fb.db, "presence/" + state.presenceDeviceId)).remove().catch(function () {});
        }
        if (changed) touchPresence("auth");
        setHeaderStatus(state.connected === true ? "live" : "connecting");
      }
    }, function (err) {
      log("auth state listener:", err && err.code);
    });

    setInterval(function () {
      if (state.online === false) return;
      if (state.authUid) return;
      if (redirectPending()) return;
      if (now() - state.lastAuthAttemptAt < CONFIG.authRetryMs[Math.min(state.authAttempts, CONFIG.authRetryMs.length - 1)]) return;
      if (now() < 1000 * 60) return;
      state.lastAuthAttemptAt = now();
      state.authAttempts += 1;
      // app.js sets its anon-signin flag to true BEFORE awaiting and never resets
      // it on failure, so one network blip leaves the session dead. We retry.
      withTimeout(fb.authMod.signInAnonymously(fb.auth), 15000, "anon-signin").then(function () {
        state.authAttempts = 0;
      }).catch(function (err) {
        log("anonymous sign-in retry failed:", err && (err.code || err.message));
      });
    }, 5000);
  }

  function socketWatch(fb) {
    fb.dbMod.onValue(fb.dbMod.ref(fb.db, ".info/connected"), function (snap) {
      markConnected(Boolean(snap && snap.val() === true));
    }, function (err) {
      log("connection listener error:", err && err.code);
    });
  }

  // --------------------------------------------------------------- boot guard

  function hardRecover() {
    sessionSet("gw_hard_recover_at", String(now()));
    var tasks = [];
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        tasks.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(regs.map(function (r) { return r.unregister().catch(function () {}); }));
        }).catch(function () {}));
      }
      if (global.caches && global.caches.keys) {
        tasks.push(global.caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return global.caches.delete(k).catch(function () {}); }));
        }).catch(function () {}));
      }
    } catch (e) {}
    Promise.all(tasks).then(function () {
      var url = String(global.location.href).split("#")[0].replace(/[?&]gwcb=\d+/, "");
      url += (url.indexOf("?") === -1 ? "?" : "&") + "gwcb=" + now();
      global.location.replace(url);
    });
  }

  function showRecovery() {
    if (state.recoveryShown || typeof document === "undefined" || !document.body) return;
    state.recoveryShown = true;
    injectStyle();
    var wrap = document.createElement("div");
    wrap.id = "gwNetRecovery";
    wrap.innerHTML =
      '<div class="gw-rec-card">' +
      "<h2>" + t("loadFail") + "</h2>" +
      "<p>" + t("loadFailHint") + "</p>" +
      '<button type="button" class="gw-rec-primary">' + t("hardRetry") + "</button>" +
      '<button type="button" class="gw-rec-ghost">' + t("retry") + "</button>" +
      "</div>";
    document.body.appendChild(wrap);
    var primary = wrap.querySelector(".gw-rec-primary");
    var ghost = wrap.querySelector(".gw-rec-ghost");
    if (primary) primary.addEventListener("click", hardRecover);
    if (ghost) {
      ghost.addEventListener("click", function () {
        var url = String(global.location.href).split("#")[0];
        global.location.replace(url);
      });
    }
  }

  function appBooted() {
    try {
      return Boolean(document.body && document.body.classList.contains("gw-app-ready"));
    } catch (e) {
      return false;
    }
  }

  function installBootGuard() {
    global.addEventListener("error", function (ev) {
      var target = ev && ev.target;
      if (target && target.tagName === "SCRIPT") {
        var src = String(target.src || "");
        if (/app\.js|gamewise-resilience\.js|firebase/.test(src)) {
          state.bootErrors += 1;
          log("script failed to load:", src);
          if (!appBooted()) showRecovery();
        }
        return;
      }
      if (!appBooted() && ev && ev.message) state.bootErrors += 1;
    }, true);

    global.addEventListener("unhandledrejection", function (ev) {
      if (appBooted()) return;
      state.bootErrors += 1;
      var reason = ev && ev.reason;
      log("unhandled rejection during boot:", reason && (reason.code || reason.message));
      if (state.bootErrors >= 2) showRecovery();
    });

    state.bootFailureTimer = setTimeout(function () {
      if (appBooted()) return;
      var body = document.body;
      if (!body) return;
      // Splash still covering the app after the guard window = the module never
      // produced a working session. Offer recovery instead of a frozen screen.
      var splash = document.getElementById("gw-splash-screen");
      var splashVisible = splash && !splash.classList.contains("gw-splash-hide");
      if (splashVisible || state.bootErrors > 0) showRecovery();
    }, CONFIG.bootGuardMs);
  }

  // ----------------------------------------------------------------- install

  function install() {
    if (state.installed) return GameWiseNet;
    state.installed = true;

    global.addEventListener("online", function () {
      state.online = true;
      setHeaderStatus("connecting");
      probeServer().then(function (ok) {
        if (ok) forceReconnect("online-event");
        else updateHealthUI();
      });
    });

    global.addEventListener("offline", function () {
      state.online = false;
      state.disconnectedSince = state.disconnectedSince || now();
      updateHealthUI();
    });

    installBootGuard();
    ensureBanner();
    setHeaderStatus("connecting");

    // First probe right away so a VPN-blocked player is told what is wrong
    // instead of staring at a dead "Connecting..." label.
    setTimeout(function () {
      probeServer().then(function (ok) {
        if (!ok) updateHealthUI();
      });
    }, 2500);

    attachFirebase().then(function (fb) {
      socketWatch(fb);
      bindPresence(fb);
      startAuthKeeper(fb);
      startWatchdog();
      updateHealthUI();
      emit("ready", { version: VERSION });
    }).catch(function () {
      // attachFirebase already scheduled a retry; the boot guard keeps the UI sane.
      state.installed = false;
      setTimeout(function () { state.installed = true; install(); }, 15000);
    });

    return GameWiseNet;
  }

  var GameWiseNet = {
    version: VERSION,
    install: install,
    withTimeout: withTimeout,
    retry: retry,
    isRetryableError: isRetryableError,
    forceReconnect: forceReconnect,
    probeServer: probeServer,
    touchPresence: touchPresence,
    hardRecover: hardRecover,
    getState: function () {
      return {
        version: VERSION,
        connected: state.connected,
        online: state.online,
        serverReachable: state.serverReachable,
        signedIn: Boolean(state.authUid),
        reconnectAttempt: state.reconnectAttempt,
        presenceDeviceId: state.presenceDeviceId,
        presenceLastTs: state.presenceLastTs,
        presenceWrites: state.presenceWrites,
        bootErrors: state.bootErrors
      };
    }
  };

  global.GameWiseNet = GameWiseNet;

  if (!global.__GW_RESILIENCE_MANUAL__) {
    if (typeof document !== "undefined" && document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { install(); }, { once: true });
    } else {
      install();
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
