/*!
 * GameWise Multi-Language Chat Moderation Engine v1.0 (20 Languages)
 * Zero-Database-Load Client-Side Censor + Smart Evasion Normalization
 * Copyright (c) 2026 Arvind Kumar — GameWise Official Platform
 */
(function (global) {
  "use strict";

  var B64_DICT = "WyJhYWkgemF2YWR5YSIsICJhbWNpayIsICJhbmppbmciLCAiYXJyb21iYWRvIiwgImFyc2NobG9jaCIsICJhc3Nob2xlIiwgImJhamluZ2FuIiwgImJhbGVyIiwgImJhbmNob2QiLCAiYmFuZ3NhdCIsICJiYXJhIiwgImJhc3RhcmQiLCAiYmF0YXJkIiwgImJjIiwgImJlZ2hhaXJhdCIsICJiZWhlbmNob2QiLCAiYmhhZGtoYXUiLCAiYmhhZHdhIiwgImJoYXJ3YSIsICJiaGVuIGRpIiwgImJoZW5jaG9kIiwgImJoaWthcmNob3QiLCAiYmhvc2RhIiwgImJob3NkaSIsICJiaG9zZGlrZSIsICJiaXRjaCIsICJia2IiLCAiYmtsIiwgImJseWF0IiwgImJvYm8iLCAiYm9rYWNob2RhIiwgImJva2thIiwgImJvcmRlbCIsICJidWNldGEiLCAiYnVsbHNoaXQiLCAiYnl1bmdzaGluIiwgImLDonRhcmQiLCAiY2Ficm9uIiwgImNhcmFsaG8iLCAiY2F6em8iLCAiY2hpbmdhIiwgImNoaW5nYXIiLCAiY2hpbmtvIiwgImNob2RuYSIsICJjaG9kdSIsICJjaHVkaXJiaGFpIiwgImNodXQiLCAiY2h1dGl5YSIsICJjaHV0aXllIiwgImNvY2tzdWNrZXIiLCAiY29nbGlvbmUiLCAiY29ubmFyZCIsICJjb25uYXNzZSIsICJjb25vIiwgImNvw7FvIiwgImN1bGVybyIsICJjdW50IiwgImN5a2EiLCAiZGFsbGEiLCAiZGFsbGF5IiwgImRlbmdleSIsICJkZW5ndSIsICJkZXNncmFjYSIsICJkaWNraGVhZCIsICJkdW1iYXNzIiwgImViYXQiLCAiZW5jdWxlIiwgImVuY3Vsw6kiLCAiZXJyaXB1a3UiLCAiZmFnZ290IiwgImZkcCIsICJmaWNrZW4iLCAiZmlnbGlvIGRpIHB1dHRhbmEiLCAiZmlsaG8gZGEgcHV0YSIsICJmb3R6ZSIsICJmdWNrIiwgImZ1Y2tlciIsICJmdWNraW5nIiwgImZ1ZGRpIiwgImZ1ZGR1IiwgImdhYW5kIiwgImdhZXNhZWtraSIsICJnYWdvIiwgImdhbmQiLCAiZ2FuZG9uIiwgImdhbmR1IiwgImdhdmF0IiwgImdoZWxjaG9keWEiLCAiaGFyYW1pIiwgImhhcmFta2hvciIsICJoYXJhbXphZGEiLCAiaGFyYW16YWRpIiwgImhpanVlcHV0YSIsICJodXJlbnNvaG4iLCAiaWJuIGFsIGthbGIiLCAiaWJuZSIsICJqYWNrYXNzIiwgImphbmNvayIsICJqaGFhdCIsICJqaGFudCIsICJqb2RlciIsICJrYWhiYSIsICJrYWxiIiwgImthbWVlbmEiLCAia2FtaW5hIiwgImthbmphciIsICJrYW5qYXJpIiwgImthbnRvdCIsICJraGFua2kiLCAia2hhcmEiLCAia2lsbCB5b3Vyc2VsZiIsICJraW1hayIsICJrb250b2wiLCAia29vdGhpIiwgImt1cGFsIiwgImt1cyB1bW1hayIsICJrdXNvIiwgImt1c290dGFyZSIsICJrdXRpeWEiLCAia3V0dGEiLCAia3V0dGkiLCAia3V0dGl5YSIsICJreXMiLCAibGFuamEiLCAibGFuamFrb2Rha2EiLCAibGF1ZGEiLCAibGF2ZGEiLCAibGF2ZHlhIiwgImxhd2RhIiwgImxvb3N1IiwgImx1biIsICJsdW5kIiwgIm1hZGFyY2hvZCIsICJtYWRlcmNob2QiLCAibWFnaSIsICJtYWxwYXJpZG8iLCAibWFua28iLCAibWFyaWNvbiIsICJtYXlpcnUiLCAibWMiLCAibWVtZWsiLCAibWVyZGEiLCAibWVyZGUiLCAibWllcmRhIiwgIm1pc3RzdHVjayIsICJta2MiLCAibW9kZGEiLCAibW90aGVyZnVja2VyIiwgIm11ZGFrIiwgIm5haHVpIiwgIm5nZW50b3QiLCAibmlnZ2EiLCAibmlnZ2VyIiwgIm5pcXVlIiwgIm51ZGUiLCAibnVkZXMiLCAib29tYnUiLCAib3Jvc3B1IiwgIm90YXJpbyIsICJvdGhhIiwgInBha3l1IiwgInBhbmNob2QiLCAicGFudGVrIiwgInBlbmNob2QiLCAicGVuZGVqbyIsICJwZXpldmVuayIsICJwaWMiLCAicGlraW5hIiwgInBpcmFuaGEiLCAicGl6ZGEiLCAicGl6ZGVjIiwgInBvb2t1IiwgInBvcm4iLCAicG9ycmEiLCAicHVraW1hayIsICJwdW5kYSIsICJwdW5kYWkiLCAicHVzc3kiLCAicHV0YSIsICJwdXRhaW4iLCAicHV0YW5naW5hIiwgInB1dGUiLCAicHV0byIsICJwdXR0YW5hIiwgInJhbmRpIiwgInJhbmRpY2hhIiwgInJhbmR3YSIsICJyYXBlIiwgInJhcGlzdCIsICJyZXRhcmQiLCAic2FhbGEiLCAic2FsYSIsICJzYWxvcGUiLCAic2NoZWlzc2UiLCAic2NoZWnDn2UiLCAic2NobGFtcGUiLCAic2V4Y2hhdCIsICJzaGFybW91dGEiLCAic2hhcm11dGEiLCAic2hpYmFsIiwgInNoaW5lIiwgInNoaXQiLCAic2lraW0iLCAic2lrdGlyIiwgInNsdXQiLCAic3NpYmFsIiwgInN0cm9uem8iLCAic3VhciIsICJzdWthIiwgInN1bGxpIiwgInN1bm5pIiwgInN1d2FyIiwgInRhbmdhIiwgInRhbmdpbmEiLCAidGFyYW50YWRvIiwgInRhdHRpIiwgInRoZXZkaXlhIiwgInRoZXZpZGl5YSIsICJ0cm9pYSIsICJ1bGx1IGthIHBhdHRoYSIsICJ1bG9sIiwgInZhZmZhbmN1bG8iLCAidmVyZ2EiLCAidmlhZG8iLCAid2hvcmUiLCAid2ljaHNlciIsICJ5YXJpbWFuIiwgInlhcnJhayIsICJ5ZWR6aGF2YSIsICJ6YW1lbCIsICJ6YXZhZHlhIiwgInpoYXZhZHlhIiwgInpvcnJhIiwgItCx0LvRj9C00YwiLCAi0LXQsdCw0YLRjCIsICLQvNGD0LTQsNC6IiwgItC/0LjQt9C00LAiLCAi0YHRg9C60LAiLCAi0YXRg9C5IiwgItio2r7akdmI2KciLCAi2K3Ysdin2YXbjCIsICLYrtix2KciLCAi2LHZhtqI24wiLCAi2LTYsdmF2YjYt9ipIiwgItmC2K3YqNipIiwgItmD2LMg2KfZhdmDIiwgItqp2YXbjNmG24EiLCAi4KSV4KSu4KWA4KSo4KS+IiwgIuCkleClgeCkpOCkv+Ckr+CkviIsICLgpJfgpL7gpILgpKEiLCAi4KSX4KS+4KSC4KSh4KWCIiwgIuCkmuClguCkpOCkv+Ckr+CkviIsICLgpJrgpYvgpKYiLCAi4KSs4KS54KSo4KSa4KWL4KSmIiwgIuCkreCli+CkuOCkoeCkvOClgCIsICLgpK3gpYvgpLjgpKHgpLzgpYDgpJXgpYciLCAi4KSu4KS+4KSm4KSw4KSa4KWL4KSmIiwgIuCksOCkguCkoeClgCIsICLgpLLgpILgpKEiLCAi4KSy4KWM4KSh4KS84KS+IiwgIuCkueCksOCkvuCkruClgCIsICLgppbgpr7gpqjgppXgpr8iLCAi4Kas4Ka+4Kao4Kaa4KeL4KamIiwgIuCmrOCni+CmleCmvuCkmuCni+CmpuCmviIsICLgpqzgp4vgppXgpr7gpprgp4vgpqbgpr4iLCAi4Kau4Ka+4KaX4KeAIl0=";
  var BASE_WORDS = [];
  var CUSTOM_WORDS = [];
  var WHITELIST_WORDS = [];
  var WHITELIST_SET = new Set();
  var ENABLED = true;

  try {
    var bin = atob(B64_DICT);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var jsonStr = (typeof TextDecoder !== "undefined")
      ? new TextDecoder("utf-8").decode(bytes)
      : decodeURIComponent(escape(bin));
    var parsed = JSON.parse(jsonStr);
    if (Array.isArray(parsed)) BASE_WORDS = parsed;
  } catch (e) {
    BASE_WORDS = [];
  }

  var LEET_MAP = {
    "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b",
    "@": "a", "$": "s", "!": "i", "|": "i"
  };

  function normalizeToken(str) {
    var s = String(str || "").toLowerCase();
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      out += LEET_MAP[ch] || ch;
    }
    // Strip punctuation/symbols inside disguised words (e.g. f*u.c.k -> fuck)
    out = out.replace(/[\*_\.~\-\+\^`'\"\/\\,:;()\[\]{}?<>#%&=]+/g, "");
    // Collapse 3+ repeated characters (e.g. fuuuuuck -> fuuck, then also check collapsed 2->1)
    return out;
  }

  function collapseRepeats(str) {
    return String(str || "").replace(/(.)\1+/g, "$1");
  }

  function getActiveWordSets() {
    var all = BASE_WORDS.concat(CUSTOM_WORDS);
    var exactSet = new Set();
    var phraseList = [];
    var compactRoots = [];
    for (var i = 0; i < all.length; i++) {
      var w = String(all[i] || "").trim().toLowerCase();
      if (!w || WHITELIST_SET.has(w) || WHITELIST_SET.has(normalizeToken(w))) continue;
      if (w.indexOf(" ") !== -1) {
        phraseList.push(w);
      } else {
        exactSet.add(w);
        exactSet.add(collapseRepeats(w));
        if (w.length >= 5) compactRoots.push(w);
      }
    }
    return { exactSet: exactSet, phraseList: phraseList, compactRoots: compactRoots };
  }

  var CACHED_SETS = getActiveWordSets();

  function setCustomWords(csvOrArray) {
    var list = [];
    if (Array.isArray(csvOrArray)) {
      list = csvOrArray;
    } else if (typeof csvOrArray === "string") {
      list = csvOrArray.split(/[,\n]+/);
    }
    CUSTOM_WORDS = list
      .map(function (x) { return String(x || "").trim().toLowerCase(); })
      .filter(function (x) { return x.length >= 2; });
    CACHED_SETS = getActiveWordSets();
  }

  function setWhitelistWords(csvOrArray) {
    var list = [];
    if (Array.isArray(csvOrArray)) {
      list = csvOrArray;
    } else if (typeof csvOrArray === "string") {
      list = csvOrArray.split(/[,\n]+/);
    }
    var clean = [];
    var s = new Set();
    for (var i = 0; i < list.length; i++) {
      var w = String(list[i] || "").trim().toLowerCase();
      if (w.length >= 1) {
        clean.push(w);
        s.add(w);
        s.add(normalizeToken(w));
        s.add(collapseRepeats(normalizeToken(w)));
      }
    }
    clean.sort(function (a, b) { return b.length - a.length; });
    WHITELIST_WORDS = clean;
    WHITELIST_SET = s;
    CACHED_SETS = getActiveWordSets();
  }

  function stripWhitelistedSubstrings(normStr) {
    var out = String(normStr || "");
    for (var i = 0; i < WHITELIST_WORDS.length; i++) {
      var w = normalizeToken(WHITELIST_WORDS[i]);
      if (w && out.indexOf(w) !== -1) {
        out = out.split(w).join(" ");
      }
    }
    return out;
  }

  function setEnabled(flag) {
    ENABLED = flag !== false;
  }

  function checkAndCensor(rawText) {
    var text = String(rawText || "");
    if (!ENABLED || !text.trim()) {
      return { flagged: false, censoredText: text, matchCount: 0 };
    }

    var flagged = false;
    var matchCount = 0;
    var censored = text;
    var lowerFull = stripWhitelistedSubstrings(normalizeToken(text));

    // 1. Check multi-word abusive phrases
    for (var p = 0; p < CACHED_SETS.phraseList.length; p++) {
      var ph = CACHED_SETS.phraseList[p];
      if (lowerFull.indexOf(ph) !== -1) {
        flagged = true;
        matchCount++;
        try {
          var escPh = ph.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          censored = censored.replace(new RegExp(escPh, "gi"), "****");
        } catch (e) {}
      }
    }

    // 2. Token-level check (handles leetspeak, symbols, repeated letters, and Unicode scripts)
    var tokens = censored.split(/(\s+)/);
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t];
      if (!tok || /^\s+$/.test(tok)) continue;
      var rawNorm = normalizeToken(tok);
      var rawCollapsed = collapseRepeats(rawNorm);
      if (!rawNorm) continue;
      if (WHITELIST_SET.has(rawNorm) || WHITELIST_SET.has(rawCollapsed)) continue;

      var norm = stripWhitelistedSubstrings(rawNorm).replace(/\s+/g, "");
      var collapsed = collapseRepeats(norm);
      if (!norm) continue;

      var isBad = CACHED_SETS.exactSet.has(norm) || CACHED_SETS.exactSet.has(collapsed);
      if (!isBad && norm.length >= 5) {
        for (var r = 0; r < CACHED_SETS.compactRoots.length; r++) {
          var root = CACHED_SETS.compactRoots[r];
          if (norm.indexOf(root) !== -1 || collapsed.indexOf(collapseRepeats(root)) !== -1) {
            isBad = true;
            break;
          }
        }
      }
      if (isBad) {
        flagged = true;
        matchCount++;
        tokens[t] = "*".repeat(Math.min(6, Math.max(4, tok.length)));
      }
    }
    censored = tokens.join("");

    // 3. Catch spaced-out evasions like "f u c k" or "m a d a r c h o d"
    if (!flagged) {
      var squashed = collapseRepeats(stripWhitelistedSubstrings(lowerFull).replace(/\s+/g, ""));
      if (squashed.length >= 4 && squashed.length <= 40) {
        for (var k = 0; k < CACHED_SETS.compactRoots.length; k++) {
          var rt = collapseRepeats(CACHED_SETS.compactRoots[k]);
          if (rt.length >= 5 && squashed.indexOf(rt) !== -1) {
            flagged = true;
            matchCount++;
            censored = "****";
            break;
          }
        }
      }
    }

    return {
      flagged: flagged,
      censoredText: censored,
      matchCount: matchCount
    };
  }

  global.GameWiseModeration = {
    version: "1.0.0",
    languagesSupported: 20,
    dictionarySize: BASE_WORDS.length,
    setEnabled: setEnabled,
    setCustomWords: setCustomWords,
    setWhitelistWords: setWhitelistWords,
    isEnabled: function () { return ENABLED; },
    checkAndCensor: checkAndCensor
  };
})(typeof window !== "undefined" ? window : globalThis);
