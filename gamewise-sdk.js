/**
 * GameWise Official Universal SDK v2.1 + Master AI Orchestrator
 * Manages smooth one-by-one turn pacing, intelligent AI persona selection, and cross-origin iframe sync
 * Repo: https://anmolmandal294-eng.github.io/Gamewise-/gamewise-sdk.js
 */
(function (global) {
  "use strict";

  var moveListeners = [];
  var scoreListeners = [];
  var initListeners = [];
  var turnListeners = [];
  var roomContext = {
    role: "p1",
    playerName: "Player",
    opponentName: "Opponent",
    roomId: "",
    isBotMatch: false,
    activeTurn: "player",
    turnStepDelayMs: 1250,
    aiPersona: {
      id: "aarav_ai",
      name: "Aarav_AI",
      style: "tactical",
      thinkingMs: 1250
    },
    language: "en",
    _aiRegistry: null,
    sdkVersion: "2.1.0"
  };

  function postToHost(payload) {
    try {
      if (global.parent && global.parent !== global) {
        global.parent.postMessage(payload, "*");
      }
    } catch (e) {}
  }

  var GameWiseSDK = {
    version: "2.1.0",
    isIntegrated: true,

    init: function (cb) {
      if (typeof cb === "function") {
        initListeners.push(cb);
        try { cb(Object.assign({}, roomContext)); } catch (e) {}
      }
      postToHost({ gwType: "GW_SDK_READY", version: "2.1.0", ts: Date.now() });
      return Object.assign({}, roomContext);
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
      var cleanTurn = String(who || "player").toLowerCase();
      roomContext.activeTurn = cleanTurn;
      postToHost({ gwType: "GW_TURN_CHANGE", turn: cleanTurn, ts: Date.now() });
      turnListeners.forEach(function (fn) {
        try { fn(cleanTurn, Object.assign({}, roomContext)); } catch (e) {}
      });
    },

    onTurn: function (cb) {
      if (typeof cb === "function") {
        turnListeners.push(cb);
        try { cb(roomContext.activeTurn, Object.assign({}, roomContext)); } catch (e) {}
      }
    },

    requestAIMove: function (boardState) {
      postToHost({ gwType: "GW_REQUEST_AI_MOVE", state: boardState || null, ts: Date.now() });
    },

    setScore: function (score) {
      var val = Number(score) || 0;
      postToHost({ gwType: "GW_SCORE", score: val, ts: Date.now() });
    },

    sendMove: function (data) {
      postToHost({ gwType: "GW_MOVE", payload: data, ts: Date.now() });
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
      postToHost({ gwType: "GW_SDK_READY", version: "2.1.0", ts: Date.now() });
    } else if (d.gwType === "GW_SDK_CONTEXT" && d.context) {
      Object.assign(roomContext, d.context);
      initListeners.forEach(function (fn) {
        try { fn(Object.assign({}, roomContext)); } catch (e) {}
      });
    } else if (d.gwType === "GW_TURN_CHANGE" && d.turn) {
      roomContext.activeTurn = String(d.turn);
      turnListeners.forEach(function (fn) {
        try { fn(roomContext.activeTurn, Object.assign({}, roomContext)); } catch (e) {}
      });
    } else if (d.gwType === "GW_REMOTE_MOVE") {
      moveListeners.forEach(function (fn) {
        try { fn(d.payload); } catch (e) {}
      });
    } else if (d.gwType === "GW_REMOTE_SCORE") {
      scoreListeners.forEach(function (fn) {
        try { fn(Number(d.score) || 0); } catch (e) {}
      });
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      postToHost({ gwType: "GW_SDK_READY", version: "2.1.0", ts: Date.now() });
    });
  } else {
    postToHost({ gwType: "GW_SDK_READY", version: "2.1.0", ts: Date.now() });
  }
})(window);
