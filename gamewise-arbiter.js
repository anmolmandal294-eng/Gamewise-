/* ============================================================================
 * GameWise Arbiter v63 — per-match turn referee ("monitoring AI")
 * ----------------------------------------------------------------------------
 * Ye layer har match ko category-wise classify karti hai aur turn order par
 * nazar rakhti hai:
 *
 *   TURN        socket/board games jahan ek waqt par ek hi seat chalega
 *               (tennis, carrom, chess, ludo, money/monopoly, cards, quiz...)
 *   PARALLEL    dono/sab ek saath khelte hain (reflex, race, shooter, target...)
 *   SOLO        single player (1 seat)
 *
 * Kyun chahiye tha:
 *   1. Turn advance sirf us player ke client par depend karta tha jisne move
 *      kiya. Tab background ho gaya / message chhoot gaya / write fail hui to
 *      turn hamesha ke liye wahi atak jata tha.
 *   2. Do clients ek hi seat claim kar lete the (koi atomic seat claim nahi tha),
 *      is liye dono ko "mera turn" lagta tha.
 *   3. Do jagah se advance hota tha (GW_MOVE + GW_PLAYER_TURN_COMPLETED), jisse
 *      turn skip ho jata tha.
 *
 * Ab: chahe kisi bhi client ki write fail ho, koi bhi zinda client referee ki
 * tarah turn ko aage badha sakta hai — but sirf tab jab:
 *   - move DB me commit ho chuka hai par turn advance nahi hua (lost advance), ya
 *   - turn holder ka presence 75s+ se gaya hua hai (dead holder), ya
 *   - state me valid turn holder hi nahi hai (corrupt state).
 * Soch rahe player ka turn kabhi chheena nahi jata.
 *
 * App.js ise host callbacks deta hai (getState / getLastMove / repairTurn /
 * isPlayerAlive / showToast) kyunki Firebase + iframe wahan hai. Ye file sirf
 * faisla karti hai — is liye Node me test bhi ho sakti hai.
 * ========================================================================== */
