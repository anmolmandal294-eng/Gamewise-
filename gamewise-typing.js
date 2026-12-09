/* ============================================================================
 * GameWise Live Typing Indicator Module  v104.0.0
 * ----------------------------------------------------------------------------
 * Standalone modular typing bubble for 1-on-1 Private Chat.
 * - Zero changes to app.js or styles.css.
 * - Uses isolated RTDB path: private_chats/typing_<chatId>/<uid>
 *   (already permitted by existing database.rules.json, never mixed into messages).
 * - Throttled writes (max 1 write / 2.2s), auto-expire (3.2s idle / 6.5s stale),
 *   and onDisconnect().remove() so no stale typing state ever lingers.
 * ========================================================================== */

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, set, remove, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

(function () {
  if (window.__gwTypingLoaded) return;
  window.__gwTypingLoaded = true;

  const WRITE_THROTTLE_MS = 2200;
  const IDLE_STOP_MS = 3200;
  const STALE_HIDE_MS = 6500;

  let db = null;
  let activeChatId = null;
  let activeFriendUid = null;
  let unsubFriendTyping = null;
  let myTypingRef = null;
  let disconnectHookedChat = null;
  let lastWriteAt = 0;
  let idleTimer = null;
  let staleTimer = null;
  let isFriendTyping = false;
  let savedSubText = null;
  let savedSubClass = null;
  let msgObserver = null;
  let uiBound = false;

  function ensureDb() {
    if (db) return db;
    try {
      if (getApps().length > 0) {
        db = getDatabase(getApp());
      }
    } catch (e) {}
    return db;
  }

  function getMyUid() {
    try {
      if (window.GameWiseCallHost && typeof window.GameWiseCallHost.getMyUid === "function") {
        return window.GameWiseCallHost.getMyUid() || null;
      }
    } catch (e) {}
    return null;
  }

  function getActiveFriend() {
    try {
      if (window.GameWiseCallHost && typeof window.GameWiseCallHost.getActiveFriend === "function") {
        return window.GameWiseCallHost.getActiveFriend() || null;
      }
    } catch (e) {}
    return null;
  }

  function getActiveChatId() {
    return window.__gwActiveChatId || null;
  }

  function injectStyles() {
    if (document.getElementById("gwTypingStyles")) return;
    const st = document.createElement("style");
    st.id = "gwTypingStyles";
    st.textContent = `
      .gw-typing-row {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        margin-top: 6px;
        animation: gwTypingFadeIn 0.18s cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .gw-typing-row.hidden {
        display: none !important;
      }
      .gw-typing-bubble {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 10px 14px;
        border-radius: 16px;
        border-bottom-left-radius: 4px;
        background: rgba(255, 255, 255, 0.10);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
        backdrop-filter: blur(8px);
      }
      .gw-typing-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background: #94a3b8;
        animation: gwTypingBounce 1.15s infinite ease-in-out;
        will-change: transform, opacity;
      }
      .gw-typing-dot:nth-child(2) { animation-delay: 0.16s; }
      .gw-typing-dot:nth-child(3) { animation-delay: 0.32s; }
      @keyframes gwTypingBounce {
        0%, 60%, 100% {
          transform: translateY(0);
          opacity: 0.45;
        }
        30% {
          transform: translateY(-4px);
          opacity: 1;
        }
      }
      @keyframes gwTypingFadeIn {
        0% { opacity: 0; transform: translateY(8px) scale(0.95); }
        100% { opacity: 1; transform: translateY(0) scale(1); }
      }
      html.light-theme .gw-typing-bubble {
        background: rgba(255, 255, 255, 0.92);
        border-color: rgba(15, 23, 42, 0.10);
        box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08);
      }
      html.light-theme .gw-typing-dot {
        background: #64748b;
      }
    `;
    document.head.appendChild(st);
  }

  function ensureTypingBubbleEl() {
    const box = document.getElementById("privateChatMessages");
    if (!box) return null;
    let row = document.getElementById("gwTypingBubbleRow");
    if (!row) {
      row = document.createElement("div");
      row.id = "gwTypingBubbleRow";
      row.className = "gw-typing-row hidden";
      row.setAttribute("aria-live", "polite");
      row.innerHTML = `
        <div class="gw-typing-bubble" title="Typing...">
          <span class="gw-typing-dot"></span>
          <span class="gw-typing-dot"></span>
          <span class="gw-typing-dot"></span>
        </div>
      `;
    }
    if (row.parentNode !== box || box.lastElementChild !== row) {
      box.appendChild(row);
    }
    return row;
  }

  function setTypingUIVisible(show) {
    isFriendTyping = Boolean(show);
    const row = ensureTypingBubbleEl();
    const box = document.getElementById("privateChatMessages");
    const subEl = document.getElementById("privateChatSub");

    if (row) {
      row.classList.toggle("hidden", !show);
      if (show && box) {
        const distFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
        if (distFromBottom < 160) {
          requestAnimationFrame(() => {
            box.scrollTop = box.scrollHeight;
          });
        }
      }
    }

    if (subEl) {
      if (show) {
        if (subEl.dataset.gwTypingActive !== "1") {
          savedSubText = subEl.innerText;
          savedSubClass = subEl.className;
          subEl.dataset.gwTypingActive = "1";
        }
        subEl.innerText = "typing...";
        subEl.className = "text-[10px] text-sky-400 font-bold truncate animate-pulse";
      } else if (subEl.dataset.gwTypingActive === "1") {
        delete subEl.dataset.gwTypingActive;
        if (savedSubText !== null) subEl.innerText = savedSubText;
        if (savedSubClass !== null) subEl.className = savedSubClass;
        savedSubText = null;
        savedSubClass = null;
      }
    }
  }

  function clearMyTyping() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastWriteAt = 0;
    if (myTypingRef) {
      const target = myTypingRef;
      remove(target).catch(() => {});
    }
  }

  function notifyTyping() {
    const database = ensureDb();
    const myUid = getMyUid();
    const chatId = getActiveChatId();
    const inp = document.getElementById("privateChatInput");
    if (!database || !myUid || !chatId || !inp || inp.disabled) return;

    const hasText = inp.value.trim().length > 0;
    if (!hasText) {
      clearMyTyping();
      return;
    }

    const pathRef = ref(database, `private_chats/typing_${chatId}/${myUid}`);
    myTypingRef = pathRef;

    if (disconnectHookedChat !== chatId) {
      disconnectHookedChat = chatId;
      try {
        onDisconnect(pathRef).remove().catch(() => {});
      } catch (e) {}
    }

    const now = Date.now();
    if (now - lastWriteAt >= WRITE_THROTTLE_MS) {
      lastWriteAt = now;
      set(pathRef, { active: true, ts: serverTimestamp() }).catch(() => {});
    }

    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      clearMyTyping();
    }, IDLE_STOP_MS);
  }

  function detachFriendListener() {
    if (staleTimer) {
      clearTimeout(staleTimer);
      staleTimer = null;
    }
    if (typeof unsubFriendTyping === "function") {
      try { unsubFriendTyping(); } catch (e) {}
    }
    unsubFriendTyping = null;
    setTypingUIVisible(false);
  }

  function syncActiveChatSubscription() {
    const database = ensureDb();
    const myUid = getMyUid();
    const friend = getActiveFriend();
    const chatId = getActiveChatId();
    const threadEl = document.getElementById("chatsThreadScreen");
    const isThreadOpen = Boolean(threadEl && !threadEl.classList.contains("hidden"));

    if (!database || !myUid || !friend || !friend.uid || !chatId || !isThreadOpen) {
      if (activeChatId !== null || activeFriendUid !== null) {
        clearMyTyping();
        detachFriendListener();
        activeChatId = null;
        activeFriendUid = null;
        disconnectHookedChat = null;
        myTypingRef = null;
      }
      return;
    }

    if (activeChatId === chatId && activeFriendUid === friend.uid && unsubFriendTyping) {
      ensureTypingBubbleEl();
      return;
    }

    clearMyTyping();
    detachFriendListener();
    activeChatId = chatId;
    activeFriendUid = friend.uid;
    disconnectHookedChat = null;
    myTypingRef = ref(database, `private_chats/typing_${chatId}/${myUid}`);
    ensureTypingBubbleEl();

    const friendTypingRef = ref(database, `private_chats/typing_${chatId}/${friend.uid}`);
    unsubFriendTyping = onValue(friendTypingRef, (snap) => {
      if (staleTimer) {
        clearTimeout(staleTimer);
        staleTimer = null;
      }
      const inp = document.getElementById("privateChatInput");
      if (inp && inp.disabled) {
        setTypingUIVisible(false);
        return;
      }
      if (!snap.exists()) {
        setTypingUIVisible(false);
        return;
      }
      const val = snap.val();
      if (!val || !val.active) {
        setTypingUIVisible(false);
        return;
      }
      const ts = Number(val.ts || 0);
      if (ts > 0 && Math.abs(Date.now() - ts) > STALE_HIDE_MS) {
        setTypingUIVisible(false);
        return;
      }
      setTypingUIVisible(true);
      staleTimer = setTimeout(() => {
        setTypingUIVisible(false);
      }, STALE_HIDE_MS);
    });
  }

  function bindUI() {
    if (uiBound) return;
    const inp = document.getElementById("privateChatInput");
    const form = document.getElementById("privateChatForm");
    const box = document.getElementById("privateChatMessages");
    if (!inp || !form || !box) return;

    uiBound = true;
    injectStyles();
    ensureTypingBubbleEl();

    inp.addEventListener("input", notifyTyping);
    inp.addEventListener("blur", clearMyTyping);
    form.addEventListener("submit", () => {
      clearMyTyping();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearMyTyping();
    });
    window.addEventListener("pagehide", clearMyTyping);

    if (!msgObserver && typeof MutationObserver !== "undefined") {
      msgObserver = new MutationObserver(() => {
        const row = ensureTypingBubbleEl();
        if (row && isFriendTyping) {
          row.classList.remove("hidden");
        }
      });
      msgObserver.observe(box, { childList: true });
    }

    const threadEl = document.getElementById("chatsThreadScreen");
    if (threadEl && typeof MutationObserver !== "undefined") {
      const threadObs = new MutationObserver(() => {
        setTimeout(syncActiveChatSubscription, 30);
      });
      threadObs.observe(threadEl, { attributes: true, attributeFilter: ["class"] });
    }

    if (typeof window.openPrivateChat === "function" && !window.openPrivateChat.__gwTypingWrapped) {
      const origOpen = window.openPrivateChat;
      const wrappedOpen = function (...args) {
        const res = origOpen.apply(this, args);
        setTimeout(syncActiveChatSubscription, 40);
        return res;
      };
      wrappedOpen.__gwTypingWrapped = true;
      window.openPrivateChat = wrappedOpen;
    }

    syncActiveChatSubscription();
  }

  function boot() {
    bindUI();
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      bindUI();
      if (typeof window.openPrivateChat === "function" && !window.openPrivateChat.__gwTypingWrapped) {
        const origOpen = window.openPrivateChat;
        const wrappedOpen = function (...args) {
          const res = origOpen.apply(this, args);
          setTimeout(syncActiveChatSubscription, 40);
          return res;
        };
        wrappedOpen.__gwTypingWrapped = true;
        window.openPrivateChat = wrappedOpen;
      }
      syncActiveChatSubscription();
      if (tries > 20 && uiBound && ensureDb()) {
        clearInterval(t);
      }
    }, 500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
