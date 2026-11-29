/**
 * GameWise Official Universal SDK v2.8 + Master AI Orchestrator & Live Turn Sync
 * Manages smooth one-by-one turn pacing, automatic DOM turn detection (Green/Red Turn Pill),
 * hidden entity registry (GW-REAL-* vs GW-BOT-*), and cross-origin iframe sync.
 * Repo: https://anmolmandal294-eng.github.io/Gamewise-/gamewise-sdk.js
 */
(function (global) {
  "use strict";

  var moveListeners = [];
  var scoreListeners = [];
  var initListeners = [];
  var turnListeners = [];
  var lastReportedTurn = "";
  var roomContext = {
    role: "p1",
    playerName: "Player",
    opponentName: "Opponent",
    roomId: "",
    isBotMatch: false,
    gameCategory: "",
    isTurnBasedGame: false,
    activeTurn: "player",
    turnStepDelayMs: 1150,
    aiPersona: {
      id: "aarav_ai",
      name: "Aarav_AI",
      style: "tactical",
      thinkingMs: 1150
    },
    language: "en",
    _aiRegistry: null,
    sdkVersion: "2.8.0"
  };

  function postToHost(payload) {
    try {
      if (global.parent && global.parent !== global) {
        global.parent.postMessage(payload, "*");
      }
    } catch (e) {}
  }

  function escapeRe(s) {
    var re = new RegExp("[.*+?^$" + "{}" + "()|[\\]\\\\]", "g");
    return String(s || "").replace(re, "\\$&");
  }

  function isOpponentAI() {
    if (roomContext._aiRegistry && String(roomContext._aiRegistry.opponentHiddenId || "").indexOf("GW-BOT-") === 0) {
      return true;
    }
    return Boolean(roomContext.isBotMatch);
  }

  function classifyTurnText(txt) {
    if (!txt) return null;
    var clean = String(txt).replace(/\s+/g, " ").trim();
    if (!clean) return null;
    if (/\b(game\s*over|you\s*won|you\s*lost|match\s*draw|it'?s\s*a\s*draw|winner\s*:|victory!?)\b/i.test(clean)) return "ended";
    var oppRole = isOpponentAI() ? "ai" : "opponent";
    var oppName = String(roomContext.opponentName || "").trim();
    if (oppName && oppName.length >= 2) {
      var oppTurnRe = new RegExp(escapeRe(oppName) + "(?:'s)?\\s*(turn|thinking|playing|move)", "i");
      if (oppTurnRe.test(clean)) return oppRole;
    }
    if (/\b(opponent|opp|gamewise\s*ai|ai|bot|cpu|computer|player\s*2|p2|rival)(?:'s)?\s*(turn|move|playing|thinking)\b/i.test(clean)) {
      return oppRole;
    }
    if (/\bturn\s*[:\-]\s*(opponent|opp|ai|bot|cpu|computer|player\s*2|p2)\b/i.test(clean)) {
      return oppRole;
    }
    if (/\b(waiting\s+for\s+(opponent|ai|bot|player\s*2)|(ai|bot|opponent)\s+is\s+(thinking|playing))\b/i.test(clean)) {
      return oppRole;
    }
    var myName = String(roomContext.playerName || "").trim();
    if (myName && myName.length >= 2) {
      var myTurnRe = new RegExp(escapeRe(myName) + "(?:'s)?\\s*(turn|move|playing)", "i");
      if (myTurnRe.test(clean)) return "player";
    }
    if (/\b(your|my|you|player\s*1|p1|human)(?:'s)?\s*(turn|move)\b/i.test(clean)) return "player";
    if (/\bturn\s*[:\-]\s*(you|your|player\s*1|p1)\b/i.test(clean)) return "player";
    return null;
  }

  function detectDomTurnOwner() {
    try {
      var candidates = document.querySelectorAll("[id*='turn' i], [class*='turn' i], [id*='status' i], [class*='status' i], [id*='banner' i], [class*='badge' i], [id*='msg' i], [class*='msg' i], h1, h2, h3, h4, p, span");
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        if (!el) continue;
        var st = global.getComputedStyle ? global.getComputedStyle(el) : null;
        if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) continue;
        var t = (el.innerText || el.textContent || "").trim();
        if (!t || t.length > 75) continue;
        var res = classifyTurnText(t);
        if (res) return res;
      }
      var bodyTxt = (document.body && document.body.innerText) || "";
      var bodyRes = classifyTurnText(bodyTxt);
      if (bodyRes) return bodyRes;
    } catch (e) {}
    return null;
  }

  function isBoardOrPuzzleCategory() {
    if (roomContext.isTurnBasedGame === true) return true;
    var cat = String(roomContext.gameCategory || "").trim().toLowerCase();
    return cat.indexOf("board") !== -1 || cat.indexOf("puzzle") !== -1;
  }

  function syncDomTurnToHost() {
    if (!isBoardOrPuzzleCategory() || !roomContext.isBotMatch) return;
    var detected = detectDomTurnOwner();
    if (detected && detected !== lastReportedTurn) {
      lastReportedTurn = detected;
      roomContext.activeTurn = detected;
      var activeEntId = null;
      if (roomContext._aiRegistry) {
        activeEntId = (detected === "player") ? roomContext._aiRegistry.selfHiddenId : roomContext._aiRegistry.opponentHiddenId;
      }
      postToHost({
        gwType: "GW_TURN_CHANGE",
        turn: detected,
        activeEntityId: activeEntId,
        ts: Date.now()
      });
      turnListeners.forEach(function (fn) {
        try { fn(detected, GameWiseSDK.getContext()); } catch (e) {}
      });
    }
  }

  var GameWiseSDK = {
    version: "2.8.0",
    isIntegrated: true,

    init: function (cb) {
      if (typeof cb === "function") {
        initListeners.push(cb);
        try { cb(GameWiseSDK.getContext()); } catch (e) {}
      }
      postToHost({ gwType: "GW_SDK_READY", version: "2.8.0", ts: Date.now() });
      return GameWiseSDK.getContext();
    },

    getContext: function () {
      var safeCopy = Object.assign({}, roomContext);
      delete safeCopy._aiRegistry;
      return safeCopy;
    },

    _getManagerEntityRegistry: function () {
      return roomContext._aiRegistry ? JSON.parse(JSON.stringify(roomContext._aiRegistry)) : null;
    },

    setTurn: function (who) {
      if (!isBoardOrPuzzleCategory()) return;
      var cleanTurn = String(who || "player").toLowerCase();
      lastReportedTurn = cleanTurn;
      roomContext.activeTurn = cleanTurn;
      var activeEntId = null;
      if (roomContext._aiRegistry) {
        activeEntId = (cleanTurn === "player") ? roomContext._aiRegistry.selfHiddenId : roomContext._aiRegistry.opponentHiddenId;
      }
      postToHost({ gwType: "GW_TURN_CHANGE", turn: cleanTurn, activeEntityId: activeEntId, ts: Date.now() });
      turnListeners.forEach(function (fn) {
        try { fn(cleanTurn, GameWiseSDK.getContext()); } catch (e) {}
      });
    },

    onTurn: function (cb) {
      if (typeof cb === "function") {
        turnListeners.push(cb);
        try { cb(roomContext.activeTurn, GameWiseSDK.getContext()); } catch (e) {}
      }
    },

    requestAIMove: function (boardState) {
      postToHost({ gwType: "GW_REQUEST_AI_MOVE", state: boardState || null, ts: Date.now() });
    },

    setScore: function (score) {
      var val = Number(score) || 0;
      var now = Date.now();
      if (this._lastScoreSent === val && now - (this._lastScoreAt || 0) < 250) return;
      this._lastScoreSent = val;
      this._lastScoreAt = now;
      postToHost({ gwType: "GW_SCORE", score: val, ts: now });
    },

    sendMove: function (data) {
      postToHost({ gwType: "GW_MOVE", payload: data, ts: Date.now() });
      if (!roomContext.isBotMatch && roomContext.activeTurn === "player") {
        var slots = Array.isArray(roomContext.turnOrder) && roomContext.turnOrder.length ? roomContext.turnOrder : ["p1", "p2"];
        var curIdx = Math.max(0, slots.indexOf(roomContext.role || "p1"));
        var nextSlot = slots[(curIdx + 1) % slots.length];
        roomContext.currentTurnSlot = nextSlot;
        roomContext.activeTurn = (nextSlot === roomContext.role) ? "player" : "opponent";
        lastReportedTurn = roomContext.activeTurn;
        postToHost({ gwType: "GW_TURN_CHANGE", turn: roomContext.activeTurn, nextSlot: nextSlot, ts: Date.now() });
      }
    },

    onMove: function (cb) {
      if (typeof cb === "function") moveListeners.push(cb);
    },

    onOpponentScore: function (cb) {
      if (typeof cb === "function") scoreListeners.push(cb);
    },

    reportWin: function () {
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "win", ts: Date.now() });
    },

    reportLose: function () {
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "lose", ts: Date.now() });
    },

    reportDraw: function () {
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "draw", ts: Date.now() });
    },

    matchOver: function (outcome) {
      var clean = String(outcome || "win").toLowerCase();
      if (clean !== "win" && clean !== "lose" && clean !== "draw") clean = "win";
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: clean, ts: Date.now() });
    }
  };

  global.GameWiseSDK = GameWiseSDK;
  if (!global.GameWiseSync) {
    global.GameWiseSync = GameWiseSDK;
  }

  global.addEventListener("message", function (ev) {
    var d = ev && ev.data;
    if (!d || !d.gwType) return;

    if (d.gwType === "GW_SDK_PING") {
      postToHost({ gwType: "GW_SDK_READY", version: "2.8.0", ts: Date.now() });
    } else if (d.gwType === "GW_SDK_CONTEXT" && d.context) {
      Object.assign(roomContext, d.context);
      initListeners.forEach(function (fn) {
        try { fn(GameWiseSDK.getContext()); } catch (e) {}
      });
      setTimeout(syncDomTurnToHost, 120);
    } else if (d.gwType === "GW_TURN_CHANGE" && d.turn) {
      var nextTurnVal = String(d.turn).toLowerCase();
      roomContext.activeTurn = nextTurnVal;
      lastReportedTurn = nextTurnVal;
      turnListeners.forEach(function (fn) {
        try { fn(roomContext.activeTurn, GameWiseSDK.getContext()); } catch (e) {}
      });
    } else if (d.gwType === "GW_REMOTE_MOVE") {
      moveListeners.forEach(function (fn) {
        try { fn(d.payload); } catch (e) {}
      });
      setTimeout(syncDomTurnToHost, 150);
    } else if (d.gwType === "GW_REMOTE_SCORE") {
      scoreListeners.forEach(function (fn) {
        try { fn(Number(d.score) || 0); } catch (e) {}
      });
    }
  });

  function startSdkTurnWatchers() {
    postToHost({ gwType: "GW_SDK_READY", version: "2.8.0", ts: Date.now() });
    syncDomTurnToHost();
    if (document.body && typeof MutationObserver !== "undefined") {
      var debounce = null;
      try {
        var obs = new MutationObserver(function () {
          if (debounce) return;
          debounce = setTimeout(function () {
            debounce = null;
            syncDomTurnToHost();
          }, 70);
        });
        obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "data-turn"] });
      } catch (e) {}
    }
    setInterval(syncDomTurnToHost, 350);
  }

  var sdkActionTimer = null;
  document.addEventListener("pointerup", function () {
    if (!isBoardOrPuzzleCategory() || roomContext.isBotMatch) return;
    if (roomContext.activeTurn !== "player") return;
    if (sdkActionTimer) clearTimeout(sdkActionTimer);
    sdkActionTimer = setTimeout(function () {
      sdkActionTimer = null;
      if (isBoardOrPuzzleCategory() && !roomContext.isBotMatch && roomContext.activeTurn === "player") {
        postToHost({ gwType: "GW_PLAYER_TURN_COMPLETED", role: roomContext.role, ts: Date.now() });
      }
    }, 250);
  }, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startSdkTurnWatchers);
  } else {
    startSdkTurnWatchers();
  }
})(window);