(function () {
  "use strict";

  var VERSION = "64.0.0";
  var TICK_MS = 2000;             // referee dekhta hai har 2s
  var MOVE_GRACE_MS = 2600;       // move ke baad normal advance ko itna waqt
  var DEAD_GRACE_MS = 12000;      // holder offline mila to itne baad turn pass
  var REPAIR_COOLDOWN_MS = 2600;  // ek repair ke baad itna gap
  var MAX_CAS_FAILS = 3;          // itni CAS fails ke baad force repair
  var NOTIFY_GAP_MS = 20000;      // user ko sabse zyada itna hi toast
  var EVENT_KEEP = 12;

  /* ---------------- category-wise mode registry ---------------- */
  var ID_MODES = {
    // turn based (ek waqt par ek seat)
    tictactoe: "turn", chess: "turn", checkers: "turn", ludo: "turn", carrom: "turn",
    pong: "parallel", pingpong: "parallel", "fruit-slice": "parallel", fruitslice: "parallel",
    tennis: "turn", tabletennis: "turn", pingpong: "turn", badminton: "turn",
    monopoly: "turn", money: "turn", business: "turn", snakes: "turn",
    snakesandladders: "turn", snakeandladder: "turn", cards: "turn", uno: "turn",
    rummy: "turn", cricket: "turn", connect4: "turn", quiz: "turn", trivia: "turn",
    word: "turn", scrabble: "turn", brick: "turn", pool: "turn", golf: "turn",
    // simultaneous
    target: "parallel", reaction: "parallel", reflex: "parallel", racing: "parallel",
    race: "parallel", runner: "parallel", shooter: "parallel", flappy: "parallel",
    bubble: "parallel", tap: "parallel", stack: "parallel", jump: "parallel",
    dance: "parallel", draw: "parallel",
    // single player
    "2048": "solo", solo: "solo", practice: "solo", endless: "solo"
  };

  // v64: game id Firebase push-key hota hai (e.g. -P7abc...), is liye sirf ID se
  // classification kaam nahi karta. Title-based overrides zaroori hain — Neon Pong duel
  // aur Neon Fruit slice reflex games hain, unhe turn-by-turn maana ja raha tha.
  var TITLE_MODES = [
    { re: /\bpong\b/i, mode: "parallel" },
    { re: /fruit\s*slice/i, mode: "parallel" },
    { re: /bubble\s*pop/i, mode: "parallel" },
    { re: /whack[\s-]*a[\s-]*mole/i, mode: "parallel" },
    { re: /pen\s*fight/i, mode: "parallel" },
    { re: /brick\s*breaker/i, mode: "parallel" },
    { re: /chidiya\s*udd/i, mode: "parallel" }
  ];

  var CATEGORY_TURN = /turn|board|card|strategy|chess|puzzle|word|quiz|trivia|brain|dice|ludo|carrom|tennis|monopoly|money|snake|billiard|pool|golf/i;
  var CATEGORY_PARALLEL = /action|reflex|race|racing|shooter|endless|runner|reaction|tap|speed|dodge|jump/i;
  var CATEGORY_SOLO = /solo|single|practice/i;

  function normId(game) {
    if (!game || typeof game !== "object") return "";
    return String(game.id || game.gameId || game.slug || "").trim().toLowerCase();
  }

  function capacityOf(game) {
    if (!game || typeof game !== "object") return 2;
    var n = Number(game.maxPlayers || game.capacity || game.players);
    if (!n && typeof window !== "undefined" && window.GameWiseMasterAI && typeof window.GameWiseMasterAI.classifyPlayerCapacity === "function") {
      try { n = Number(window.GameWiseMasterAI.classifyPlayerCapacity(game)); } catch (e) { n = 0; }
    }
    n = Math.round(n || 2);
    return Math.max(1, Math.min(4, n));
  }

  /**
   * classify(game) -> { mode, capacity, source, label }
   * source batata hai faisla kahan se aaya (id / category / capacity / default).
   */
  function classify(game) {
    var id = normId(game);
    var capacity = capacityOf(game);
    var cat = String((game && (game.category || game.genre)) || "").trim();

    if (capacity <= 1) {
      return { mode: "solo", capacity: 1, source: "capacity", label: "Solo" };
    }
    if (id && Object.prototype.hasOwnProperty.call(ID_MODES, id)) {
      return { mode: ID_MODES[id], capacity: capacity, source: "id", label: labelFor(ID_MODES[id], capacity) };
    }
    var title = String((game && (game.title || game.name || game.slug)) || "").trim();
    if (title) {
      for (var ti = 0; ti < TITLE_MODES.length; ti++) {
        if (TITLE_MODES[ti].re.test(title)) {
          var titleMode = TITLE_MODES[ti].mode;
          return { mode: titleMode, capacity: capacity, source: "title", label: labelFor(titleMode, capacity) };
        }
      }
    }
    if (CATEGORY_SOLO.test(cat) && capacity <= 1) {
      return { mode: "solo", capacity: capacity, source: "category", label: "Solo" };
    }
    if (CATEGORY_PARALLEL.test(cat)) {
      return { mode: "parallel", capacity: capacity, source: "category", label: labelFor("parallel", capacity) };
    }
    if (CATEGORY_TURN.test(cat)) {
      return { mode: "turn", capacity: capacity, source: "category", label: labelFor("turn", capacity) };
    }
    // Default: alternate turns — ye kabhi galat nahi hota, sirf extra safe hai.
    return { mode: "turn", capacity: capacity, source: "default", label: labelFor("turn", capacity) };
  }

  function labelFor(mode, capacity) {
    if (mode === "solo") return "Solo";
    if (mode === "parallel") return capacity > 2 ? (capacity + "P Together") : "1v1 Together";
    return capacity > 2 ? (capacity + "P Turn-by-Turn") : "1v1 Turn-by-Turn";
  }

  /* ---------------- helpers ---------------- */
  function slotOf(state) {
    if (!state || typeof state !== "object") return "";
    var a = String(state.turnRole || "");
    if (/^p[1-4]$/.test(a)) return a;
    var b = String(state.turn || "");
    if (/^p[1-4]$/.test(b)) return b;
    return "";
  }

  function seatOrder(session) {
    var order = [];
    try {
      if (session && session.host && typeof session.host.getSeatOrder === "function") {
        order = (session.host.getSeatOrder() || []).filter(function (x) { return /^p[1-4]$/.test(String(x)); });
      }
    } catch (e) { order = []; }
    if (!order.length) {
      var cap = Math.max(1, Math.min(4, session && session.capacity || 2));
      for (var i = 1; i <= cap; i++) order.push("p" + i);
    }
    return order;
  }

  function nextSlot(order, from) {
    if (!order.length) return "p2";
    var idx = order.indexOf(from);
    if (idx === -1) idx = 0;
    return order[(idx + 1) % order.length];
  }

  /* ---------------- session state ---------------- */
  var session = null;
  var stats = { version: VERSION, matches: 0, ticks: 0, repairs: 0, repaired: 0, failed: 0, lastMode: "", lastResult: null };

  function resetCounters(s) {
    s.repairAttempts = 0;
    s.lastRepairAt = 0;
    s.deadSince = 0;
    s.warnedStuck = false;
  }

  function logEvent(s, ev) {
    s.events.push(ev);
    if (s.events.length > EVENT_KEEP) s.events.shift();
    stats.lastResult = ev;
  }

  function notify(s, msg) {
    if (!s || !s.host || typeof s.host.showToast !== "function") return;
    var now = Date.now();
    if (s.lastNotifyAt && now - s.lastNotifyAt < NOTIFY_GAP_MS) return;
    s.lastNotifyAt = now;
    try { s.host.showToast(msg); } catch (e) {}
  }

  /**
   * attach(opts) — ek active match par referee lagana.
   * opts = {
   *   roomId, gameId, game, capacity, mode, myRole, myUid, myDeviceId,
   *   getState(), getLastMove(), getSeatOrder(), isPlayerAlive(slot),
   *   repairTurn({expectedSeq, from, next, reason, force}) -> Promise<bool>,
   *   showToast(msg)
   * }
   */
  function attach(opts) {
    if (!opts || !opts.roomId) return null;
    var info = classify(opts.game || { id: opts.gameId, maxPlayers: opts.capacity });
    var mode = opts.mode || info.mode;

    if (session && session.roomId === opts.roomId && session.mode === mode && session.host && opts.getState === session.host.getState) {
      return report(); // already watching this very match
    }
    detach();

    session = {
      roomId: String(opts.roomId),
      gameId: String(opts.gameId || info.mode || ""),
      mode: mode,
      capacity: Math.max(1, Math.min(4, Number(opts.capacity || info.capacity) || 2)),
      myRole: String(opts.myRole || "p1"),
      myUid: String(opts.myUid || ""),
      myDeviceId: String(opts.myDeviceId || ""),
      host: opts,
      lastSeq: -1,
      seqSeenAt: 0,
      repairAttempts: 0,
      lastRepairAt: 0,
      lastNotifyAt: 0,
      deadSince: 0,
      warnedStuck: false,
      busy: false,
      events: [],
      startedAt: Date.now(),
      timer: null
    };
    stats.matches++;
    stats.lastMode = mode;
    logEvent(session, { at: Date.now(), type: "attach", mode: mode, room: session.roomId });
    session.timer = setInterval(tick, TICK_MS);
    tick();
    return report();
  }

  function detach() {
    if (session && session.timer) clearInterval(session.timer);
    if (session) logEvent(session, { at: Date.now(), type: "detach" });
    session = null;
    return true;
  }

  function repair(s, ctx) {
    var now = Date.now();
    if (s.busy) return false;
    if (s.lastRepairAt && now - s.lastRepairAt < REPAIR_COOLDOWN_MS) return false;

    var order = seatOrder(s);
    var from = ctx.from || slotOf(s.state) || order[0] || "p1";
    var to = nextSlot(order, from);
    s.repairAttempts = (s.repairAttempts || 0) + 1;
    var force = Boolean(ctx.force) || s.repairAttempts > MAX_CAS_FAILS;

    if (s.repairAttempts > MAX_CAS_FAILS + 4) {
      if (!s.warnedStuck) {
        s.warnedStuck = true;
        notify(s, "Match sync stalled. Reopen the game once.");
        logEvent(s, { at: now, type: "stuck", reason: ctx.reason, attempts: s.repairAttempts });
      }
      return false;
    }

    s.lastRepairAt = now;
    s.busy = true;
    stats.repairs++;
    logEvent(s, { at: now, type: "repair", reason: ctx.reason, from: from, next: to, seq: ctx.expectedSeq, force: force, attempt: s.repairAttempts });

    Promise.resolve()
      .then(function () {
        if (!s.host || typeof s.host.repairTurn !== "function") return false;
        return s.host.repairTurn({ expectedSeq: ctx.expectedSeq, from: from, next: to, reason: ctx.reason, force: force });
      })
      .then(function (ok) {
        s.busy = false;
        if (ok) {
          stats.repaired++;
          s.repairAttempts = 0;
          s.warnedStuck = false;
          logEvent(s, { at: Date.now(), type: "repaired", from: from, next: to, reason: ctx.reason });
          notify(s, "🛡️ Referee: turn sync theek kar diya");
        } else {
          stats.failed++;
          logEvent(s, { at: Date.now(), type: "repair-skipped", reason: ctx.reason });
        }
      })
      .catch(function () {
        s.busy = false;
        stats.failed++;
      });
    return true;
  }

  function tick() {
    var s = session;
    if (!s) return false;
    stats.ticks++;
    var now = Date.now();
    var st = null;
    try { st = s.host && typeof s.host.getState === "function" ? s.host.getState() : null; } catch (e) { st = null; }

    if (!st || typeof st !== "object") return false;
    s.state = st;

    var seq = Number(st.turnSeq) || 0;
    if (seq !== s.lastSeq) {
      s.lastSeq = seq;
      s.seqSeenAt = now;
      resetCounters(s);
    }

    if (s.mode !== "turn") return false;                       // parallel / solo: koi turn enforce nahi
    if (st.finished === true || st.winner || String(st.status || "") === "finished") {
      resetCounters(s);
      return false;
    }

    var order = seatOrder(s);
    var holder = slotOf(st);

    // (1) state me valid holder hi nahi — turant theek karo
    if (!holder || order.indexOf(holder) === -1) {
      return repair(s, { expectedSeq: seq, from: holder || order[0], reason: "invalid-holder", force: true });
    }

    var updatedAt = Number(st.turnUpdatedAt) || Number(st.turnStartedAt) || s.seqSeenAt || now;

    // (2) move commit ho gaya par turn advance nahi hua (lost advance)
    var mv = null;
    try { mv = s.host && typeof s.host.getLastMove === "function" ? s.host.getLastMove() : null; } catch (e) { mv = null; }
    if (mv && Number(mv.ts) > 0) {
      var mvRole = String(mv.role || mv.senderRole || "");
      var committedAfterTurn = (Number(mv.ts) > updatedAt + 200) && (!mvRole || mvRole === holder);
      if (committedAfterTurn && now - Number(mv.ts) > MOVE_GRACE_MS) {
        return repair(s, { expectedSeq: seq, from: holder, reason: "lost-advance" });
      }
    }

    // (3) holder ka presence gaya hua hai (tab band / disconnect) — thoda intezaar
    var alive = true;
    try {
      if (s.host && typeof s.host.isPlayerAlive === "function") alive = s.host.isPlayerAlive(holder) !== false;
    } catch (e) { alive = true; }
    if (alive === false) {
      if (!s.deadSince) s.deadSince = now;
      if (now - s.deadSince > DEAD_GRACE_MS) {
        return repair(s, { expectedSeq: seq, from: holder, reason: "holder-offline" });
      }
    } else {
      s.deadSince = 0;
    }
    return false;
  }

  function report() {
    var s = session;
    return {
      version: VERSION,
      mode: s ? s.mode : "",
      roomId: s ? s.roomId : "",
      gameId: s ? s.gameId : "",
      capacity: s ? s.capacity : 0,
      myRole: s ? s.myRole : "",
      seq: s && s.state ? (Number(s.state.turnSeq) || 0) : 0,
      holder: s && s.state ? slotOf(s.state) : "",
      repairAttempts: s ? s.repairAttempts : 0,
      stuck: Boolean(s && s.warnedStuck),
      stats: { matches: stats.matches, repairs: stats.repairs, repaired: stats.repaired, failed: stats.failed, ticks: stats.ticks },
      lastResult: stats.lastResult,
      events: s ? s.events.slice(-EVENT_KEEP) : []
    };
  }

  function registerGameMode(gameId, mode) {
    var id = String(gameId || "").trim().toLowerCase();
    if (!id) return false;
    if (mode !== "turn" && mode !== "parallel" && mode !== "solo") return false;
    ID_MODES[id] = mode;
    return true;
  }

  function isTurnBased(game) {
    return classify(game).mode === "turn";
  }

  var api = {
    VERSION: VERSION,
    MODES: { TURN: "turn", PARALLEL: "parallel", SOLO: "solo" },
    classify: classify,
    isTurnBased: isTurnBased,
    registerGameMode: registerGameMode,
    attach: attach,
    detach: detach,
    report: report,
    _tick: tick,
    _slotOf: slotOf,
    _nextSlot: nextSlot
  };

  if (typeof window !== "undefined") window.GameWiseArbiter = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
