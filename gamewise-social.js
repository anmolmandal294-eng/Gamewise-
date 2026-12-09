/* ============================================================================
 * GameWise Social & Chat Extras  v116.0.0
 * ----------------------------------------------------------------------------
 * Standalone modular enhancement for 1-on-1 Chat & Admin Cheat Codes:
 *  - Swipe-to-Reply (0% extra DB load)
 *  - Double-Tap / Long-Press Emoji Reactions (tiny tag under private_chats/react_*)
 *  - In-Chat Quick Duel (Coin Toss & Rock-Paper-Scissors)
 *  - Custom Chat Wallpaper (100% localStorage, 0% DB load)
 *  - Chat Themes (Royal Gold, Cyber Neon, Sakura Rose, Emerald Matrix)
 *  - 5-Second "One-View" Secret Snap (WebRTC P2P image transfer, 0% DB storage)
 *  - Voice-to-Text Smart Typing (Web Speech API, 0% DB load)
 *  - Live Mood Note (local + lightweight sync)
 *  - Admin-Customizable Secret Cheat Codes (/matrix, /party, /gold, etc.)
 * Zero changes to Home Screen, Bottom Nav, app.js, or styles.css.
 * ========================================================================== */

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, set, remove, get, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

(function () {
  if (window.__gwSocialLoaded) return;
  window.__gwSocialLoaded = true;

  const REACTIONS = ["❤️", "😂", "🔥", "🎮", "😮", "👍"];
  const DEFAULT_CHEAT_CODES = {
    "/matrix": { fx: "matrix", label: "Matrix Rain", enabled: true },
    "/party": { fx: "confetti", label: "Party Confetti", enabled: true },
    "/gold": { fx: "gold", label: "Golden Shower", enabled: true },
    "/love": { fx: "hearts", label: "Floating Hearts", enabled: true }
  };

  let db = null;
  let activeReply = null; // { sender, snippet }
  let activeReactChatId = null;
  let unsubReacts = null;
  let unsubDuels = null;
  let reactsMap = {};
  let duelsMap = {};
  let cheatCodesMap = { ...DEFAULT_CHEAT_CODES };
  let unsubSnapSignal = null;
  let incomingSnaps = {}; // id -> { dataUrl, fromName, viewed }
  let speechRec = null;
  let isListening = false;
  let boundChat = false;

  function ensureDb() {
    if (db) return db;
    try {
      if (getApps().length > 0) db = getDatabase(getApp());
    } catch (e) {}
    return db;
  }

  function getMyUid() {
    try {
      return (window.GameWiseCallHost && window.GameWiseCallHost.getMyUid()) || null;
    } catch (e) { return null; }
  }

  function getMyName() {
    try {
      return (window.GameWiseCallHost && window.GameWiseCallHost.myName()) || "Player";
    } catch (e) { return "Player"; }
  }

  function getActiveFriend() {
    try {
      return (window.GameWiseCallHost && window.GameWiseCallHost.getActiveFriend()) || null;
    } catch (e) { return null; }
  }

  function getActiveChatId() {
    return window.__gwActiveChatId || null;
  }

  function toast(msg) {
    try {
      if (window.GameWiseCallHost && typeof window.GameWiseCallHost.toast === "function") {
        window.GameWiseCallHost.toast(msg);
        return;
      }
    } catch (e) {}
  }

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* ==================== 1. SWIPE-TO-REPLY ==================== */
  function ensureReplyBar() {
    const form = document.getElementById("privateChatForm");
    if (!form || !form.parentElement) return null;
    let bar = document.getElementById("gwReplyPreviewBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gwReplyPreviewBar";
      bar.className = "gw-reply-preview-bar hidden";
      bar.innerHTML = `
        <div class="min-w-0 flex-1">
          <div id="gwReplyWho" class="font-extrabold text-sky-300 text-[10px] truncate"></div>
          <div id="gwReplyText" class="text-slate-300 truncate text-[11px]"></div>
        </div>
        <button type="button" id="gwReplyCancelBtn" class="px-2 py-1 text-slate-400 hover:text-white font-bold cursor-pointer">✕</button>
      `;
      form.parentElement.insertBefore(bar, form);
      bar.querySelector("#gwReplyCancelBtn").addEventListener("click", clearReply);
    }
    return bar;
  }

  function setReply(sender, text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!clean) return;
    activeReply = { sender: sender || "Friend", snippet: clean };
    const bar = ensureReplyBar();
    if (bar) {
      bar.querySelector("#gwReplyWho").innerText = `Replying to ${activeReply.sender}`;
      bar.querySelector("#gwReplyText").innerText = activeReply.snippet;
      bar.classList.remove("hidden");
    }
    const inp = document.getElementById("privateChatInput");
    if (inp) try { inp.focus({ preventScroll: true }); } catch (e) {}
  }

  function clearReply() {
    activeReply = null;
    const bar = document.getElementById("gwReplyPreviewBar");
    if (bar) bar.classList.add("hidden");
  }

  /* ==================== 2. EMOJI REACTIONS ==================== */
  function ensureReactPopup() {
    let pop = document.getElementById("gwReactPickerPopup");
    if (!pop) {
      pop = document.createElement("div");
      pop.id = "gwReactPickerPopup";
      pop.className = "gw-react-picker-popup hidden";
      REACTIONS.forEach((emo) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "gw-react-btn";
        b.innerText = emo;
        b.addEventListener("click", () => {
          const key = pop.dataset.msgKey;
          pop.classList.add("hidden");
          if (key) toggleReaction(key, emo);
        });
        pop.appendChild(b);
      });
      const repBtn = document.createElement("button");
      repBtn.type = "button";
      repBtn.className = "gw-react-btn text-xs font-extrabold text-sky-300";
      repBtn.title = "Reply";
      repBtn.innerText = "↩";
      repBtn.addEventListener("click", () => {
        const sender = pop.dataset.sender || "Message";
        const snippet = pop.dataset.snippet || "";
        pop.classList.add("hidden");
        setReply(sender, snippet);
      });
      pop.appendChild(repBtn);
      document.body.appendChild(pop);

      document.addEventListener("click", (ev) => {
        if (!pop.contains(ev.target) && !ev.target.closest("[data-msg-key]")) {
          pop.classList.add("hidden");
        }
      });
    }
    return pop;
  }

  function openReactPopupAt(rowEl, clientX, clientY) {
    const key = rowEl.getAttribute("data-msg-key");
    if (!key) return;
    const bubble = rowEl.firstElementChild;
    const rawText = bubble ? (bubble.textContent || "") : "";
    const isMe = rowEl.classList.contains("items-end");
    const friend = getActiveFriend();
    const sender = isMe ? "You" : (friend ? friend.name : "Friend");

    const pop = ensureReactPopup();
    pop.dataset.msgKey = key;
    pop.dataset.sender = sender;
    pop.dataset.snippet = rawText;

    const x = Math.min(window.innerWidth - 265, Math.max(10, (clientX || 60) - 120));
    const y = Math.max(60, (clientY || 180) - 56);
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;
    pop.classList.remove("hidden");
  }

  function toggleReaction(msgKey, emoji) {
    const database = ensureDb();
    const myUid = getMyUid();
    const chatId = getActiveChatId();
    if (!database || !myUid || !chatId || !msgKey) return;

    const current = reactsMap[msgKey] && reactsMap[msgKey][myUid];
    const targetRef = ref(database, `private_chats/react_${chatId}/${msgKey}/${myUid}`);
    if (current === emoji) {
      remove(targetRef).catch(() => {});
    } else {
      set(targetRef, emoji).catch(() => {});
    }
  }

  function renderReactionsForRow(rowEl) {
    const key = rowEl.getAttribute("data-msg-key");
    if (!key) return;
    let bar = rowEl.querySelector(".gw-msg-reactions-row");
    const data = reactsMap[key];
    if (!data || typeof data !== "object") {
      if (bar) bar.remove();
      return;
    }
    const counts = {};
    const myUid = getMyUid();
    const myEmoji = myUid ? data[myUid] : null;
    Object.values(data).forEach((e) => {
      if (!e) return;
      counts[e] = (counts[e] || 0) + 1;
    });
    const entries = Object.entries(counts);
    if (!entries.length) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "gw-msg-reactions-row";
      rowEl.appendChild(bar);
    }
    bar.innerHTML = "";
    entries.forEach(([emo, cnt]) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `gw-react-pill${myEmoji === emo ? " is-mine" : ""}`;
      pill.innerText = cnt > 1 ? `${emo} ${cnt}` : emo;
      pill.addEventListener("click", () => toggleReaction(key, emo));
      bar.appendChild(pill);
    });
  }

  /* ==================== 3. IN-CHAT QUICK DUEL & SECRET SNAP CARDS ==================== */
  function decorateMessageRow(rowEl) {
    if (!rowEl || rowEl.dataset.gwSocialDecorated === "1") return;
    rowEl.dataset.gwSocialDecorated = "1";

    // Swipe right to reply + Double-tap for reactions
    let startX = 0, startY = 0, lastTap = 0;
    rowEl.addEventListener("touchstart", (ev) => {
      if (ev.touches && ev.touches[0]) {
        startX = ev.touches[0].clientX;
        startY = ev.touches[0].clientY;
      }
    }, { passive: true });

    rowEl.addEventListener("touchend", (ev) => {
      if (ev.changedTouches && ev.changedTouches[0]) {
        const dx = ev.changedTouches[0].clientX - startX;
        const dy = Math.abs(ev.changedTouches[0].clientY - startY);
        if (dx > 52 && dy < 36) {
          const bubble = rowEl.firstElementChild;
          const isMe = rowEl.classList.contains("items-end");
          const friend = getActiveFriend();
          setReply(isMe ? "You" : (friend ? friend.name : "Friend"), bubble ? bubble.innerText : "");
          return;
        }
        const now = Date.now();
        if (now - lastTap < 300) {
          openReactPopupAt(rowEl, ev.changedTouches[0].clientX, ev.changedTouches[0].clientY);
          lastTap = 0;
        } else {
          lastTap = now;
        }
      }
    }, { passive: true });

    rowEl.addEventListener("dblclick", (ev) => {
      openReactPopupAt(rowEl, ev.clientX, ev.clientY);
    });

    // Enhance special tokens inside bubble
    const bubble = rowEl.firstElementChild;
    if (!bubble) return;
    const txt = (bubble.textContent || "").trim();

    // Reply quote formatting: starts with "↩ Name: snippet\n"
    if (txt.startsWith("↩ ") && txt.includes("\n")) {
      const nlIdx = txt.indexOf("\n");
      const quoteLine = txt.slice(2, nlIdx);
      const bodyLine = txt.slice(nlIdx + 1);
      bubble.innerHTML = `<div class="gw-reply-quote-box">${esc(quoteLine)}</div><div>${esc(bodyLine)}</div>`;
    }

    // Quick Duel token: [GW_DUEL:id:type:starterName]
    const duelMatch = txt.match(/^\[GW_DUEL:([^:]+):([^:]+):([^\]]+)\]$/);
    if (duelMatch) {
      const [, duelId, duelType, starterName] = duelMatch;
      bubble.dataset.gwDuelId = duelId;
      bubble.dataset.gwDuelType = duelType;
      bubble.dataset.gwDuelStarter = starterName;
      renderDuelCard(bubble);
    }

    // Secret Snap token: [GW_SNAP:id:senderName]
    const snapMatch = txt.match(/^\[GW_SNAP:([^:]+):([^\]]+)\]$/);
    if (snapMatch) {
      const [, snapId, senderName] = snapMatch;
      renderSecretSnapCard(bubble, snapId, senderName);
    }

    renderReactionsForRow(rowEl);
  }

  function renderDuelCard(bubble) {
    const duelId = bubble.dataset.gwDuelId;
    const duelType = bubble.dataset.gwDuelType;
    const starterName = bubble.dataset.gwDuelStarter || "Player";
    if (!duelId) return;

    const d = duelsMap[duelId] || {};
    const myUid = getMyUid() || "local_me";
    const moves = d.moves || {};
    const uids = Object.keys(moves);
    const title = duelType === "coin" ? "🪙 Quick Coin Toss" : "✊✋✌️ Quick RPS Duel";
    const choices = duelType === "coin" ? ["Heads", "Tails"] : ["✊ Rock", "✋ Paper", "✌️ Scissors"];

    let statusHtml = "";
    if (uids.length >= 2) {
      const [u1, u2] = uids;
      const m1 = moves[u1];
      const m2 = moves[u2];
      let resText = "";
      if (duelType === "coin") {
        const flip = d.flip || ((parseInt(duelId.slice(-4), 36) % 2 === 0) ? "Heads" : "Tails");
        const w1 = m1.pick === flip;
        const w2 = m2.pick === flip;
        resText = `Result: <b>${esc(flip)}</b>! ` + (w1 && w2 ? "Both won!" : w1 ? `${esc(m1.name)} wins!` : w2 ? `${esc(m2.name)} wins!` : "No winner!");
      } else {
        if (m1.pick === m2.pick) resText = `Draw! Both picked ${esc(m1.pick)}`;
        else {
          const p1 = m1.pick, p2 = m2.pick;
          const p1Wins = (p1.includes("Rock") && p2.includes("Scissors")) || (p1.includes("Paper") && p2.includes("Rock")) || (p1.includes("Scissors") && p2.includes("Paper"));
          resText = `${esc(p1Wins ? m1.name : m2.name)} wins! (${esc(p1)} vs ${esc(p2)})`;
        }
      }
      statusHtml = `<div class="mt-2 text-[11px] font-extrabold text-emerald-300">${resText}</div>`;
    } else if (moves[myUid]) {
      statusHtml = `
        <div class="mt-2 text-[11px] text-sky-300 font-semibold">Locked: ${esc(moves[myUid].pick)} — waiting for friend...</div>
        <button type="button" class="gw-duel-bot-btn mt-1.5 w-full py-1.5 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[10px] font-extrabold cursor-pointer">⚡ Play vs Bot Now</button>
      `;
    } else {
      statusHtml = `<div class="gw-duel-choice-row">${choices.map(c => `<button type="button" class="gw-duel-choice-btn" data-pick="${esc(c)}">${esc(c)}</button>`).join("")}</div>`;
    }

    bubble.innerHTML = `
      <div class="gw-duel-card">
        <div class="text-xs font-extrabold text-white">${title}</div>
        <div class="text-[10px] text-slate-400">Started by ${esc(starterName)}</div>
        ${statusHtml}
      </div>
    `;

    bubble.querySelectorAll(".gw-duel-choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pick = btn.getAttribute("data-pick");
        const database = ensureDb();
        const chatId = getActiveChatId();
        if (!pick) return;
        duelsMap[duelId] = duelsMap[duelId] || {};
        duelsMap[duelId].moves = duelsMap[duelId].moves || {};
        duelsMap[duelId].moves[myUid] = { pick, name: getMyName() };
        renderDuelCard(bubble);
        if (database && chatId) {
          set(ref(database, `private_chats/duel_${chatId}/${duelId}/moves/${myUid}`), {
            pick, name: getMyName(), ts: serverTimestamp()
          }).catch(() => {});
        }
      });
    });

    const botBtn = bubble.querySelector(".gw-duel-bot-btn");
    if (botBtn) {
      botBtn.addEventListener("click", () => {
        const botPick = choices[Math.floor(Math.random() * choices.length)];
        const database = ensureDb();
        const chatId = getActiveChatId();
        duelsMap[duelId] = duelsMap[duelId] || {};
        duelsMap[duelId].moves = duelsMap[duelId].moves || {};
        duelsMap[duelId].moves["gw_bot"] = { pick: botPick, name: "Bot" };
        if (duelType === "coin" && !duelsMap[duelId].flip) {
          duelsMap[duelId].flip = Math.random() < 0.5 ? "Heads" : "Tails";
        }
        renderDuelCard(bubble);
        if (database && chatId) {
          set(ref(database, `private_chats/duel_${chatId}/${duelId}/moves/gw_bot`), {
            pick: botPick, name: "Bot", ts: serverTimestamp()
          }).catch(() => {});
        }
      });
    }
  }

  function startQuickDuel(type) {
    const friend = getActiveFriend();
    const chatId = getActiveChatId();
    if (!friend || !chatId) return toast("Open a friend chat first.");
    const duelId = "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const safeName = getMyName().replace(/[:\]]/g, " ").trim() || "Player";
    sendChatRaw(`[GW_DUEL:${duelId}:${type}:${safeName}]`);
  }

  function sendChatRaw(text) {
    const inp = document.getElementById("privateChatInput");
    const form = document.getElementById("privateChatForm");
    if (!inp || !form) return;
    inp.value = text;
    if (typeof window.sendPrivateMessage === "function") {
      window.sendPrivateMessage(new Event("submit", { cancelable: true }));
    } else {
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  }

  /* ==================== 4. 5-SECOND ONE-VIEW SECRET SNAP (P2P) ==================== */
  function renderSecretSnapCard(bubble, snapId, senderName) {
    const snap = incomingSnaps[snapId];
    const isViewed = snap && snap.viewed;
    const isMine = bubble.classList.contains("gw-my-chat-bubble") || (bubble.parentElement && bubble.parentElement.classList.contains("items-end"));
    if (isMine) {
      bubble.innerHTML = `<div class="gw-secret-snap-btn is-viewed">💣 Secret Snap sent (5s One-View)</div>`;
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `gw-secret-snap-btn${isViewed ? " is-viewed" : ""}`;
    btn.innerText = isViewed ? "💣 Opened (Self-Destructed)" : `💣 Secret Snap from ${senderName} (Tap: 5s)`;
    if (!isViewed) {
      btn.addEventListener("click", () => {
        const s = incomingSnaps[snapId];
        if (!s || !s.dataUrl) {
          toast("Secret Snap expired or sender disconnected.");
          btn.classList.add("is-viewed");
          btn.innerText = "💣 Expired";
          return;
        }
        openSecretSnapViewer(snapId, s.dataUrl, senderName);
        s.viewed = true;
        s.dataUrl = null;
        btn.classList.add("is-viewed");
        btn.innerText = "💣 Opened (Self-Destructed)";
      });
    }
    bubble.innerHTML = "";
    bubble.appendChild(btn);
  }

  function openSecretSnapViewer(snapId, dataUrl, senderName) {
    let ov = document.getElementById("gwSecretSnapViewer");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "gwSecretSnapViewer";
      ov.className = "fixed inset-0 z-[170] bg-black flex flex-col items-center justify-center p-4 select-none";
      document.body.appendChild(ov);
    }
    let left = 5;
    ov.innerHTML = `
      <div class="w-full max-w-md flex items-center justify-between text-white mb-3">
        <span class="text-xs font-extrabold">💣 Secret Snap • ${esc(senderName)}</span>
        <span id="gwSnapTimerBadge" class="px-3 py-1 rounded-full bg-rose-600 text-xs font-black">5s</span>
      </div>
      <img src="${dataUrl}" class="max-h-[75dvh] max-w-full rounded-2xl border border-white/20 shadow-2xl object-contain" alt="Secret Snap" />
      <p class="text-[11px] text-slate-400 mt-3">Self-destructs when timer ends • Never saved</p>
    `;
    ov.classList.remove("hidden");
    const timerEl = ov.querySelector("#gwSnapTimerBadge");
    const iv = setInterval(() => {
      left--;
      if (timerEl) timerEl.innerText = `${left}s`;
      if (left <= 0) {
        clearInterval(iv);
        ov.classList.add("hidden");
        ov.innerHTML = "";
      }
    }, 1000);
    ov.onclick = () => {
      clearInterval(iv);
      ov.classList.add("hidden");
      ov.innerHTML = "";
    };
  }

  async function sendSecretSnapP2P(dataUrl) {
    const database = ensureDb();
    const myUid = getMyUid();
    const friend = getActiveFriend();
    if (!database || !myUid || !friend || !friend.uid) {
      toast("Open a friend chat to send a Secret Snap.");
      return;
    }
    const snapId = "s" + Date.now().toString(36);
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    const dc = pc.createDataChannel("gw_snap");
    const sigRef = ref(database, `calls/${friend.uid}/snap_${snapId}`);
    const ansRef = ref(database, `calls/${myUid}/snap_${snapId}_ans`);

    dc.onopen = () => {
      // Send in 16KB chunks so WebRTC DataChannel never chokes
      const chunkSize = 16000;
      const total = Math.ceil(dataUrl.length / chunkSize);
      dc.send(JSON.stringify({ t: "meta", id: snapId, from: getMyName(), total }));
      for (let i = 0; i < total; i++) {
        dc.send(JSON.stringify({ t: "chunk", id: snapId, i, d: dataUrl.slice(i * chunkSize, (i + 1) * chunkSize) }));
      }
      dc.send(JSON.stringify({ t: "done", id: snapId }));
      sendChatRaw(`[GW_SNAP:${snapId}:${getMyName()}]`);
      setTimeout(() => {
        try { pc.close(); } catch (e) {}
        remove(sigRef).catch(() => {});
        remove(ansRef).catch(() => {});
      }, 4000);
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await new Promise((res) => {
        if (pc.iceGatheringState === "complete") return res();
        const t = setTimeout(res, 1800);
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); }
        };
      });
      await set(sigRef, {
        fromUid: myUid,
        toUid: friend.uid,
        state: "snap_offer",
        offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
        ts: serverTimestamp()
      });
      onDisconnect(sigRef).remove().catch(() => {});

      const unsub = onValue(ansRef, async (snap) => {
        if (!snap.exists()) return;
        const v = snap.val();
        if (v && v.answer) {
          unsub();
          try { await pc.setRemoteDescription(v.answer); } catch (e) {}
        }
      });
      setTimeout(() => {
        remove(sigRef).catch(() => {});
        remove(ansRef).catch(() => {});
      }, 20000);
      toast("💣 Sending Secret Snap (P2P)...");
    } catch (e) {
      toast("Could not send Secret Snap.");
    }
  }

  function listenIncomingSnaps() {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid || unsubSnapSignal) return;
    unsubSnapSignal = onValue(ref(database, `calls/${myUid}`), (snap) => {
      if (!snap.exists()) return;
      snap.forEach((c) => {
        const key = c.key;
        const val = c.val();
        if (!key.startsWith("snap_") || !val || val.state !== "snap_offer" || !val.offer) return;
        const snapId = key.replace("snap_", "");
        if (incomingSnaps[snapId]) return;
        incomingSnaps[snapId] = { chunks: [], total: 0, dataUrl: null, viewed: false };

        (async () => {
          try {
            const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
            pc.ondatachannel = (ev) => {
              const ch = ev.channel;
              ch.onmessage = (m) => {
                try {
                  const pkt = JSON.parse(m.data);
                  const entry = incomingSnaps[pkt.id];
                  if (!entry) return;
                  if (pkt.t === "meta") entry.total = pkt.total;
                  else if (pkt.t === "chunk") entry.chunks[pkt.i] = pkt.d;
                  else if (pkt.t === "done") {
                    entry.dataUrl = entry.chunks.join("");
                    entry.chunks = [];
                  }
                } catch (err) {}
              };
            };
            await pc.setRemoteDescription(val.offer);
            const ans = await pc.createAnswer();
            await pc.setLocalDescription(ans);
            await new Promise((res) => {
              if (pc.iceGatheringState === "complete") return res();
              const t = setTimeout(res, 1500);
              pc.onicegatheringstatechange = () => {
                if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); }
              };
            });
            await set(ref(database, `calls/${val.fromUid}/snap_${snapId}_ans`), {
              fromUid: myUid,
              toUid: val.fromUid,
              state: "snap_ans",
              answer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }
            });
            remove(ref(database, `calls/${myUid}/${key}`)).catch(() => {});
          } catch (e) {}
        })();
      });
    });
  }

  function triggerSecretSnapPicker() {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.capture = "user";
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 640;
          const scale = Math.min(1, maxW / img.width);
          const c = document.createElement("canvas");
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          const dataUrl = c.toDataURL("image/jpeg", 0.72);
          sendSecretSnapP2P(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(f);
    };
    inp.click();
  }

  /* ==================== 5. VOICE-TO-TEXT SMART TYPING ==================== */
  function toggleVoiceToText(btn) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return toast("Voice-to-Text is not supported on this browser.");
    if (isListening && speechRec) {
      try { speechRec.stop(); } catch (e) {}
      isListening = false;
      btn.classList.remove("gw-mic-listening");
      return;
    }
    speechRec = new SR();
    speechRec.lang = "en-IN";
    speechRec.interimResults = false;
    speechRec.maxAlternatives = 1;
    isListening = true;
    btn.classList.add("gw-mic-listening");

    speechRec.onresult = (ev) => {
      const text = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : "";
      const inp = document.getElementById("privateChatInput");
      if (inp && text) {
        inp.value = (inp.value ? inp.value + " " : "") + text;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    };
    speechRec.onerror = () => {
      isListening = false;
      btn.classList.remove("gw-mic-listening");
    };
    speechRec.onend = () => {
      isListening = false;
      btn.classList.remove("gw-mic-listening");
    };
    try { speechRec.start(); } catch (e) {
      isListening = false;
      btn.classList.remove("gw-mic-listening");
    }
  }

  /* ==================== 6. CHAT WALLPAPER & THEMES ==================== */
  function applyChatAppearance() {
    const box = document.getElementById("privateChatMessages");
    if (!box) return;
    box.classList.remove("gw-theme-royal_gold", "gw-theme-cyber_neon", "gw-theme-sakura_rose", "gw-theme-emerald_matrix", "gw-chat-has-wallpaper");
    box.style.backgroundImage = "";

    const theme = localStorage.getItem("gw_chat_theme") || "default";
    if (theme && theme !== "default") {
      box.classList.add(`gw-theme-${theme}`);
    }
    const chatId = getActiveChatId() || "global";
    const wp = localStorage.getItem(`gw_chat_wp_${chatId}`) || localStorage.getItem("gw_chat_wp_global") || "";
    if (wp) {
      box.classList.add("gw-chat-has-wallpaper");
      box.style.backgroundImage = `linear-gradient(rgba(6,9,18,0.68), rgba(6,9,18,0.72)), url("${wp}")`;
    }
  }
  window.gwApplyChatAppearance = applyChatAppearance;

  function pickCustomWallpaper() {
    const chatId = getActiveChatId() || "global";
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 720;
          const scale = Math.min(1, maxW / img.width);
          const c = document.createElement("canvas");
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          try {
            localStorage.setItem(`gw_chat_wp_${chatId}`, c.toDataURL("image/jpeg", 0.72));
            applyChatAppearance();
            toast("Chat wallpaper saved on your device.");
          } catch (e) {
            toast("Image too large for local storage.");
          }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(f);
    };
    inp.click();
  }

  /* ==================== 7. LIVE MOOD NOTE ==================== */
  function renderMoodPill() {
    const hdr = document.getElementById("privateChatHeader");
    if (!hdr || !hdr.parentElement) return;
    let pill = document.getElementById("gwMyMoodPill");
    const mood = localStorage.getItem("gw_my_mood") || "";
    if (!mood) {
      if (pill) pill.remove();
      return;
    }
    if (!pill) {
      pill = document.createElement("span");
      pill.id = "gwMyMoodPill";
      pill.className = "gw-mood-pill ml-1.5";
      hdr.parentElement.appendChild(pill);
    }
    pill.innerText = mood;
  }

  function promptMoodNote() {
    const cur = localStorage.getItem("gw_my_mood") || "🎮 Ready to Play";
    const presets = ["🎮 Ready to Play", "🎧 Vibing", "🔥 On Fire", "💬 Down to Chat", "Clear Mood"];
    let m = document.getElementById("gwMoodModal");
    if (!m) {
      m = document.createElement("div");
      m.id = "gwMoodModal";
      m.className = "fixed inset-0 z-[130] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4";
      document.body.appendChild(m);
    }
    m.innerHTML = `
      <div class="w-full max-w-xs rounded-2xl bg-[#0b1120] border border-slate-700 p-4 space-y-3 shadow-2xl">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-extrabold text-white">Live Mood Note</h3>
          <button type="button" id="gwMoodClose" class="text-slate-400 hover:text-white text-sm font-bold cursor-pointer">✕</button>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${presets.map(p => `<button type="button" class="gw-mood-pre px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-slate-800 hover:bg-indigo-600 text-slate-200 cursor-pointer" data-val="${esc(p)}">${esc(p)}</button>`).join("")}
        </div>
        <div class="flex gap-2">
          <input id="gwMoodCustomInp" type="text" maxlength="28" value="${esc(cur)}" class="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white" placeholder="Custom mood..." />
          <button type="button" id="gwMoodSaveBtn" class="px-3 py-1.5 rounded-xl bg-sky-600 text-white text-xs font-extrabold cursor-pointer">Save</button>
        </div>
      </div>
    `;
    m.classList.remove("hidden");
    m.onclick = (ev) => { if (ev.target === m) m.classList.add("hidden"); };
    m.querySelector("#gwMoodClose").onclick = () => m.classList.add("hidden");
    m.querySelectorAll(".gw-mood-pre").forEach(b => {
      b.onclick = () => {
        const v = b.getAttribute("data-val");
        if (v === "Clear Mood") localStorage.removeItem("gw_my_mood");
        else localStorage.setItem("gw_my_mood", v);
        renderMoodPill();
        m.classList.add("hidden");
        toast("Mood updated.");
      };
    });
    m.querySelector("#gwMoodSaveBtn").onclick = () => {
      const v = m.querySelector("#gwMoodCustomInp").value.trim();
      if (v) localStorage.setItem("gw_my_mood", v);
      else localStorage.removeItem("gw_my_mood");
      renderMoodPill();
      m.classList.add("hidden");
      toast("Mood updated.");
    };
  }

  /* ==================== 8. CHEAT CODES & ADMIN PANEL MANAGER ==================== */
  function playCheatFx(fxType) {
    let canvas = document.getElementById("gwCheatFxCanvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "gwCheatFxCanvas";
      document.body.appendChild(canvas);
    }
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    canvas.classList.remove("hidden");
    const ctx = canvas.getContext("2d");
    const particles = [];
    const count = 55;
    for (let i = 0; i < count; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * -canvas.height * 0.5,
        vy: 3 + Math.random() * 5,
        vx: (Math.random() - 0.5) * 2,
        char: fxType === "matrix" ? String.fromCharCode(0x30A0 + Math.random() * 96)
          : fxType === "hearts" ? "❤️"
          : fxType === "gold" ? "🪙"
          : ["🎉", "✨", "🔥", "🎮"][i % 4],
        color: fxType === "matrix" ? "#34d399" : fxType === "gold" ? "#fbbf24" : "#38bdf8"
      });
    }
    let frames = 0;
    function tick() {
      frames++;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.font = "bold 18px sans-serif";
      particles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        ctx.fillStyle = p.color;
        ctx.fillText(p.char, p.x, p.y);
      });
      if (frames < 130) requestAnimationFrame(tick);
      else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.classList.add("hidden");
      }
    }
    requestAnimationFrame(tick);
  }

  function loadCheatCodes() {
    const database = ensureDb();
    if (!database) return;
    onValue(ref(database, "admin_settings/cheat_codes"), (snap) => {
      if (snap.exists() && snap.val()) {
        cheatCodesMap = snap.val();
      } else {
        cheatCodesMap = { ...DEFAULT_CHEAT_CODES };
      }
    });
  }

  function injectAdminCheatCodesTab() {
    const adsTab = document.getElementById("admin-tab-ads");
    if (!adsTab || !adsTab.parentElement || document.getElementById("admin-tab-cheats")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "admin-tab-cheats";
    btn.className = "px-3 py-2 rounded-xl text-xs font-bold bg-slate-800/90 text-slate-300 hover:text-white shrink-0 transition cursor-pointer";
    btn.innerText = "Cheat Codes";
    btn.addEventListener("click", openAdminCheatCodesModal);
    adsTab.parentElement.appendChild(btn);
  }

  function openAdminCheatCodesModal() {
    let m = document.getElementById("gwAdminCheatsModal");
    if (!m) {
      m = document.createElement("div");
      m.id = "gwAdminCheatsModal";
      m.className = "fixed inset-0 z-[140] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4";
      document.body.appendChild(m);
    }
    const rowsHtml = Object.entries(cheatCodesMap || {}).map(([code, cfg]) => `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800">
        <div>
          <div class="text-xs font-extrabold text-sky-300">${esc(code)}</div>
          <div class="text-[10px] text-slate-400">Effect: ${esc(cfg.fx || "confetti")} • ${esc(cfg.label || "")}</div>
        </div>
        <button type="button" data-del-code="${esc(code)}" class="px-2.5 py-1 rounded-lg bg-rose-600/20 text-rose-300 text-[10px] font-bold cursor-pointer">Delete</button>
      </div>
    `).join("");

    m.innerHTML = `
      <div class="w-full max-w-md rounded-2xl bg-[#0b1120] border border-slate-700 p-4 space-y-3 shadow-2xl">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-extrabold text-white">Secret Cheat Codes Manager</h3>
          <button type="button" id="gwAdminCheatsClose" class="text-slate-400 hover:text-white font-bold cursor-pointer">✕</button>
        </div>
        <div class="space-y-2 max-h-56 overflow-y-auto">${rowsHtml || '<p class="text-xs text-slate-400">No cheat codes configured.</p>'}</div>
        <div class="pt-2 border-t border-slate-800 space-y-2">
          <div class="grid grid-cols-2 gap-2">
            <input id="gwNewCheatCode" type="text" placeholder="/spark" class="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white" />
            <select id="gwNewCheatFx" class="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white">
              <option value="confetti">Party Confetti</option>
              <option value="matrix">Matrix Rain</option>
              <option value="gold">Golden Coins</option>
              <option value="hearts">Floating Hearts</option>
            </select>
          </div>
          <button type="button" id="gwAddCheatBtn" class="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold cursor-pointer">Add / Update Cheat Code</button>
        </div>
      </div>
    `;
    m.classList.remove("hidden");
    m.onclick = (ev) => { if (ev.target === m) m.classList.add("hidden"); };
    m.querySelector("#gwAdminCheatsClose").onclick = () => m.classList.add("hidden");
    m.querySelectorAll("[data-del-code]").forEach((b) => {
      b.onclick = async () => {
        const code = b.getAttribute("data-del-code");
        const next = { ...cheatCodesMap };
        delete next[code];
        const database = ensureDb();
        if (database) {
          try {
            await set(ref(database, "admin_settings/cheat_codes"), next);
            cheatCodesMap = next;
            openAdminCheatCodesModal();
            toast("Cheat code removed.");
          } catch (e) { toast("Admin permission required."); }
        }
      };
    });
    m.querySelector("#gwAddCheatBtn").onclick = async () => {
      let code = m.querySelector("#gwNewCheatCode").value.trim().toLowerCase();
      const fx = m.querySelector("#gwNewCheatFx").value;
      if (!code) return;
      if (!code.startsWith("/")) code = "/" + code;
      const next = { ...cheatCodesMap, [code]: { fx, label: fx.toUpperCase(), enabled: true } };
      const database = ensureDb();
      if (database) {
        try {
          await set(ref(database, "admin_settings/cheat_codes"), next);
          cheatCodesMap = next;
          openAdminCheatCodesModal();
          toast(`Saved ${code}!`);
        } catch (e) { toast("Admin permission required."); }
      }
    };
  }

  /* ==================== 8B. LIVE ADMIN BAN & UNBAN CENTER ==================== */
  let adminBansState = { banned: {}, devices: {}, mutes: {} };
  let adminBanListenersBound = false;

  function renderUnifiedAdminBans() {
    const box = document.getElementById("gwAdminLiveBanCenter");
    if (!box) return;
    const now = Date.now();
    const rows = [];

    Object.entries(adminBansState.banned || {}).forEach(([k, v]) => {
      if (!v) return;
      const uid = v.uid || k;
      const until = Number(v.banUntil || 0);
      const isPerm = until > now + 365 * 24 * 60 * 60 * 1000;
      if (until && until <= now) return;
      rows.push({
        kind: isPerm ? "PERMANENT" : "TEMP 7D",
        uid,
        devId: "",
        name: v.name || uid,
        reason: v.reason || "Banned",
        path: `banned_users/${k}`,
        ts: Number(v.bannedAt || 0)
      });
    });

    Object.entries(adminBansState.devices || {}).forEach(([k, v]) => {
      if (!v) return;
      const devId = v.deviceId || k;
      rows.push({
        kind: "PERMANENT",
        uid: v.uid || "",
        devId,
        name: v.name || devId,
        reason: v.reason || "Device Banned",
        path: `device_bans/${k}`,
        ts: Number(v.ts || 0)
      });
    });

    Object.entries(adminBansState.mutes || {}).forEach(([k, v]) => {
      if (!v) return;
      const until = Number(v.mutedUntil || 0);
      if (until && until <= now) return;
      rows.push({
        kind: "TEMP MUTE",
        uid: v.uid || k,
        devId: "",
        name: v.name || k,
        reason: v.reason || "24h Chat Mute",
        path: `chat_mutes/${k}`,
        ts: Number(v.ts || 0)
      });
    });

    rows.sort((a, b) => b.ts - a.ts);

    const players = Array.isArray(window.gwLatestOnlinePlayersList) ? window.gwLatestOnlinePlayersList : [];
    const listEl = box.querySelector("#gwAdminUnifiedBanList");
    const countEl = box.querySelector("#gwAdminUnifiedBanCount");
    const selEl = box.querySelector("#gwAdminQuickBanSelect");

    if (countEl) countEl.textContent = `${rows.length} Active`;
    if (selEl) {
      const curVal = selEl.value;
      selEl.innerHTML = `<option value="">Select online player...</option>` + players
        .filter((p) => p && p.uid && p.uid !== getMyUid())
        .map((p) => `<option value="${esc(p.uid)}" data-name="${esc(p.name || "Player")}">${esc(p.name || "Player")} (${esc(String(p.uid).slice(0, 8))})</option>`)
        .join("");
      if (curVal) selEl.value = curVal;
    }

    if (!listEl) return;
    if (!rows.length) {
      listEl.innerHTML = `<div class="text-[11px] text-slate-400 py-2">No active temporary or permanent bans right now.</div>`;
      return;
    }

    listEl.innerHTML = rows.map((r, idx) => `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/90 border ${r.kind === "PERMANENT" ? "border-rose-500/45" : "border-amber-500/35"}">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-black ${r.kind === "PERMANENT" ? "bg-rose-600 text-white" : "bg-amber-500 text-slate-950"}">${r.kind}</span>
            <span class="text-xs font-extrabold text-white truncate">${esc(r.name)}</span>
          </div>
          <div class="text-[10px] text-slate-400 truncate mt-0.5">${esc(r.reason)} • ID: ${esc(r.uid || r.devId)}</div>
        </div>
        <button type="button" data-unban-idx="${idx}" class="gw-quick-unban-btn shrink-0 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold cursor-pointer">Unban Now</button>
      </div>
    `).join("");

    listEl.querySelectorAll(".gw-quick-unban-btn").forEach((btn) => {
      btn.onclick = async () => {
        const r = rows[Number(btn.getAttribute("data-unban-idx"))];
        if (!r) return;
        const database = ensureDb();
        if (!database) return;
        try {
          await remove(ref(database, r.path));
          if (r.uid) {
            await remove(ref(database, `banned_users/${r.uid}`)).catch(() => {});
            await remove(ref(database, `chat_mutes/${r.uid}`)).catch(() => {});
          }
          if (r.devId) {
            await remove(ref(database, `device_bans/${r.devId}`)).catch(() => {});
          }
          toast(`Unbanned ${r.name}!`);
          refreshAdminBansNow();
        } catch (e) {
          toast("Admin permission required to unban.");
        }
      };
    });
  }

  async function refreshAdminBansNow() {
    const database = ensureDb();
    if (!database) return;
    try {
      const [bSnap, dSnap, mSnap] = await Promise.all([
        get(ref(database, "banned_users")).catch(() => null),
        get(ref(database, "device_bans")).catch(() => null),
        get(ref(database, "chat_mutes")).catch(() => null)
      ]);
      adminBansState.banned = (bSnap && bSnap.exists()) ? bSnap.val() : {};
      adminBansState.devices = (dSnap && dSnap.exists()) ? dSnap.val() : {};
      adminBansState.mutes = (mSnap && mSnap.exists()) ? mSnap.val() : {};
      renderUnifiedAdminBans();
    } catch (e) {}
  }

  function injectAdminLiveBanCenter() {
    const banHost = document.getElementById("adminBannedPlayersList");
    if (!banHost) return;
    const parent = banHost.parentElement;
    if (!parent) return;

    if (!document.getElementById("gwAdminLiveBanCenter")) {
      const wrap = document.createElement("div");
      wrap.id = "gwAdminLiveBanCenter";
      wrap.className = "p-3 rounded-2xl bg-slate-900/95 border border-rose-500/35 space-y-2.5 mb-3";
      wrap.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-extrabold text-white">Live Bans (Temp &amp; Permanent)</span>
          <div class="flex items-center gap-1.5">
            <span id="gwAdminUnifiedBanCount" class="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-bold">0 Active</span>
            <button type="button" id="gwAdminRefreshBansBtn" class="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 text-[10px] font-bold cursor-pointer">Refresh</button>
          </div>
        </div>
        <div class="space-y-1.5 p-2 rounded-xl bg-slate-950/80 border border-slate-800">
          <div class="flex gap-1.5">
            <select id="gwAdminQuickBanSelect" class="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-[11px] text-white"></select>
          </div>
          <div class="flex gap-1.5">
            <input id="gwAdminQuickBanUid" type="text" placeholder="Or paste Player UID / Device ID..." class="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-white" />
            <button type="button" id="gwAdminQuickTempBanBtn" class="px-2.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 text-[10.5px] font-extrabold cursor-pointer shrink-0">Temp Ban 7d</button>
            <button type="button" id="gwAdminQuickPermBanBtn" class="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-[10.5px] font-extrabold cursor-pointer shrink-0">Perm Ban</button>
          </div>
        </div>
        <div id="gwAdminUnifiedBanList" class="space-y-2 max-h-60 overflow-y-auto"></div>
      `;
      parent.insertBefore(wrap, banHost);

      wrap.querySelector("#gwAdminRefreshBansBtn").onclick = refreshAdminBansNow;

      const doBan = async (isPerm) => {
        const database = ensureDb();
        if (!database) return;
        const sel = wrap.querySelector("#gwAdminQuickBanSelect");
        const inp = wrap.querySelector("#gwAdminQuickBanUid");
        const selOpt = sel && sel.selectedOptions && sel.selectedOptions[0];
        const targetUid = (inp && inp.value.trim()) || (sel ? sel.value.trim() : "");
        const targetName = (selOpt && selOpt.dataset && selOpt.dataset.name) || "Player";
        if (!targetUid) return toast("Select a player or enter UID.");
        const now = Date.now();
        try {
          if (isPerm) {
            await set(ref(database, `banned_users/${targetUid}`), {
              uid: targetUid,
              name: targetName,
              bannedAt: now,
              banUntil: now + 100 * 365 * 24 * 60 * 60 * 1000,
              totalReports: 99,
              reason: "Permanently Banned by Admin"
            });
            await set(ref(database, `device_bans/${targetUid}`), {
              deviceId: targetUid,
              uid: targetUid,
              name: targetName,
              reason: "Permanently Banned by Admin",
              ts: now
            }).catch(() => {});
            toast(`Permanently banned ${targetName}`);
          } else {
            await set(ref(database, `banned_users/${targetUid}`), {
              uid: targetUid,
              name: targetName,
              bannedAt: now,
              banUntil: now + 7 * 24 * 60 * 60 * 1000,
              totalReports: 11,
              reason: "Temporary 7-Day Ban by Admin"
            });
            toast(`Temp banned ${targetName} (7 days)`);
          }
          if (inp) inp.value = "";
          refreshAdminBansNow();
        } catch (e) {
          toast("Admin permission required.");
        }
      };

      wrap.querySelector("#gwAdminQuickTempBanBtn").onclick = () => doBan(false);
      wrap.querySelector("#gwAdminQuickPermBanBtn").onclick = () => doBan(true);
    }

    const database = ensureDb();
    if (database && !adminBanListenersBound) {
      adminBanListenersBound = true;
      onValue(ref(database, "banned_users"), (s) => {
        adminBansState.banned = s.exists() ? s.val() : {};
        renderUnifiedAdminBans();
      }, () => {});
      onValue(ref(database, "device_bans"), (s) => {
        adminBansState.devices = s.exists() ? s.val() : {};
        renderUnifiedAdminBans();
      }, () => {});
      onValue(ref(database, "chat_mutes"), (s) => {
        adminBansState.mutes = s.exists() ? s.val() : {};
        renderUnifiedAdminBans();
      }, () => {});
    }
    refreshAdminBansNow();
  }

  /* ==================== 9. CHAT EXTRAS MENU & HOOKS ==================== */
  function injectChatExtrasButtons() {
    const form = document.getElementById("privateChatForm");
    const sendBtn = document.getElementById("privateChatSendBtn");
    if (form && sendBtn && !document.getElementById("gwVoiceTypeBtn")) {
      const micBtn = document.createElement("button");
      micBtn.type = "button";
      micBtn.id = "gwVoiceTypeBtn";
      micBtn.title = "Voice to Text";
      micBtn.className = "w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer transition";
      micBtn.innerHTML = `<span class="gw-ico gw-ico-sm" aria-hidden="true">mic</span>`;
      micBtn.addEventListener("pointerdown", (e) => e.preventDefault());
      micBtn.addEventListener("click", () => toggleVoiceToText(micBtn));
      form.insertBefore(micBtn, sendBtn);
    }

    const menu = document.getElementById("chatThreadThreeDotMenu");
    if (menu && !document.getElementById("gwChatExtrasMenuDivider")) {
      const div = document.createElement("div");
      div.id = "gwChatExtrasMenuDivider";
      div.className = "border-t border-slate-800 my-1 pt-1 space-y-1";
      const items = [
        { label: "Quick Coin Toss", icon: "toll", fn: () => startQuickDuel("coin") },
        { label: "Quick RPS Duel", icon: "sports_kabaddi", fn: () => startQuickDuel("rps") },
        { label: "5s Secret Snap", icon: "bomb", fn: triggerSecretSnapPicker },
        { label: "Chat Wallpaper", icon: "wallpaper", fn: pickCustomWallpaper },
        { label: "Set Mood Note", icon: "mood", fn: promptMoodNote }
      ];
      items.forEach((it) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "w-full text-left px-3 py-1.5 rounded-xl text-[11px] font-bold text-slate-200 hover:bg-white/10 flex items-center gap-2 cursor-pointer";
        b.innerHTML = `<span class="gw-ico gw-ico-sm text-sky-300" aria-hidden="true">${it.icon}</span> ${it.label}`;
        b.addEventListener("click", () => {
          if (typeof window.closeChatThreadThreeDotMenu === "function") window.closeChatThreadThreeDotMenu();
          it.fn();
        });
        div.appendChild(b);
      });
      menu.appendChild(div);
    }
  }

  function syncChatSubscriptions() {
    const database = ensureDb();
    const chatId = getActiveChatId();
    if (!database || !chatId) return;
    if (activeReactChatId === chatId) return;
    activeReactChatId = chatId;

    if (typeof unsubReacts === "function") { try { unsubReacts(); } catch (e) {} }
    if (typeof unsubDuels === "function") { try { unsubDuels(); } catch (e) {} }
    reactsMap = {};
    duelsMap = {};

    unsubReacts = onValue(ref(database, `private_chats/react_${chatId}`), (snap) => {
      reactsMap = snap.exists() ? snap.val() : {};
      document.querySelectorAll("#privateChatMessagesInner [data-msg-key]").forEach(renderReactionsForRow);
    });

    unsubDuels = onValue(ref(database, `private_chats/duel_${chatId}`), (snap) => {
      duelsMap = snap.exists() ? snap.val() : {};
      document.querySelectorAll("#privateChatMessagesInner [data-gw-duel-id]").forEach(renderDuelCard);
    });

    const inner = document.getElementById("privateChatMessagesInner");
    if (inner) {
      inner.querySelectorAll("[data-msg-key], [data-gw-optimistic='1']").forEach(decorateMessageRow);
    }
    applyChatAppearance();
    renderMoodPill();
  }

  function wrapSendPrivateMessage() {
    if (typeof window.sendPrivateMessage === "function" && !window.sendPrivateMessage.__gwSocialWrapped) {
      const origSend = window.sendPrivateMessage;
      const wrappedSend = function (e) {
        const inp = document.getElementById("privateChatInput");
        if (inp) {
          const val = inp.value.trim();
          const low = val.toLowerCase();
          if (cheatCodesMap[low] && cheatCodesMap[low].enabled !== false) {
            if (e && e.preventDefault) e.preventDefault();
            inp.value = "";
            playCheatFx(cheatCodesMap[low].fx || "confetti");
            toast(`✨ Cheat Code Activated: ${low}`);
            return;
          }
          if (activeReply && val && !val.startsWith("[GW_DUEL:") && !val.startsWith("[GW_SNAP:")) {
            inp.value = `↩ ${activeReply.sender}: ${activeReply.snippet}\n${val}`;
            clearReply();
          }
        }
        return origSend.apply(this, arguments);
      };
      wrappedSend.__gwSocialWrapped = true;
      window.sendPrivateMessage = wrappedSend;
    }
  }

  function bindHooks() {
    if (boundChat) return;
    const form = document.getElementById("privateChatForm");
    const box = document.getElementById("privateChatMessages");
    if (!form || !box) return;
    boundChat = true;

    injectChatExtrasButtons();
    injectAdminCheatCodesTab();
      injectAdminLiveBanCenter();
    ensureReplyBar();

    wrapSendPrivateMessage();

    // Observe message additions
    const obs = new MutationObserver(() => {
      const inner = document.getElementById("privateChatMessagesInner");
      if (inner) {
        inner.querySelectorAll("[data-msg-key], [data-gw-optimistic='1']").forEach(decorateMessageRow);
      }
      syncChatSubscriptions();
    });
    obs.observe(box, { childList: true, subtree: true });
  }

  function boot() {
    bindHooks();
    loadCheatCodes();
    listenIncomingSnaps();
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      bindHooks();
      wrapSendPrivateMessage();
      injectAdminCheatCodesTab();
      injectAdminLiveBanCenter();
      listenIncomingSnaps();
      syncChatSubscriptions();
      if (tries > 24 && boundChat && ensureDb()) clearInterval(iv);
    }, 600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
