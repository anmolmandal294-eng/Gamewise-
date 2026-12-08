/* Copyright (c) 2026 Arvind Kumar — GameWise Official Universal SDK. All Rights Reserved. */
/**
 * GameWise Official Universal SDK v3.0.0 + Master Auto-AI Orchestrator & Live Turn Sync
 *
 * Features:
 * - Zero-config automatic AI takeover for ANY uploaded HTML5 game (Board, Card, Puzzle,
 *   Dice, Strategy, Arcade, Action, Canvas, DOM, Single-File or Hosted URL).
 * - Smooth one-by-one turn pacing: Real Player turn -> calm thinking delay -> AI Player turn.
 * - Automatic human-vs-human multiplayer turn sync when matched with real players.
 * - Auto-detects custom developer bridges (GameWiseBridge / *Bridge), DOM controls, and Canvas.
 * - Anti-stuck watchdog & input guard so gameplay never freezes or double-moves.
 *
 * Official CDN: https://anmolmandal294-eng.github.io/Gamewise-/gamewise-sdk.js
 */
(function (global) {
  "use strict";

  var SDK_VERSION = "3.6.0";

  // Prevent double initialization if host already injected bootstrap or script included twice
  if (global.GameWiseSDK && global.GameWiseSDK.version === SDK_VERSION && global.GameWiseSDK._initialized) {
    return;
  }

  var moveListeners = [];
  var scoreListeners = [];
  var initListeners = [];
  var turnListeners = [];
  var customBridge = null;

  var lastReportedTurn = "";
  var lastReportedResult = "";
  var lastScoreSent = null;
  var lastScoreAt = 0;
  var lastExplicitSdkActionAt = 0;
  var contextReceived = false;

  // Universal Auto-AI internal state
  var aiMemoryByIndex = {};
  var lastPickedIndex = -1;
  var aiStepBusy = false;
  var aiBusySince = 0;
  var lastAiMoveAt = 0;
  var gameBootTime = Date.now();
  var aiInputShieldEl = null;
  var aiShieldSafetyTimer = null;
  var realTimeAiScore = 0;
  var realTimeAiTicker = null;

  var roomContext = {
    role: "p1",
    maxPlayers: 2,
    turnOrder: ["p1", "p2"],
    currentTurnSlot: "p1",
    playerName: "Player",
    opponentName: "Opponent",
    roomId: "",
    isSoloGame: false,
    isBotMatch: false,
    isHybridMatch: false,
    isHost: true,
    humanCount: 1,
    aiCount: 0,
    roster: [],
    gameCategory: "",
    isTurnBasedGame: true,
    activeTurn: "player",
    turnStepDelayMs: 1550,
    aiThinkMs: 750,
    aiSettleMs: 480,
    aiPersona: {
      id: "aarav_ai",
      name: "Aarav_AI",
      style: "tactical",
      thinkingMs: 1050
    },
    language: "en",
    _aiRegistry: null,
    sdkVersion: SDK_VERSION
  };


  var gwResultTextRe = /\b(you\s*won|you\s*win|you\s*lost|you\s*lose|match\s*draw|draw\s*match|it'?s\s*a\s*draw|tie\s*game|game\s*over|victory!?|defeat!?|winner\s*[:!]|wins!|won\s+the\s+(game|match|round)|match\s*ended|round\s*over|tap\s+new\s+round)\b/i;
  var gwResultAttrRe = /(result|gameover|game-over|win|lose|draw|victory|defeat|end-screen|endscreen|finish|modal|popup|overlay|banner|toast|dialog)/i;
  var gwMatchEndedFlag = false;

  function suppressInternalResultPopups(forceMode) {
    try {
      if (roomContext.blockInternalResultPopups === false) return;
      if (!document || !document.body) return;
      var nodes = document.querySelectorAll(
        "[role='dialog'], [id*='result' i], [class*='result' i], [id*='over' i], [class*='over' i], " +
        "[id*='win' i], [class*='win' i], [id*='lose' i], [class*='lose' i], [id*='draw' i], [class*='draw' i], " +
        "[id*='modal' i], [class*='modal' i], [id*='popup' i], [class*='popup' i], [id*='overlay' i], [class*='overlay' i], " +
        "[id*='banner' i], [class*='banner' i], [id*='toast' i], [class*='toast' i], [id*='status' i], [class*='status' i]"
      );
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || el === document.body || el === document.documentElement) continue;
        if (el.id === "__gw_err_box" || el.id === "__gw_ai_shield") continue;
        if (el.querySelector && el.querySelector("canvas, table")) continue;
        var txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (!txt || txt.length > 260) continue;
        if (!gwResultTextRe.test(txt)) continue;
        var st = global.getComputedStyle ? global.getComputedStyle(el) : null;
        var isFloating = st && (st.position === "fixed" || st.position === "absolute");
        var meta = String(el.id || "") + " " + String(el.className || "");
        var looksLikeResultBox = isFloating || gwResultAttrRe.test(meta) || el.getAttribute("role") === "dialog";
        if (looksLikeResultBox || forceMode || gwMatchEndedFlag) {
          if (!isFloating && /status|msg|info|footer/i.test(meta) && !/modal|popup|overlay|dialog|result/i.test(meta)) {
            el.style.setProperty("opacity", "0", "important");
            el.style.setProperty("visibility", "hidden", "important");
          } else {
            el.style.setProperty("display", "none", "important");
            el.style.setProperty("opacity", "0", "important");
            el.style.setProperty("visibility", "hidden", "important");
            el.style.setProperty("pointer-events", "none", "important");
          }
        }
      }
    } catch (e) {}
  }

  function markMatchEndedAndSuppressPopups() {
    gwMatchEndedFlag = true;
    try {
      if (document && document.body) document.body.classList.add("__gw_match_ended");
    } catch (e) {}
    suppressInternalResultPopups(true);
    setTimeout(function () { suppressInternalResultPopups(true); }, 40);
    setTimeout(function () { suppressInternalResultPopups(true); }, 140);
    setTimeout(function () { suppressInternalResultPopups(true); }, 320);
  }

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

  function isCurrentSlotAI() {
    if (Array.isArray(roomContext.roster) && roomContext.roster.length) {
      var cur = roomContext.currentTurnSlot || "p1";
      for (var i = 0; i < roomContext.roster.length; i++) {
        if (roomContext.roster[i] && roomContext.roster[i].slot === cur) {
          return Boolean(roomContext.roster[i].isAI);
        }
      }
    }
    return Boolean(roomContext.isBotMatch && roomContext.activeTurn === "ai");
  }

  function isOpponentAI() {
    if (roomContext.isSoloGame || Number(roomContext.maxPlayers) === 1) {
      return false;
    }
    if (roomContext.isHybridMatch) {
      return Boolean(roomContext.isHost && (roomContext.activeTurn === "ai" || isCurrentSlotAI()));
    }
    if (roomContext._aiRegistry && String(roomContext._aiRegistry.opponentHiddenId || "").indexOf("GW-BOT-") === 0) {
      return true;
    }
    return Boolean(roomContext.isBotMatch);
  }

  function isTurnBasedMode() {
    if (roomContext.isTurnBasedGame === false) return false;
    var cat = String(roomContext.gameCategory || "").trim().toLowerCase();
    if (cat && (cat.indexOf("action") !== -1 || cat.indexOf("reflex") !== -1 || cat.indexOf("race") !== -1 || cat.indexOf("shooter") !== -1 || cat.indexOf("runner") !== -1)) {
      // Allow override if DOM explicitly shows turn text
      var domT = detectDomTurnOwner();
      if (domT === "player" || domT === "ai" || domT === "opponent") return true;
      return false;
    }
    return true;
  }

  function classifyTurnText(txt) {
    if (!txt) return null;
    var clean = String(txt).replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 90) return null;

    if (/\b(game\s*over|you\s*won|you\s*win|you\s*lost|you\s*lose|match\s*draw|it'?s\s*a\s*draw|winner\s*:|victory!?|defeat!?)\b/i.test(clean)) {
      return "ended";
    }

    var oppRole = isOpponentAI() ? "ai" : "opponent";
    var oppName = String(roomContext.opponentName || "").trim();
    if (oppName && oppName.length >= 2) {
      var oppTurnRe = new RegExp(escapeRe(oppName) + "(?:'s)?\\s*(turn|thinking|playing|move)", "i");
      if (oppTurnRe.test(clean)) return oppRole;
    }

    if (/\b(opponent|opp|gamewise\s*ai|ai|bot|cpu|computer|player\s*[2-4]|p[2-4]|rival|red|yellow|blue|green)(?:'s)?\s*(turn|move|playing|thinking)\b/i.test(clean)) {
      // Avoid misclassifying "Player 1"
      if (!/\b(player\s*1|p1|your|you)\b/i.test(clean)) return oppRole;
    }
    if (/\bturn\s*[:\-]\s*(opponent|opp|ai|bot|cpu|computer|player\s*[2-4]|p[2-4])\b/i.test(clean)) {
      return oppRole;
    }
    if (/\b(waiting\s+for\s+(opponent|ai|bot|player\s*[2-4])|(ai|bot|opponent|cpu)\s+is\s+(thinking|playing|rolling|moving))\b/i.test(clean)) {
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

  function isElementTrulyVisible(el) {
    try {
      if (!el || el.nodeType !== 1) return false;
      var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (rect && (rect.width < 2 || rect.height < 2)) return false;
      var cur = el;
      var depth = 0;
      while (cur && cur.nodeType === 1 && depth < 12) {
        var st = global.getComputedStyle ? global.getComputedStyle(cur) : null;
        if (st) {
          if (st.display === "none" || st.visibility === "hidden") return false;
          if (parseFloat(st.opacity) <= 0.05) return false;
        }
        if (cur.hasAttribute && cur.hasAttribute("hidden")) return false;
        cur = cur.parentElement;
        depth++;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function detectDomTurnOwner() {
    try {
      if (!document || !document.body) return null;
      var candidates = document.querySelectorAll(
        "[data-turn], [id*='turn' i], [class*='turn' i], [id*='status' i], [class*='status' i], " +
        "[id*='banner' i], [class*='badge' i], [id*='msg' i], [class*='msg' i], [id*='info' i], h1, h2, h3, h4, p, span"
      );
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        if (!el || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") continue;
        if (!isElementTrulyVisible(el)) continue;
        var dt = el.getAttribute && el.getAttribute("data-turn");
        if (dt) {
          var dtl = String(dt).toLowerCase();
          if (dtl === "ai" || dtl === "bot" || dtl === "opponent" || dtl === "p2") return isOpponentAI() ? "ai" : "opponent";
          if (dtl === "player" || dtl === "human" || dtl === "p1" || dtl === roomContext.role) return "player";
        }
        var t = (el.innerText || el.textContent || "").trim();
        if (!t || t.length > 85) continue;
        var res = classifyTurnText(t);
        if (res) return res;
      }
    } catch (e) {}
    return null;
  }

  function detectDomMatchOutcome() {
    try {
      if (!document || !document.body) return null;
      var els = document.querySelectorAll(
        "[id*='result' i], [class*='result' i], [id*='win' i], [class*='win' i], " +
        "[id*='over' i], [class*='over' i], [id*='modal' i], [class*='modal' i], h1, h2, h3"
      );
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (!el || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") continue;
        var st = global.getComputedStyle ? global.getComputedStyle(el) : null;
        if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) continue;
        var txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (!txt || txt.length > 80) continue;
        if (/\b(you\s*won|you\s*win|victory!?|player\s*1\s*wins?)\b/i.test(txt)) return "win";
        if (/\b(you\s*lost|you\s*lose|defeat!?|(ai|bot|cpu|opponent|player\s*2)\s*wins?)\b/i.test(txt)) return "lose";
        if (/\b(match\s*draw|it'?s\s*a\s*draw|tie\s*game)\b/i.test(txt)) return "draw";
      }
    } catch (e) {}
    return null;
  }

  function isUtilityOrHudElement(el, txt) {
    if (!el) return true;
    var tag = String(el.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    var combined = (String(txt || "") + " " + String(el.className || "") + " " + String(el.id || "")).toLowerCase();
    return /new round|play again|rematch|sound|mute|audio|music|restart|reset|exit|back|menu|home|pause|settings|help|rules|info|opponent|your turn|turns:|score|player|header|hud|navbar|chat|waiting|__gw_/i.test(combined);
  }

  function triggerRealElementTap(el) {
    if (!el) return;
    try {
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 10, top: 10, width: 40, height: 40 };
      var cx = r.left + r.width / 2;
      var cy = r.top + r.height / 2;
      ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function (evtName) {
        var EvCtor = (evtName.indexOf("pointer") === 0 && global.PointerEvent) ? global.PointerEvent : MouseEvent;
        el.dispatchEvent(new EvCtor(evtName, {
          bubbles: true,
          cancelable: true,
          view: global,
          clientX: cx,
          clientY: cy
        }));
      });
      if (typeof el.click === "function") el.click();
    } catch (e) {}
  }

  function tapCanvasPlayfield(canvasEl) {
    if (!canvasEl) return;
    try {
      var r = canvasEl.getBoundingClientRect();
      if (!r || r.width < 40 || r.height < 40) return;
      var tx = r.left + r.width * (0.22 + Math.random() * 0.56);
      var ty = r.top + r.height * (0.22 + Math.random() * 0.56);
      ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function (evtName) {
        var EvCtor = (evtName.indexOf("pointer") === 0 && global.PointerEvent) ? global.PointerEvent : MouseEvent;
        canvasEl.dispatchEvent(new EvCtor(evtName, {
          bubbles: true,
          cancelable: true,
          view: global,
          clientX: tx,
          clientY: ty
        }));
      });
    } catch (e) {}
  }

  function setAiInputShield(active) {
    try {
      if (!document || !document.body) return;
      if (aiShieldSafetyTimer) {
        clearTimeout(aiShieldSafetyTimer);
        aiShieldSafetyTimer = null;
      }
      if (!active) {
        if (aiInputShieldEl && aiInputShieldEl.parentNode) {
          aiInputShieldEl.style.display = "none";
        }
        return;
      }
      if (!aiInputShieldEl) {
        aiInputShieldEl = document.createElement("div");
        aiInputShieldEl.id = "__gw_ai_shield";
        aiInputShieldEl.style.cssText =
          "position:fixed;inset:0;z-index:99990;background:transparent;cursor:wait;display:none;";
        document.body.appendChild(aiInputShieldEl);
      }
      aiInputShieldEl.style.display = "block";
      // Hard safety auto-release after 3.2s so human player can NEVER be stuck
      aiShieldSafetyTimer = setTimeout(function () {
        if (aiInputShieldEl) aiInputShieldEl.style.display = "none";
        aiStepBusy = false;
      }, 3200);
    } catch (e) {}
  }

  function getAllBoardElements() {
    try {
      var allEls = Array.prototype.slice.call(
        document.querySelectorAll("button, [role='button'], [data-cell], [data-card], [data-index], td, .cell, .card, .tile, .piece, .token, canvas")
      );
      if (allEls.length < 4) {
        allEls = Array.prototype.slice.call(
          document.querySelectorAll("button, [role='button'], div, span, td, canvas")
        );
      }
      return allEls.filter(function (el) {
        if (!el || el.disabled || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") return false;
        var st = global.getComputedStyle ? global.getComputedStyle(el) : null;
        if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0" || st.pointerEvents === "none")) return false;
        var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || rect.width < 20 || rect.height < 20) return false;
        if (el.tagName === "CANVAS") return rect.width >= 80 && rect.height >= 80;
        if (rect.width > 260 || rect.height > 290) return false;
        var txt = (el.innerText || "").trim();
        if (isUtilityOrHudElement(el, txt)) return false;
        var hasPointer = st && st.cursor === "pointer";
        var isInteractiveClass = /card|cell|tile|slot|square|box|target|orb|btn|piece|token|playable|hand/i.test(String(el.className || ""));
        return (hasPointer || isInteractiveClass || el.tagName === "BUTTON") && txt.length <= 12;
      });
    } catch (e) {
      return [];
    }
  }

  function observeBoardMemory(boardEls) {
    for (var i = 0; i < boardEls.length; i++) {
      var el = boardEls[i];
      if (!el || el.tagName === "CANVAS") continue;
      var tx = (el.innerText || "").trim();
      if (tx && tx !== "✦" && tx !== "?" && tx.length <= 4) {
        aiMemoryByIndex[i] = tx;
      }
    }
  }

  function findActionOrDiceButton() {
    try {
      var btns = Array.prototype.slice.call(document.querySelectorAll("button, [role='button']"));
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (!b || b.disabled) continue;
        var st = global.getComputedStyle ? global.getComputedStyle(b) : null;
        if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0" || st.pointerEvents === "none")) continue;
        var tx = (b.innerText || "").replace(/\s+/g, " ").trim();
        if (/^(roll|roll\s*dice|spin|draw|draw\s*card|pass|deal|hit|stand|fold|call|play\s*card|next\s*turn|end\s*turn|move|go|tap|shoot)$/i.test(tx)) {
          return b;
        }
      }
    } catch (e) {}
    return null;
  }

  function chooseStrategicGridCell(boardEls) {
    if (boardEls.length !== 9) return null;
    var vals = boardEls.map(function (el) { return (el.innerText || "").trim(); });
    var emptyIdx = [];
    var symCounts = {};
    for (var i = 0; i < 9; i++) {
      var v = vals[i];
      if (v === "" || v === "✦" || v === "?") {
        emptyIdx.push(i);
      } else {
        symCounts[v] = (symCounts[v] || 0) + 1;
      }
    }
    if (!emptyIdx.length) return null;

    var lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    function checkWin(b, sym) {
      for (var l = 0; l < lines.length; l++) {
        var w = lines[l];
        if (b[w[0]] === sym && b[w[1]] === sym && b[w[2]] === sym) return true;
      }
      return false;
    }

    // Detect AI symbol vs Human symbol dynamically
    var seenSyms = Object.keys(symCounts);
    var humanSym = seenSyms[0] || "X";
    var aiSym = seenSyms[1] || (humanSym === "❌" ? "⭕" : (humanSym === "X" ? "O" : "⭕"));
    if (seenSyms.length === 2 && symCounts[seenSyms[0]] < symCounts[seenSyms[1]]) {
      aiSym = seenSyms[0];
      humanSym = seenSyms[1];
    }

    // Full Minimax with depth preference for tough, intelligent 3x3 play
    function minimax(b, depth, isMax) {
      if (checkWin(b, aiSym)) return 10 - depth;
      if (checkWin(b, humanSym)) return depth - 10;
      var hasEmpty = false;
      for (var k = 0; k < 9; k++) {
        if (b[k] === "" || b[k] === "✦" || b[k] === "?") { hasEmpty = true; break; }
      }
      if (!hasEmpty) return 0;
      var best = isMax ? -100 : 100;
      for (var m = 0; m < 9; m++) {
        if (b[m] === "" || b[m] === "✦" || b[m] === "?") {
          var prev = b[m];
          b[m] = isMax ? aiSym : humanSym;
          var sc = minimax(b, depth + 1, !isMax);
          b[m] = prev;
          best = isMax ? Math.max(best, sc) : Math.min(best, sc);
        }
      }
      return best;
    }

    var bestScore = -100;
    var bestMoves = [];
    for (var e = 0; e < emptyIdx.length; e++) {
      var idx = emptyIdx[e];
      var copy = vals.slice();
      copy[idx] = aiSym;
      var score = minimax(copy, 0, false);
      if (score > bestScore) {
        bestScore = score;
        bestMoves = [idx];
      } else if (score === bestScore) {
        bestMoves.push(idx);
      }
    }
    var pick = bestMoves[Math.floor(Math.random() * bestMoves.length)];
    return { el: boardEls[pick], idx: pick };
  }

  // Intelligent positional & tactical move scorer for Checkers, Reversi, Chess, Connect-4, UNO, Ludo
  function chooseSmartTacticalElement(candidates, allBoardEls) {
    if (!candidates || !candidates.length) return null;
    var total = allBoardEls ? allBoardEls.length : candidates.length;
    var side = Math.round(Math.sqrt(total));
    var isSquareBoard = (side >= 4 && side <= 10 && side * side === total);

    var bestScore = -9999;
    var topPicks = [];
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      var cls = String(el.className || "").toLowerCase();
      var txt = (el.innerText || "").toLowerCase();
      var score = 0;

      // Strongly prioritize captures, jumps, king promotions, high-value action cards (+4, +2, skip, reverse, wild)
      if (/capture|jump|kill|attack|take|king|crown|win/i.test(cls + " " + txt)) score += 120;
      if (/\+4|wild|\+2|skip|reverse|draw\s*2|draw\s*4/i.test(txt)) score += 65;
      if (/valid|legal|possible|hint|playable|highlight|can-move|target/i.test(cls)) score += 45;

      // Positional strategy for square boards (Reversi/Othello, Checkers, Chess)
      if (isSquareBoard) {
        var bIdx = allBoardEls.indexOf(el);
        if (bIdx >= 0) {
          var r = Math.floor(bIdx / side);
          var c = bIdx % side;
          var isCorner = (r === 0 || r === side - 1) && (c === 0 || c === side - 1);
          var isEdge = (r === 0 || r === side - 1 || c === 0 || c === side - 1);
          var isNearCorner = (r <= 1 || r >= side - 2) && (c <= 1 || c >= side - 2) && !isCorner;
          var distCenter = Math.abs(r - (side - 1) / 2) + Math.abs(c - (side - 1) / 2);
          if (isCorner) score += 90;
          else if (isNearCorner) score -= 22;
          else if (isEdge) score += 18;
          else score += Math.round((side - distCenter) * 4);
        }
      }

      if (score > bestScore) {
        bestScore = score;
        topPicks = [el];
      } else if (score === bestScore) {
        topPicks.push(el);
      }
    }
    var chosen = topPicks[Math.floor(Math.random() * topPicks.length)];
    return { el: chosen, idx: allBoardEls ? allBoardEls.indexOf(chosen) : 0 };
  }

  function findAutoDiscoveredBridge() {
    if (customBridge) return customBridge;
    if (global.GameWiseBridge && typeof global.GameWiseBridge === "object") return global.GameWiseBridge;
    try {
      var keys = Object.keys(global);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (/Bridge$/i.test(k) && global[k] && typeof global[k] === "object") {
          var candidate = global[k];
          if (typeof candidate.playAIMove === "function" || typeof candidate.makeAIMove === "function" || typeof candidate.aiStep === "function" || typeof candidate.performAIMove === "function") {
            return candidate;
          }
        }
      }
    } catch (e) {}
    return null;
  }

  function performSingleCalmAiStep() {
    try {
      if (!isOpponentAI()) return;
      var nowT = Date.now();
      if (aiStepBusy && (nowT - aiBusySince > 3500)) {
        aiStepBusy = false;
        setAiInputShield(false);
      }
      if (aiStepBusy) return;
      if (nowT - gameBootTime < 900) return;

      var minGap = Math.max(1250, Number(roomContext.turnStepDelayMs) || 2050);
      if (nowT - lastAiMoveAt < minGap) return;
      if (global.__gwLastHumanTapAt && (nowT - global.__gwLastHumanTapAt < 650)) return;

      // Verify it's actually AI's turn
      var domTurn = detectDomTurnOwner();
      var effectiveTurn = domTurn || roomContext.activeTurn;
      if (effectiveTurn !== "ai") return;

      aiStepBusy = true;
      aiBusySince = nowT;
      lastAiMoveAt = nowT;
      setAiInputShield(true);

      // 1. Prefer developer's native bridge AI hook if available (with natural human pacing)
      var thinkMs = Math.max(680, Number(roomContext.aiThinkMs) || Math.round(minGap * 0.54));
      var settleMs = Math.max(380, Number(roomContext.aiSettleMs) || 540);
      var jitterMs = Math.floor(Math.random() * (Number(roomContext.aiJitterMs) || 480));

      var bridge = findAutoDiscoveredBridge();
      if (bridge) {
        var bridgeFn = bridge.playAIMove || bridge.makeAIMove || bridge.aiStep || bridge.performAIMove;
        if (typeof bridgeFn === "function") {
          setTimeout(function () {
            try {
              bridgeFn.call(bridge, GameWiseSDK.getContext());
            } catch (e) {}
            setTimeout(function () {
              aiStepBusy = false;
              setAiInputShield(false);
            }, settleMs);
          }, thinkMs + jitterMs);
          return;
        }
      }

      // 2. Otherwise use Universal DOM / Board / Card / Dice / Canvas Auto-AI Controller
      var boardEls = getAllBoardElements();
      observeBoardMemory(boardEls);

      var chosenEntry = null;
      var actionBtn = findActionOrDiceButton();

      // Priority A: Active dice / roll / draw action button if visible
      if (actionBtn) {
        chosenEntry = { el: actionBtn, idx: -2 };
      }

      // Priority B: 3x3 strategic grid
      if (!chosenEntry && boardEls.length === 9) {
        chosenEntry = chooseStrategicGridCell(boardEls);
      }

      // Priority C: Playable cards / tokens / memory tiles / board squares
      if (!chosenEntry && boardEls.length > 0) {
        var canvases = boardEls.filter(function (el) { return el.tagName === "CANVAS"; });
        var playableTokens = boardEls.filter(function (el) {
          return el.tagName !== "CANVAS" && /capture|jump|playable|highlight|valid|legal|possible|hint|active|selectable|glow/i.test(String(el.className || ""));
        });
        if (playableTokens.length > 0) {
          chosenEntry = chooseSmartTacticalElement(playableTokens, boardEls);
        }

        if (!chosenEntry) {
          var hiddenEntries = [];
          var openUnmatchedEntries = [];
          for (var idx = 0; idx < boardEls.length; idx++) {
            var el = boardEls[idx];
            if (el.tagName === "CANVAS") continue;
            var tx = (el.innerText || "").trim();
            var cls = String(el.className || "").toLowerCase();
            if (tx === "" || tx === "✦" || tx === "?") {
              hiddenEntries.push({ el: el, idx: idx });
            } else if (!/matched|solved|done|disabled/.test(cls)) {
              openUnmatchedEntries.push({ el: el, idx: idx, sym: tx });
            }
          }

          if (hiddenEntries.length > 0) {
            if (openUnmatchedEntries.length === 1) {
              var targetSym = openUnmatchedEntries[0].sym;
              for (var m = 0; m < hiddenEntries.length; m++) {
                if (aiMemoryByIndex[hiddenEntries[m].idx] === targetSym && hiddenEntries[m].idx !== openUnmatchedEntries[0].idx) {
                  chosenEntry = hiddenEntries[m];
                  break;
                }
              }
            }
            if (!chosenEntry && openUnmatchedEntries.length === 0) {
              var seenSymMap = {};
              for (var k = 0; k < hiddenEntries.length; k++) {
                var h = hiddenEntries[k];
                var memSym = aiMemoryByIndex[h.idx];
                if (memSym) {
                  if (seenSymMap[memSym] !== undefined && seenSymMap[memSym] !== h.idx) {
                    chosenEntry = h.idx !== lastPickedIndex ? h : hiddenEntries[0];
                    break;
                  }
                  seenSymMap[memSym] = h.idx;
                }
              }
            }
            if (!chosenEntry) {
              var unseenFirst = hiddenEntries.filter(function (h) { return !aiMemoryByIndex[h.idx] && h.idx !== lastPickedIndex; });
              var fallbackPool = hiddenEntries.filter(function (h) { return h.idx !== lastPickedIndex; });
              var pool = unseenFirst.length ? unseenFirst : (fallbackPool.length ? fallbackPool : hiddenEntries);
              chosenEntry = pool[Math.floor(Math.random() * pool.length)];
            }
          } else if (openUnmatchedEntries.length > 0) {
            chosenEntry = openUnmatchedEntries[Math.floor(Math.random() * openUnmatchedEntries.length)];
          } else if (canvases.length > 0) {
            chosenEntry = { el: canvases[0], idx: 0 };
          }
        }
      }

      if (!chosenEntry) {
        aiStepBusy = false;
        setAiInputShield(false);
        return;
      }

      lastPickedIndex = chosenEntry.idx;
      var thinkDelay = thinkMs + jitterMs;
      var postSettle = settleMs;

      setTimeout(function () {
        try {
          var checkTurn = detectDomTurnOwner() || roomContext.activeTurn;
          if (!isOpponentAI() || checkTurn !== "ai") {
            aiStepBusy = false;
            setAiInputShield(false);
            return;
          }
          if (chosenEntry.el.tagName === "CANVAS") {
            tapCanvasPlayfield(chosenEntry.el);
          } else {
            triggerRealElementTap(chosenEntry.el);
          }
        } catch (e) {}
        setTimeout(function () {
          observeBoardMemory(getAllBoardElements());
          aiStepBusy = false;
          setAiInputShield(false);
        }, postSettle);
      }, thinkDelay);
    } catch (e) {
      aiStepBusy = false;
      setAiInputShield(false);
    }
  }

  function startRealTimeAiPacingIfNeeded() {
    if (realTimeAiTicker) {
      clearInterval(realTimeAiTicker);
      realTimeAiTicker = null;
    }
    if (!isOpponentAI() || isTurnBasedMode()) return;
    realTimeAiScore = 0;
    realTimeAiTicker = setInterval(function () {
      if (!isOpponentAI() || isTurnBasedMode()) {
        clearInterval(realTimeAiTicker);
        realTimeAiTicker = null;
        return;
      }
      var playerSc = Number(lastScoreSent) || 0;
      var targetPace = Math.max(realTimeAiScore + 1, playerSc + (Math.random() < 0.35 ? 1 : 0));
      if (realTimeAiScore < targetPace && Math.random() < 0.78) {
        realTimeAiScore += 1;
        postToHost({ gwType: "GW_AI_SCORE_TICK", score: realTimeAiScore, ts: Date.now() });
        scoreListeners.forEach(function (fn) {
          try { fn(realTimeAiScore); } catch (e) {}
        });
      }
    }, 1150);
  }

  function syncDomTurnAndStateToHost() {
    // Never fire GW_MATCH_RESULT by blind DOM text scraping (hidden win/lose modals cause instant false victories!)
    // Match results are reported strictly via explicit GameWiseSDK.reportWin/reportLose/reportDraw/matchOver calls.
    if (!isTurnBasedMode()) return;

    // In real human multiplayer, Host Firebase state is single source of truth
    if (!isOpponentAI()) return;

    var detected = detectDomTurnOwner();
    if (detected && detected !== lastReportedTurn) {
      lastReportedTurn = detected;
      roomContext.activeTurn = detected;
      var activeEntId = null;
      if (roomContext._aiRegistry) {
        activeEntId = (detected === "player")
          ? roomContext._aiRegistry.selfHiddenId
          : roomContext._aiRegistry.opponentHiddenId;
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

    if (isOpponentAI() && (detected === "ai" || roomContext.activeTurn === "ai")) {
      performSingleCalmAiStep();
    } else if (detected === "player") {
      setAiInputShield(false);
    }
  }

  var GameWiseSDK = {
    version: SDK_VERSION,
    isIntegrated: true,
    _initialized: true,

    init: function (cb) {
      if (typeof cb === "function") {
        initListeners.push(cb);
        try { cb(GameWiseSDK.getContext()); } catch (e) {}
      }
      postToHost({ gwType: "GW_SDK_READY", version: SDK_VERSION, ts: Date.now() });
      return GameWiseSDK.getContext();
    },

    registerBridge: function (bridgeObj) {
      if (bridgeObj && typeof bridgeObj === "object") {
        customBridge = bridgeObj;
      }
    },

    getContext: function () {
      var safeCopy = Object.assign({}, roomContext);
      delete safeCopy._aiRegistry;
      return safeCopy;
    },

    isMyTurn: function () {
      return roomContext.activeTurn === "player";
    },

    isBotMatch: function () {
      return isOpponentAI();
    },

    getRole: function () {
      return roomContext.role || "p1";
    },

    getTurnOrder: function () {
      return Array.isArray(roomContext.turnOrder) ? roomContext.turnOrder.slice() : ["p1", "p2"];
    },

    getRoster: function () {
      return Array.isArray(roomContext.roster) ? JSON.parse(JSON.stringify(roomContext.roster)) : [];
    },

    isHybridMatch: function () {
      return Boolean(roomContext.isHybridMatch);
    },

    isCurrentSlotAI: function () {
      return isCurrentSlotAI();
    },

    isSoloGame: function () {
      return Boolean(roomContext.isSoloGame || Number(roomContext.maxPlayers) === 1);
    },

    setRequiredPlayers: function (count) {
      var n = Math.max(1, Math.min(4, Math.round(Number(count) || 2)));
      roomContext.maxPlayers = n;
      roomContext.isSoloGame = (n === 1);
      postToHost({ gwType: "GW_SET_REQUIRED_PLAYERS", maxPlayers: n, ts: Date.now() });
    },

    _getManagerEntityRegistry: function () {
      return roomContext._aiRegistry ? JSON.parse(JSON.stringify(roomContext._aiRegistry)) : null;
    },

    setTurn: function (who) {
      lastExplicitSdkActionAt = Date.now();
      var cleanTurn = String(who || "player").toLowerCase();
      if (cleanTurn === "bot" || cleanTurn === "cpu") cleanTurn = "ai";
      lastReportedTurn = cleanTurn;
      roomContext.activeTurn = cleanTurn;
      var activeEntId = null;
      if (roomContext._aiRegistry) {
        activeEntId = (cleanTurn === "player")
          ? roomContext._aiRegistry.selfHiddenId
          : roomContext._aiRegistry.opponentHiddenId;
      }
      postToHost({ gwType: "GW_TURN_CHANGE", turn: cleanTurn, activeEntityId: activeEntId, ts: Date.now() });
      turnListeners.forEach(function (fn) {
        try { fn(cleanTurn, GameWiseSDK.getContext()); } catch (e) {}
      });
      if (isOpponentAI() && cleanTurn === "ai") {
        setTimeout(performSingleCalmAiStep, 750);
      } else if (cleanTurn === "player") {
        setAiInputShield(false);
      }
    },

    onTurn: function (cb) {
      if (typeof cb === "function") {
        turnListeners.push(cb);
        try { cb(roomContext.activeTurn, GameWiseSDK.getContext()); } catch (e) {}
      }
    },

    requestAIMove: function (boardState) {
      lastExplicitSdkActionAt = Date.now();
      roomContext.activeTurn = "ai";
      lastReportedTurn = "ai";
      postToHost({ gwType: "GW_REQUEST_AI_MOVE", state: boardState || null, ts: Date.now() });
      if (isOpponentAI()) {
        setTimeout(performSingleCalmAiStep, 750);
      }
    },

    setScore: function (score) {
      var val = Number(score) || 0;
      var now = Date.now();
      if (lastScoreSent === val && now - lastScoreAt < 200) return;
      lastScoreSent = val;
      lastScoreAt = now;
      postToHost({ gwType: "GW_SCORE", score: val, ts: now });
    },

    sendMove: function (data) {
      lastExplicitSdkActionAt = Date.now();
      // v3.6.0: replay ya out-of-turn move host tak mat bhejo.
      if (sdkReplayingRemoteTap) return;
      if (isTurnBasedMode() && !isOpponentAI() && roomContext.activeTurn !== "player") return;
      postToHost({ gwType: "GW_MOVE", payload: data, ts: Date.now() });
      if (!isOpponentAI() && isTurnBasedMode() && roomContext.activeTurn === "player") {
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
      lastReportedResult = "win";
      markMatchEndedAndSuppressPopups();
      setAiInputShield(false);
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "win", ts: Date.now() });
    },

    reportLose: function () {
      lastReportedResult = "lose";
      markMatchEndedAndSuppressPopups();
      setAiInputShield(false);
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "lose", ts: Date.now() });
    },

    reportDraw: function () {
      lastReportedResult = "draw";
      markMatchEndedAndSuppressPopups();
      setAiInputShield(false);
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: "draw", ts: Date.now() });
    },

    reportResult: function (outcome) {
      GameWiseSDK.matchOver(outcome);
    },

    matchOver: function (outcome) {
      var clean = String(outcome || "win").toLowerCase();
      if (clean !== "win" && clean !== "lose" && clean !== "draw") clean = "win";
      lastReportedResult = clean;
      markMatchEndedAndSuppressPopups();
      setAiInputShield(false);
      postToHost({ gwType: "GW_MATCH_RESULT", outcome: clean, ts: Date.now() });
    }
  };

  var lastSyncedLevel = 0;

  GameWiseSDK.getLevel = function (gameIdOverride) {
    var gid = String(gameIdOverride || roomContext.gameId || "default").trim();
    var localLvl = 1;
    try {
      var raw = global.localStorage && global.localStorage.getItem("gw_lvl_" + gid);
      if (raw) localLvl = Math.max(1, parseInt(raw, 10) || 1);
    } catch (e) {}
    var ctxLvl = Math.max(1, parseInt(roomContext.savedLevel, 10) || 1);
    return Math.max(localLvl, ctxLvl);
  };

  GameWiseSDK.saveLevel = function (levelNumber, gameIdOverride) {
    var gid = String(gameIdOverride || roomContext.gameId || "default").trim();
    var lvl = Math.max(1, Math.min(9999, Math.round(Number(levelNumber) || 1)));
    var prev = GameWiseSDK.getLevel(gid);
    var best = Math.max(prev, lvl);
    roomContext.savedLevel = best;
    try {
      if (global.localStorage) global.localStorage.setItem("gw_lvl_" + gid, String(best));
    } catch (e) {}
    if (best > lastSyncedLevel && best >= prev) {
      lastSyncedLevel = best;
      postToHost({ gwType: "GW_LEVEL_SAVE", gameId: gid, level: best, ts: Date.now() });
    }
    return best;
  };

  GameWiseSDK.completeLevel = function (nextLevelNumber, gameIdOverride) {
    var nextLvl = (typeof nextLevelNumber === "number" && nextLevelNumber >= 1)
      ? nextLevelNumber
      : (GameWiseSDK.getLevel(gameIdOverride) + 1);
    return GameWiseSDK.saveLevel(nextLvl, gameIdOverride);
  };

  global.GameWiseSDK = GameWiseSDK;
  global.GameWiseSync = GameWiseSDK;
  global.__GW_UNIVERSAL_AI__ = {
    step: performSingleCalmAiStep,
    isActive: function () { return isOpponentAI(); },
    getMemory: function () { return Object.assign({}, aiMemoryByIndex); },
    getEntityRegistry: function () {
      return roomContext._aiRegistry ? JSON.parse(JSON.stringify(roomContext._aiRegistry)) : null;
    },
    isOpponentBot: function () { return isOpponentAI(); },
    isOpponentRealHuman: function () { return !isOpponentAI(); }
  };

  global.addEventListener("message", function (ev) {
    var d = ev && ev.data;
    if (!d || !d.gwType) return;

    if (d.gwType === "GW_SDK_PING") {
      postToHost({ gwType: "GW_SDK_READY", version: SDK_VERSION, ts: Date.now() });
    } else if (d.gwType === "GW_SDK_CONTEXT" && d.context) {
      contextReceived = true;
      Object.assign(roomContext, d.context);
      lastReportedResult = "";
      initListeners.forEach(function (fn) {
        try { fn(GameWiseSDK.getContext()); } catch (e) {}
      });
      startRealTimeAiPacingIfNeeded();
      setTimeout(syncDomTurnAndStateToHost, 120);
    } else if (d.gwType === "GW_TURN_CHANGE" && d.turn) {
      var nextTurnVal = String(d.turn).toLowerCase();
      roomContext.activeTurn = nextTurnVal;
      lastReportedTurn = nextTurnVal;
      if (d.roleTurn) roomContext.currentTurnSlot = d.roleTurn;
      turnListeners.forEach(function (fn) {
        try { fn(roomContext.activeTurn, GameWiseSDK.getContext()); } catch (e) {}
      });
      if (isOpponentAI() && nextTurnVal === "ai") {
        setTimeout(performSingleCalmAiStep, 850);
      } else if (nextTurnVal === "player") {
        setAiInputShield(false);
      }
    } else if (d.gwType === "GW_REMOTE_MOVE") {
      var payload = d.payload || {};
      if (payload.__gwMirrorTap) {
        replaySdkMirroredTap(payload);
        return;
      }
      if (payload.type === "AI_TURN" && isOpponentAI() && isTurnBasedMode()) {
        var cur = detectDomTurnOwner() || roomContext.activeTurn;
        if (cur === "ai") performSingleCalmAiStep();
      }
      moveListeners.forEach(function (fn) {
        try { fn(payload); } catch (e) {}
      });
      setTimeout(syncDomTurnAndStateToHost, 160);
    } else if (d.gwType === "GW_REMOTE_SCORE") {
      scoreListeners.forEach(function (fn) {
        try { fn(Number(d.score) || 0); } catch (e) {}
      });
    }
  });


  // ==================== REAL-TIME MOVE MIRRORING FOR HOSTED GAMES ====================
  var sdkReplayingRemoteTap = false;
  var sdkLastMirrorEmitAt = 0;

  function isSdkIgnoredUiEl(el) {
    if (!el) return true;
    var btn = el.closest ? el.closest("button, a, input, select, textarea, [role='button']") : null;
    if (!btn) return false;
    var txt = String(btn.innerText || btn.textContent || btn.getAttribute("aria-label") || btn.id || "").toLowerCase();
    return /(hint|sfx|sound|mute|audio|new|reset|restart|rematch|home|exit|menu|close|setting|help|info|rules|undo|pause)/.test(txt);
  }

  function replaySdkMirroredTap(p) {
    if (!p || !p.__gwMirrorTap) return;
    sdkReplayingRemoteTap = true;
    var shield = document.getElementById("__gw_sdk_turn_shield");
    var prevPtr = shield ? shield.style.pointerEvents : "";
    if (shield) shield.style.pointerEvents = "none";
    try {
      var target = null, cx = 0, cy = 0;
      if (p.isCanvas) {
        var canvases = document.querySelectorAll("canvas");
        target = canvases[p.canvasIdx || 0] || canvases[0] || null;
        if (target) {
          var r = target.getBoundingClientRect();
          cx = r.left + (Number(p.nx) || 0.5) * r.width;
          cy = r.top + (Number(p.ny) || 0.5) * r.height;
        }
      } else {
        if (p.elemId) target = document.getElementById(p.elemId);
        if (!target && Number.isFinite(p.nx) && Number.isFinite(p.ny)) {
          cx = p.nx * window.innerWidth;
          cy = p.ny * window.innerHeight;
          target = document.elementFromPoint(cx, cy);
        } else if (target) {
          var tr = target.getBoundingClientRect();
          cx = tr.left + tr.width / 2;
          cy = tr.top + tr.height / 2;
        }
      }
      if (target) {
        var opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pageX: cx, pageY: cy, button: 0, buttons: 1, pointerId: 1, pointerType: "touch", isPrimary: true, view: window };
        try { target.dispatchEvent(new PointerEvent("pointerdown", opts)); } catch (e) {}
        try { target.dispatchEvent(new MouseEvent("mousedown", opts)); } catch (e) {}
        try { target.dispatchEvent(new PointerEvent("pointerup", Object.assign({}, opts, { buttons: 0 }))); } catch (e) {}
        try { target.dispatchEvent(new MouseEvent("mouseup", Object.assign({}, opts, { buttons: 0 }))); } catch (e) {}
        try { target.dispatchEvent(new MouseEvent("click", Object.assign({}, opts, { buttons: 0 }))); } catch (e) {}
      }
    } catch (e) {}
    setTimeout(function () {
      if (shield && prevPtr) shield.style.pointerEvents = prevPtr;
      sdkReplayingRemoteTap = false;
    }, 120);
  }

  // v3.6.0: TURN INPUT LOCK — jab mera turn nahi hai to taps game tak pahunche hi na.
  function waitingSafeControl(el) {
    if (!el) return false;
    var tag = String(el.tagName || "").toUpperCase();
    if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    try { if (el.closest && el.closest("button, [role='button'], a, input, select, textarea")) return true; } catch (e) {}
    var meta = (String(el.id || "") + " " + String(el.className || "")).toLowerCase();
    return /(menu|settings|help|rules|sound|mute|audio|restart|rematch|new.?round|play.?again|exit|home|back|close)/.test(meta);
  }

  function blockOutOfTurnInput(ev) {
    if (!isTurnBasedMode() || isOpponentAI() || sdkReplayingRemoteTap) return;
    if (roomContext.activeTurn === "player") return;
    var tgt = ev && ev.target;
    if (!tgt || tgt.nodeType !== 1) return;
    var tag = String(tgt.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (waitingSafeControl(tgt)) return;
    if (ev.cancelable) ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    try { postToHost({ gwType: "GW_TURN_BLOCKED", ts: Date.now() }); } catch (e) {}
  }
  ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "click"].forEach(function (evtName) {
    document.addEventListener(evtName, blockOutOfTurnInput, true);
  });

  document.addEventListener("pointerdown", function (ev) {
    if (isOpponentAI() || sdkReplayingRemoteTap) return;
    if (!ev || !ev.isTrusted) return;
    if (roomContext.activeTurn === "ai" || roomContext.activeTurn === "opponent") return;
    var now = Date.now();
    if (now - sdkLastMirrorEmitAt < 140) return;
    var target = ev.target;
    if (!target || isSdkIgnoredUiEl(target)) return;
    var isCanvas = target.tagName && target.tagName.toLowerCase() === "canvas";
    var cx = (ev.touches && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX;
    var cy = (ev.touches && ev.touches[0]) ? ev.touches[0].clientY : ev.clientY;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    var payload = null;
    if (isCanvas) {
      var canvases = Array.prototype.slice.call(document.querySelectorAll("canvas"));
      var cIdx = Math.max(0, canvases.indexOf(target));
      var rect = target.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;
      payload = { __gwMirrorTap: true, isCanvas: true, canvasIdx: cIdx, nx: Number(Math.max(0, Math.min(1, (cx - rect.left) / rect.width)).toFixed(4)), ny: Number(Math.max(0, Math.min(1, (cy - rect.top) / rect.height)).toFixed(4)), ts: now };
    } else {
      payload = { __gwMirrorTap: true, isCanvas: false, elemId: target.id || "", nx: Number(Math.max(0, Math.min(1, cx / Math.max(1, window.innerWidth))).toFixed(4)), ny: Number(Math.max(0, Math.min(1, cy / Math.max(1, window.innerHeight))).toFixed(4)), ts: now };
    }
    sdkLastMirrorEmitAt = now;
    setTimeout(function () {
      if (Date.now() - lastExplicitSdkActionAt < 140) return;
      postToHost({ gwType: "GW_MOVE", payload: payload, ts: Date.now() });
    }, 55);
  }, true);

  function startSdkWatchers() {
    postToHost({ gwType: "GW_SDK_READY", version: SDK_VERSION, ts: Date.now() });

    // Gentle handshake retry if host hasn't sent context yet (for slow hosted URLs)
    var retryCount = 0;
    var handshakeTimer = setInterval(function () {
      if (contextReceived || retryCount >= 6) {
        clearInterval(handshakeTimer);
        return;
      }
      retryCount++;
      postToHost({ gwType: "GW_SDK_READY", version: SDK_VERSION, ts: Date.now() });
    }, 500);

    syncDomTurnAndStateToHost();

    if (document.body && typeof MutationObserver !== "undefined") {
      var debounce = null;
      try {
        var obs = new MutationObserver(function () {
          if (debounce) return;
          suppressInternalResultPopups(false);
          debounce = setTimeout(function () {
            debounce = null;
            syncDomTurnAndStateToHost();
            suppressInternalResultPopups(false);
          }, 50);
        });
        obs.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["class", "style", "data-turn"]
        });
      } catch (e) {}
    }
    setInterval(syncDomTurnAndStateToHost, 380);
  }

  // Smart human multiplayer turn-completion detector (ignores HUD/background/duplicate SDK calls)
  var sdkActionTimer = null;
  document.addEventListener("pointerup", function (ev) {
    if (ev && ev.isTrusted) global.__gwLastHumanTapAt = Date.now();
    if (!isTurnBasedMode() || isOpponentAI()) return;
    if (roomContext.activeTurn !== "player") return;
    var tgt = ev && ev.target;
    if (!tgt || tgt === document.body || tgt === document.documentElement) return;
    if (isUtilityOrHudElement(tgt, (tgt.innerText || "").trim())) return;

    var isInteractive = (
      tgt.tagName === "BUTTON" ||
      tgt.tagName === "CANVAS" ||
      tgt.tagName === "TD" ||
      (tgt.closest && tgt.closest("button, [role='button'], [data-cell], [data-card], .cell, .card, .tile, .piece, .token"))
    );
    if (!isInteractive) return;

    if (sdkActionTimer) clearTimeout(sdkActionTimer);
    var tapTs = Date.now();
    sdkActionTimer = setTimeout(function () {
      sdkActionTimer = null;
      // Skip if developer's game already explicitly called sendMove() or setTurn()
      if (lastExplicitSdkActionAt >= tapTs - 100) return;
      if (isTurnBasedMode() && !isOpponentAI() && roomContext.activeTurn === "player") {
        postToHost({ gwType: "GW_PLAYER_TURN_COMPLETED", role: roomContext.role, ts: Date.now() });
      }
    }, 320);
  }, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startSdkWatchers);
  } else {
    startSdkWatchers();
  }
})(window);