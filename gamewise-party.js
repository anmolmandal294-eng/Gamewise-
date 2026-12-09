/* ============================================================================
 * GameWise Party, Windowed Voice Room, Radio & Coin Shop  v116.0.0
 * ----------------------------------------------------------------------------
 * Standalone modular hub (accessible from Corner Menu & Chat Options):
 *  - Professional Windowed Voice Room with 6 Circular '+' Seats
 *  - Host System (Room Creator = Host): Rename Room, Lock/Unlock Seats,
 *    Control YouTube Watch & Grant/Revoke Guest Watch Permission
 *  - Watch Stage Frame: Opening Watch slides seats cleanly below the player
 *  - Room Chat & Floating Reactions over WebRTC P2P DataChannels (0% DB load)
 *  - Built-in Lo-Fi & Gaming Beats Radio (0% DB load)
 *  - Coin Shop synced with gw_coin_wallet_v1 & #headerCoinBalance
 * Zero cartoonish emojis, 100% English UI, zero changes to Home/Bottom Nav.
 * ========================================================================== */

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, set, get, remove, query, limitToLast, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

(function () {
  if (window.__gwPartyLoaded) return;
  window.__gwPartyLoaded = true;

  const WALLET_KEY = "gw_coin_wallet_v1";
  const SHOP_ITEMS = [
    { id: "theme_royal_gold", cat: "theme", val: "royal_gold", name: "Royal Gold Chat", price: 50, desc: "Warm golden gradient bubbles & backdrop" },
    { id: "theme_cyber_neon", cat: "theme", val: "cyber_neon", name: "Cyber Neon Chat", price: 75, desc: "Neon pink & cyan arcade chat look" },
    { id: "theme_sakura_rose", cat: "theme", val: "sakura_rose", name: "Sakura Rose Chat", price: 75, desc: "Soft rose & violet glass theme" },
    { id: "theme_emerald_matrix", cat: "theme", val: "emerald_matrix", name: "Emerald Matrix Chat", price: 100, desc: "Deep emerald cyber chat theme" },
    { id: "frame_fire", cat: "frame", val: "gw-frame-fire", name: "Fire Ring Frame", price: 80, desc: "Animated fiery avatar border" },
    { id: "frame_cyber", cat: "frame", val: "gw-frame-cyber", name: "Cyber Ring Frame", price: 100, desc: "Dual cyan-magenta glow ring" },
    { id: "frame_royal", cat: "frame", val: "gw-frame-royal", name: "Royal Crown Frame", price: 150, desc: "Golden prestige avatar ring" },
    { id: "frame_ice", cat: "frame", val: "gw-frame-ice", name: "Diamond Ice Frame", price: 120, desc: "Frosted liquid glass glow ring" },
    { id: "perk_boss_entry", cat: "perk", val: "boss_entry", name: "Boss Entry Banner", price: 120, desc: "Flashy arena entry banner in rooms" },
    { id: "perk_name_glow", cat: "perk", val: "name_glow", name: "Glowing Name", price: 100, desc: "Neon text glow on your name" }
  ];

  const SEAT_COUNT = 6;
  const ROOM_REACT_ICONS = [
    { icon: "favorite", color: "#f43f5e", label: "Like" },
    { icon: "local_fire_department", color: "#f97316", label: "Fire" },
    { icon: "thumb_up", color: "#38bdf8", label: "Nice" },
    { icon: "celebration", color: "#fbbf24", label: "Cheer" }
  ];

  let db = null;
  let activeTab = "radio";
  let partyRoomCode = null;
  let partyRoomTitle = localStorage.getItem("gw_party_room_title") || "Chill Lounge";
  let partyHostUid = null;
  let partyLockedSeats = {};
  let allowGuestWatch = false;
  let roomLocked = false;
  let roomPasswordHash = "";
  let pendingShareInvite = "";
  let shareObserverBound = false;
  let arcadePage = "games"; // "games" | "rooms"
  let liveRoomsCache = [];
  let liveRoomsLoading = false;
  let inlineOverlayMode = null; // null | "set_lock" | { type: "enter_pw", code: string, err?: string }
  let partyMembers = {};
  let partyLocalStream = null;
  let partyPeers = {};
  let partyChannels = {};
  let unsubPartyRoom = null;
  let isMuted = true;
  let speakerOn = false;
  let knownMemberUids = null;
  let mySeatIndex = -1;
  let activeWatchVideoId = "";
  let watchPanelOpen = false;
  let roomChatLog = [];

  // Lo-Fi Radio state
  let audioCtx = null;
  let radioTimer = null;
  let radioPlaying = false;
  let radioPreset = "lofi";
  let localAudioEl = null;

  function ensureDb() {
    if (db) return db;
    try { if (getApps().length > 0) db = getDatabase(getApp()); } catch (e) {}
    return db;
  }

  function getMyUid() {
    try { return (window.GameWiseCallHost && window.GameWiseCallHost.getMyUid()) || null; } catch (e) { return null; }
  }

  function getMyName() {
    try { return (window.GameWiseCallHost && window.GameWiseCallHost.myName()) || "Player"; } catch (e) { return "Player"; }
  }

  function isHost() {
    const uid = getMyUid();
    return Boolean(uid && partyHostUid && uid === partyHostUid);
  }

  function canControlWatch() {
    return isHost() || allowGuestWatch || !partyRoomCode;
  }

  function getMyAvatarUrl() {
    const el = document.getElementById("myProfileAvatar") || document.getElementById("headerProfileAvatar");
    if (el && el.tagName === "IMG" && el.src && !el.src.startsWith("data:image/svg")) return el.src;
    if (el) {
      const img = el.querySelector && el.querySelector("img");
      if (img && img.src) return img.src;
    }
    return "";
  }

  function toast(msg) {
    try {
      if (window.GameWiseCallHost && typeof window.GameWiseCallHost.toast === "function") {
        window.GameWiseCallHost.toast(msg);
      }
    } catch (e) {}
  }

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function ico(name, extraClass) {
    return `<span class="gw-ico ${extraClass || "gw-ico-sm"}" aria-hidden="true">${name}</span>`;
  }

  async function hashPassword(pw) {
    const raw = String(pw || "");
    try {
      if (window.crypto && window.crypto.subtle && window.TextEncoder) {
        const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode("gw_vr:" + raw));
        return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch (e) {}
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "fnv_" + (h >>> 0).toString(16);
  }

  function updateReturnPill() {
    let pill = document.getElementById("gwVrReturnPill");
    const m = document.getElementById("gwPartyShopModal");
    const modalHidden = !m || m.classList.contains("hidden");
    if (partyRoomCode && modalHidden) {
      if (!pill) {
        pill = document.createElement("button");
        pill.type = "button";
        pill.id = "gwVrReturnPill";
        pill.className = "fixed bottom-20 right-3 z-[120] px-3 py-2 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold shadow-xl border border-sky-400/50 flex items-center gap-1.5 cursor-pointer";
        pill.onclick = () => {
          openHubModal(partyRoomCode ? "party" : "radio");
          updateReturnPill();
        };
        document.body.appendChild(pill);
      }
      pill.innerHTML = `${ico("meeting_room", "gw-ico-sm")} Return to Room #${esc(partyRoomCode)}`;
      pill.classList.remove("hidden");
    } else if (pill) {
      pill.classList.add("hidden");
    }
  }

  function bindShareChatObserver() {
    if (shareObserverBound) return;
    shareObserverBound = true;
    const tryFill = () => {
      if (!pendingShareInvite) return;
      const thread = document.getElementById("chatsThreadScreen");
      const inp = document.getElementById("privateChatInput");
      if (thread && !thread.classList.contains("hidden") && inp && !inp.disabled) {
        inp.value = pendingShareInvite;
        inp.focus();
        pendingShareInvite = "";
        toast("Room invite ready in chat box — tap Send!");
      }
    };
    const thread = document.getElementById("chatsThreadScreen");
    if (thread && typeof MutationObserver !== "undefined") {
      new MutationObserver(tryFill).observe(thread, { attributes: true, attributeFilter: ["class"] });
    }
    document.addEventListener("click", () => setTimeout(tryFill, 120), true);
  }

  function shareRoomToChat() {
    if (!partyRoomCode) return;
    const invite = `Join my Voice Room "${partyRoomTitle}" on GameWise! Room Code: ${partyRoomCode}${roomLocked ? " (Private Room — ask me for the password)" : ""}`;
    pendingShareInvite = invite;
    try { navigator.clipboard.writeText(invite).catch(() => {}); } catch (e) {}
    bindShareChatObserver();

    const m = document.getElementById("gwPartyShopModal");
    if (m) m.classList.add("hidden");
    updateReturnPill();

    if (typeof window.switchTab === "function") {
      window.switchTab("chats");
    } else {
      const chatNav = document.querySelector('[data-tab="chats"], #navChatsBtn');
      if (chatNav) chatNav.click();
    }

    const thread = document.getElementById("chatsThreadScreen");
    const inbox = document.getElementById("chatsInboxScreen");
    const reqScr = document.getElementById("chatsRequestsScreen");
    if (reqScr && !reqScr.classList.contains("hidden") && inbox) {
      reqScr.classList.add("hidden");
      inbox.classList.remove("hidden");
    }
    const inp = document.getElementById("privateChatInput");
    if (thread && !thread.classList.contains("hidden") && inp && !inp.disabled) {
      inp.value = pendingShareInvite;
      inp.focus();
      pendingShareInvite = "";
      toast("Room invite pasted in chat box!");
    } else {
      toast("Select a friend chat to share your room invite!");
    }
  }

  /* ==================== 0. WALLET SYNC ==================== */
  function readWallet() {
    try {
      const raw = localStorage.getItem(WALLET_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && Number.isFinite(Number(p.coins))) {
          return { ...p, coins: Math.max(0, Math.floor(Number(p.coins))) };
        }
      }
    } catch (e) {}
    const hdr = document.getElementById("headerCoinBalance");
    const domCoins = hdr ? parseInt(String(hdr.innerText || "0").replace(/[^\d]/g, ""), 10) : 0;
    return { coins: Number.isFinite(domCoins) ? domCoins : 0 };
  }

  function writeWallet(nextCoins) {
    const clean = Math.max(0, Math.floor(Number(nextCoins) || 0));
    const cur = readWallet();
    const updated = { ...cur, coins: clean, updatedAt: Date.now() };
    try { localStorage.setItem(WALLET_KEY, JSON.stringify(updated)); } catch (e) {}
    ["headerCoinBalance", "walletModalBalance", "challengePickerWalletCoins", "gwShopCoinBalance"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.innerText = String(clean);
    });
    const database = ensureDb();
    const myUid = getMyUid();
    if (database && myUid) {
      set(ref(database, `player_wallets/${myUid}`), updated).catch(() => {});
    }
    return clean;
  }

  /* ==================== 1. AVATAR FRAMES & BOSS ENTRY ==================== */
  function getOwnedItems() {
    try { return JSON.parse(localStorage.getItem("gw_owned_shop") || "[]"); } catch (e) { return []; }
  }

  function applyEquippedCosmetics() {
    const frame = localStorage.getItem("gw_eq_frame") || "";
    const glow = localStorage.getItem("gw_eq_name_glow") === "1";
    ["myProfileAvatar", "chatRoomAvatar", "headerProfileAvatar"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.remove("gw-frame-fire", "gw-frame-cyber", "gw-frame-royal", "gw-frame-ice");
      if (frame) el.classList.add(frame);
    });
    const nameEl = document.getElementById("myProfileName");
    if (nameEl) nameEl.classList.toggle("gw-name-glow", glow);
  }

  function showBossEntry(name) {
    if (localStorage.getItem("gw_eq_boss_entry") !== "1") return;
    const old = document.getElementById("gwBossEntryBanner");
    if (old) old.remove();
    const b = document.createElement("div");
    b.id = "gwBossEntryBanner";
    b.innerHTML = `${ico("bolt", "gw-ico-sm")} ${esc(name || getMyName())} entered the Arena`;
    document.body.appendChild(b);
    setTimeout(() => { if (b.parentNode) b.remove(); }, 2700);
  }

  /* ==================== 2. LO-FI RADIO ==================== */
  function ensureRadioMiniBar() {
    let bar = document.getElementById("gwRadioMiniBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gwRadioMiniBar";
      bar.className = "hidden";
      bar.innerHTML = `
        <span class="text-xs font-extrabold text-sky-300 flex items-center gap-1" id="gwRadioMiniLabel">${ico("headphones")} Lo-Fi</span>
        <button type="button" id="gwRadioMiniToggle" class="px-2.5 py-1 rounded-full bg-sky-600 text-white text-[10px] font-black cursor-pointer">Play</button>
        <button type="button" id="gwRadioMiniClose" class="text-slate-400 hover:text-white text-xs font-bold cursor-pointer">${ico("close")}</button>
      `;
      document.body.appendChild(bar);
      bar.querySelector("#gwRadioMiniToggle").onclick = () => {
        if (radioPlaying) stopRadio();
        else startRadio(radioPreset);
      };
      bar.querySelector("#gwRadioMiniClose").onclick = () => {
        stopRadio();
        bar.classList.add("hidden");
      };
    }
    return bar;
  }

  function startRadio(preset) {
    stopRadio();
    radioPreset = preset || "lofi";
    if (radioPreset === "mp3" && localAudioEl) {
      localAudioEl.play().catch(() => {});
      radioPlaying = true;
      ensureRadioMiniBar().classList.remove("hidden");
      updateRadioUI();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return toast("Audio synthesizer unavailable.");
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});

    radioPlaying = true;
    const chords = radioPreset === "synth"
      ? [[220, 277.18, 329.63], [196, 246.94, 293.66], [174.61, 220, 261.63], [164.81, 196, 246.94]]
      : [[261.63, 329.63, 392.0, 493.88], [220, 261.63, 329.63, 392], [174.61, 220, 261.63, 349.23], [196, 246.94, 293.66, 392]];
    let step = 0;

    function playStep() {
      if (!radioPlaying || !audioCtx) return;
      const chord = chords[step % chords.length];
      const now = audioCtx.currentTime;
      chord.forEach((freq) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = radioPreset === "synth" ? "sawtooth" : "sine";
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(radioPreset === "synth" ? 0.025 : 0.04, now + 0.15);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + 1.45);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 1.5);
      });
      step++;
    }
    playStep();
    radioTimer = setInterval(playStep, radioPreset === "synth" ? 950 : 1550);
    ensureRadioMiniBar().classList.remove("hidden");
    updateRadioUI();
  }

  function stopRadio() {
    radioPlaying = false;
    if (radioTimer) { clearInterval(radioTimer); radioTimer = null; }
    if (localAudioEl) { try { localAudioEl.pause(); } catch (e) {} }
    updateRadioUI();
  }

  function updateRadioUI() {
    const lbl = document.getElementById("gwRadioMiniLabel");
    const tgl = document.getElementById("gwRadioMiniToggle");
    if (lbl) {
      lbl.innerHTML = radioPreset === "synth"
        ? `${ico("graphic_eq")} Synth`
        : radioPreset === "mp3"
        ? `${ico("music_note")} Local Audio`
        : `${ico("headphones")} Lo-Fi`;
    }
    if (tgl) tgl.innerText = radioPlaying ? "Pause" : "Play";
  }

  /* ==================== 3. YOUTUBE WATCH TOGETHER ==================== */
  function extractYoutubeId(raw) {
    const str = String(raw || "").trim();
    if (!str) return null;
    if (/^[A-Za-z0-9_-]{11}$/.test(str)) return str;
    try {
      const u = new URL(str.startsWith("http") ? str : "https://" + str);
      const vParam = u.searchParams.get("v");
      if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) return vParam;
      const parts = u.pathname.split("/").filter(Boolean);
      if (u.hostname.includes("youtu.be") && parts[0] && /^[A-Za-z0-9_-]{11}$/.test(parts[0])) return parts[0];
      for (let i = 0; i < parts.length; i++) {
        if (["embed", "shorts", "live", "v"].includes(parts[i]) && parts[i + 1] && /^[A-Za-z0-9_-]{11}$/.test(parts[i + 1])) {
          return parts[i + 1];
        }
      }
    } catch (e) {}
    const m = str.match(/(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  function applySpeakerState() {
    document.querySelectorAll("audio[data-gw-party-audio]").forEach((a) => {
      a.muted = !speakerOn;
      a.volume = speakerOn ? 1 : 0;
    });
    const ytFrame = document.getElementById("gwWatchYoutubeIframe");
    if (ytFrame && ytFrame.contentWindow) {
      try {
        ytFrame.contentWindow.postMessage(
          JSON.stringify({ event: "command", func: speakerOn ? "unMute" : "mute", args: [] }),
          "*"
        );
      } catch (e) {}
    }
  }

  function toggleWatchLandscape() {
    const box = document.getElementById("gwWatchPlayerBox");
    if (!box) return;
    const isLand = box.classList.toggle("gw-vr-watch-landscape");
    const btn = document.getElementById("gwWatchLandscapeBtn");
    if (btn) {
      btn.innerHTML = ico(isLand ? "fullscreen_exit" : "fullscreen", "gw-ico-sm");
      btn.title = isLand ? "Normal View" : "Landscape View";
    }
    try {
      if (isLand) {
        if (screen.orientation && screen.orientation.lock) screen.orientation.lock("landscape").catch(() => {});
      } else {
        if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
      }
    } catch (e) {}
  }

  function renderWatchVideo(videoId) {
    const ytWrap = document.getElementById("gwWatchFrameWrap");
    if (!ytWrap) return;
    if (!videoId) {
      activeWatchVideoId = "";
      ytWrap.dataset.vid = "";
      ytWrap.innerHTML = "";
      return;
    }
    if (ytWrap.dataset.vid === videoId) return;
    activeWatchVideoId = videoId;
    ytWrap.dataset.vid = videoId;
    ytWrap.innerHTML = `
      <div id="gwWatchPlayerBox" class="relative mt-1.5">
        <button type="button" id="gwWatchLandscapeBtn" title="Landscape / Fullscreen" class="absolute top-2 right-2 z-20 w-8 h-8 rounded-full bg-black/70 hover:bg-black/90 border border-white/25 text-white flex items-center justify-center cursor-pointer">${ico("fullscreen", "gw-ico-sm")}</button>
        <iframe id="gwWatchYoutubeIframe" class="w-full aspect-video rounded-xl border border-white/15 bg-black"
          src="https://www.youtube-nocookie.com/embed/${esc(videoId)}?playsinline=1&rel=0&modestbranding=1&enablejsapi=1&mute=${speakerOn ? 0 : 1}"
          loading="eager"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowfullscreen></iframe>
      </div>
    `;
    const lBtn = ytWrap.querySelector("#gwWatchLandscapeBtn");
    if (lBtn) lBtn.onclick = toggleWatchLandscape;
    const frm = ytWrap.querySelector("#gwWatchYoutubeIframe");
    if (frm) frm.onload = () => setTimeout(applySpeakerState, 350);
  }

  /* ==================== 4. WINDOWED VOICE ROOM & HOST CONTROLS ==================== */
  function appendRoomChatLine(sender, text, isSystem) {
    roomChatLog.push({ sender, text, isSystem: Boolean(isSystem) });
    if (roomChatLog.length > 30) roomChatLog.shift();
    const feed = document.getElementById("gwVrChatFeed");
    if (!feed) return;
    const div = document.createElement("div");
    div.className = "gw-vr-chat-line";
    div.innerHTML = isSystem
      ? `<span class="text-amber-300 font-semibold">${esc(text)}</span>`
      : `<b class="text-sky-300 mr-1">${esc(sender)}</b><span>${esc(text)}</span>`;
    feed.appendChild(div);
    feed.scrollTop = feed.scrollHeight;
  }

  function spawnFloatingReaction(iconName, color) {
    const stage = document.getElementById("gwVrStage");
    if (!stage) return;
    const el = document.createElement("div");
    el.className = "gw-vr-float-ico";
    el.style.left = `${18 + Math.random() * 64}%`;
    el.style.color = color || "#38bdf8";
    el.innerHTML = `<span class="gw-ico gw-ico-lg" aria-hidden="true">${esc(iconName)}</span>`;
    stage.appendChild(el);
    setTimeout(() => el.remove(), 1550);
  }

  function broadcastRoomP2P(payload) {
    const raw = JSON.stringify(payload);
    Object.values(partyChannels).forEach((ch) => {
      if (ch && ch.readyState === "open") {
        try { ch.send(raw); } catch (e) {}
      }
    });
  }

  function handleRoomP2PMessage(raw) {
    try {
      const msg = JSON.parse(raw);
      if (msg.t === "chat") appendRoomChatLine(msg.from || "Friend", msg.text || "", false);
      else if (msg.t === "react") spawnFloatingReaction(msg.icon || "favorite", msg.color || "#f43f5e");
    } catch (e) {}
  }

  function toggleSeatLock(seatIdx) {
    if (!isHost() || !partyRoomCode) return;
    const database = ensureDb();
    if (!database) return;
    const nextLocked = !partyLockedSeats[seatIdx];
    const lockRef = ref(database, `private_chats/party_${partyRoomCode}/lockedSeats/${seatIdx}`);
    if (nextLocked) {
      set(lockRef, true).catch(() => {});
    } else {
      remove(lockRef).catch(() => {});
    }
  }

  async function sitAtSeat(seatIdx) {
    if (partyLockedSeats[seatIdx]) {
      toast("This seat is locked by the Host.");
      return;
    }
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid || !partyRoomCode) return;


    mySeatIndex = seatIdx;
    const frame = localStorage.getItem("gw_eq_frame") || "";
    const meRef = ref(database, `private_chats/party_${partyRoomCode}/members/${myUid}`);
    await set(meRef, {
      uid: myUid,
      name: getMyName(),
      avatarUrl: getMyAvatarUrl(),
      frame,
      seat: seatIdx,
      muted: isMuted,
      ts: serverTimestamp()
    });
    onDisconnect(meRef).remove().catch(() => {});
    appendRoomChatLine("", `${getMyName()} took Seat ${seatIdx + 1}`, true);
  }

  async function standUpFromSeat() {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid || !partyRoomCode) return;
    mySeatIndex = -1;
    const meRef = ref(database, `private_chats/party_${partyRoomCode}/members/${myUid}`);
    await set(meRef, {
      uid: myUid,
      name: getMyName(),
      avatarUrl: getMyAvatarUrl(),
      frame: localStorage.getItem("gw_eq_frame") || "",
      seat: -1,
      muted: true,
      ts: serverTimestamp()
    });
    appendRoomChatLine("", `${getMyName()} left their seat`, true);
  }

  function renderSeatsGrid() {
    const grid = document.getElementById("gwVrSeatsGrid");
    if (!grid) return;
    grid.classList.toggle("is-watch-open", watchPanelOpen);

    const myUid = getMyUid();
    const hostMode = isHost();
    const seatOccupants = new Array(SEAT_COUNT).fill(null);

    Object.values(partyMembers || {}).forEach((m) => {
      if (m && Number.isInteger(m.seat) && m.seat >= 0 && m.seat < SEAT_COUNT && !seatOccupants[m.seat]) {
        seatOccupants[m.seat] = m;
      }
    });

    grid.innerHTML = "";
    seatOccupants.forEach((occ, idx) => {
      const slot = document.createElement("div");
      slot.className = "gw-vr-seat";
      const locked = Boolean(partyLockedSeats[idx]);

      if (!occ) {
        slot.innerHTML = `
          <div class="gw-vr-circle ${locked ? "gw-vr-locked" : "gw-vr-empty"}">
            ${ico(locked ? "lock" : "add", watchPanelOpen ? "gw-ico-sm" : "gw-ico-lg")}
            ${hostMode ? `<button type="button" class="gw-vr-seat-lock-btn" title="${locked ? "Unlock Seat" : "Lock Seat"}">${ico(locked ? "lock_open" : "lock", "gw-ico-sm")}</button>` : ""}
          </div>
          <div class="text-[9.5px] font-semibold ${locked ? "text-rose-400" : "text-slate-400"}">${locked ? "Locked" : `Seat ${idx + 1}`}</div>
        `;
        const lBtn = slot.querySelector(".gw-vr-seat-lock-btn");
        if (lBtn) {
          lBtn.onclick = (ev) => {
            ev.stopPropagation();
            toggleSeatLock(idx);
          };
        }
        slot.onclick = () => sitAtSeat(idx);
      } else {
        const isMe = occ.uid === myUid;
        const isSeatHost = occ.uid === partyHostUid;
        const muted = Boolean(occ.muted);
        const frameClass = occ.frame ? esc(occ.frame) : "";
        const initials = esc(String(occ.name || "P").slice(0, 2).toUpperCase());
        const avHtml = occ.avatarUrl
          ? `<img src="${esc(occ.avatarUrl)}" class="gw-vr-avatar-img" alt="${esc(occ.name)}" />`
          : `<div class="gw-vr-avatar-img">${initials}</div>`;
        slot.innerHTML = `
          <div class="gw-vr-circle gw-vr-occupied ${frameClass} ${!muted ? "gw-vr-speaking" : ""}">
            ${isSeatHost ? `<span class="gw-vr-host-tag">HOST</span>` : ""}
            ${avHtml}
            <div class="gw-vr-mic-badge ${muted ? "muted" : ""}">${ico(muted ? "mic_off" : "mic", "gw-ico-sm")}</div>
          </div>
          <div class="text-[10px] font-bold text-slate-100 max-w-[74px] truncate">${isMe ? "You" : esc(occ.name || "Player")}</div>
        `;
      }
      grid.appendChild(slot);
    });

    const standBtn = document.getElementById("gwVrStandBtn");
    if (standBtn) standBtn.classList.toggle("hidden", mySeatIndex < 0);
  }

  async function syncRoomIndex(code, membersObj, lockedFlag) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !code || !myUid) return;
    const list = Object.values(membersObj || {});
    const count = list.length;
    const idxRef = ref(database, `private_chats/party_index/${code}`);
    if (count === 0) {
      await remove(idxRef).catch(() => {});
      return;
    }
    const hostMember = (partyHostUid && membersObj[partyHostUid]) ? membersObj[partyHostUid] : list[0];
    if (count <= 1) {
      onDisconnect(idxRef).remove().catch(() => {});
    } else {
      onDisconnect(idxRef).cancel().catch(() => {});
    }
    if (isHost() || (hostMember && hostMember.uid === myUid)) {
      await set(idxRef, {
        code,
        title: partyRoomTitle,
        hostName: (hostMember && hostMember.name) || getMyName(),
        hostUid: partyHostUid || myUid,
        count,
        locked: Boolean(lockedFlag),
        ts: serverTimestamp()
      }).catch(() => {});
    }
  }

  async function fetchLiveRooms() {
    const database = ensureDb();
    if (!database) return;
    liveRoomsLoading = true;
    renderLiveRoomsPage();
    try {
      const snap = await get(query(ref(database, "private_chats/party_index"), limitToLast(20)));
      const list = [];
      if (snap.exists()) {
        snap.forEach((c) => {
          const v = c.val();
          if (v && v.code && Number(v.count || 0) > 0) list.push(v);
        });
      }
      list.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
      liveRoomsCache = list;
    } catch (e) {
      liveRoomsCache = [];
    }
    liveRoomsLoading = false;
    renderLiveRoomsPage();
  }

  function renderLiveRoomsPage() {
    const box = document.getElementById("gwArcadePageRooms");
    if (!box) return;
    box.innerHTML = `
      <div class="rounded-2xl p-4 bg-slate-900/90 border border-slate-700/80 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-extrabold text-white flex items-center gap-1.5">${ico("meeting_room", "gw-ico-sm text-sky-400")} Live Voice Rooms</h3>
                      </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" id="gwArcRefreshRoomsBtn" class="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer">${ico("refresh", "gw-ico-sm")} Refresh</button>
          </div>
        </div>

        <div class="flex gap-2">
          <input id="gwArcNewRoomNameInp" type="text" maxlength="32" value="${esc(partyRoomTitle)}" placeholder="Room name..." class="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white" />
          <button type="button" id="gwArcCreateRoomNowBtn" class="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 text-white text-xs font-extrabold cursor-pointer shrink-0">Create Room</button>
        </div>
        <div class="flex gap-2">
          <input id="gwArcJoinCodeInp" type="text" maxlength="8" placeholder="Enter Room Code..." class="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white uppercase" />
          <button type="button" id="gwArcJoinCodeBtn" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold cursor-pointer shrink-0">Join</button>
        </div>

        ${liveRoomsLoading ? `
          <div class="py-8 text-center text-xs text-slate-400">Loading live rooms...</div>
        ` : (liveRoomsCache.length === 0 ? `
          <div class="py-8 px-4 rounded-xl bg-slate-950/70 border border-slate-800 text-center space-y-1.5">
            <div class="text-slate-400">${ico("voice_over_off", "gw-ico-lg text-slate-500")}</div>
            <div class="text-xs font-bold text-slate-200">No live rooms right now</div>
                      </div>
        ` : `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            ${liveRoomsCache.map((r) => `
              <div class="p-3 rounded-xl bg-slate-950/85 border ${r.locked ? "border-rose-500/35" : "border-slate-800"} flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="text-xs font-extrabold text-white truncate">${esc(r.title || "Voice Room")}</span>
                    ${r.locked ? `<span class="px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[9px] font-bold flex items-center gap-0.5">${ico("lock", "gw-ico-sm")} Private</span>` : `<span class="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[9px] font-bold">Public</span>`}
                  </div>
                  <div class="text-[10.5px] text-slate-400 mt-0.5">Host: ${esc(r.hostName || "Player")} • #${esc(r.code)} • ${Number(r.count || 1)}/6</div>
                </div>
                <button type="button" data-join-code="${esc(r.code)}" class="gw-arc-join-room shrink-0 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold cursor-pointer">Join</button>
              </div>
            `).join("")}
          </div>
        `)}
      </div>
    `;

    const refBtn = box.querySelector("#gwArcRefreshRoomsBtn");
    if (refBtn) refBtn.onclick = fetchLiveRooms;
    const crtNowBtn = box.querySelector("#gwArcCreateRoomNowBtn");
    const crtNameInp = box.querySelector("#gwArcNewRoomNameInp");
    if (crtNowBtn) crtNowBtn.onclick = () => {
      if (crtNameInp && crtNameInp.value.trim()) {
        partyRoomTitle = crtNameInp.value.trim().slice(0, 32);
        localStorage.setItem("gw_party_room_title", partyRoomTitle);
      }
      activeTab = "party";
      joinOrCreateParty("", true);
    };
    const jcBtn = box.querySelector("#gwArcJoinCodeBtn");
    const jcInp = box.querySelector("#gwArcJoinCodeInp");
    if (jcBtn && jcInp) jcBtn.onclick = () => {
      const c = jcInp.value.trim();
      if (!c) return toast("Enter a Room Code.");
      activeTab = "party";
      joinOrCreateParty(c, false);
    };
    box.querySelectorAll(".gw-arc-join-room").forEach((b) => {
      b.onclick = () => {
        activeTab = "party";
        joinOrCreateParty(b.getAttribute("data-join-code"), false);
      };
    });
  }

  function setArcadePage(nextPage) {
    arcadePage = nextPage === "rooms" ? "rooms" : "games";
    const gPage = document.getElementById("gwArcadePageGames");
    const rPage = document.getElementById("gwArcadePageRooms");
    const gBtn = document.getElementById("gwArcTabGames");
    const rBtn = document.getElementById("gwArcTabRooms");
    if (gPage) gPage.classList.toggle("hidden", arcadePage !== "games");
    if (rPage) rPage.classList.toggle("hidden", arcadePage !== "rooms");
    if (gBtn) gBtn.classList.toggle("is-active", arcadePage === "games");
    if (rBtn) rBtn.classList.toggle("is-active", arcadePage === "rooms");
    if (arcadePage === "rooms") fetchLiveRooms();
  }

  function injectArcadeSwitcher() {
    const viewArcade = document.getElementById("view-arcade");
    if (!viewArcade || document.getElementById("gwArcadeSubNav")) return;

    const existingNodes = Array.from(viewArcade.children);
    const nav = document.createElement("div");
    nav.id = "gwArcadeSubNav";
    nav.innerHTML = `
      <button type="button" id="gwArcTabGames" class="gw-arc-tab is-active">${ico("sports_esports", "gw-ico-sm")} Games</button>
      <button type="button" id="gwArcTabRooms" class="gw-arc-tab">${ico("meeting_room", "gw-ico-sm")} Live Rooms</button>
    `;

    const gamesWrap = document.createElement("div");
    gamesWrap.id = "gwArcadePageGames";
    gamesWrap.className = "space-y-4";
    existingNodes.forEach((n) => gamesWrap.appendChild(n));

    const roomsWrap = document.createElement("div");
    roomsWrap.id = "gwArcadePageRooms";
    roomsWrap.className = "hidden space-y-4";

    viewArcade.appendChild(nav);
    viewArcade.appendChild(gamesWrap);
    viewArcade.appendChild(roomsWrap);

    nav.querySelector("#gwArcTabGames").onclick = () => setArcadePage("games");
    nav.querySelector("#gwArcTabRooms").onclick = () => setArcadePage("rooms");

    // Careful horizontal swipe (ignores horizontal filter scrollers)
    let sx = 0, sy = 0, tracking = false;
    viewArcade.addEventListener("touchstart", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest(".overflow-x-auto")) { tracking = false; return; }
      const t = ev.touches && ev.touches[0];
      if (!t) return;
      sx = t.clientX; sy = t.clientY; tracking = true;
    }, { passive: true });
    viewArcade.addEventListener("touchend", (ev) => {
      if (!tracking) return;
      tracking = false;
      const t = ev.changedTouches && ev.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.8) {
        if (dx < 0 && arcadePage === "games") setArcadePage("rooms");
        else if (dx > 0 && arcadePage === "rooms") setArcadePage("games");
      }
    }, { passive: true });
  }

    async function joinOrCreateParty(code, isCreate, providedPassword) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid) return toast("Sign in first to join a Voice Room.");
    const cleanCode = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8)
      || ("GW" + Math.random().toString(36).slice(2, 6).toUpperCase());

    if (!isCreate) {
      try {
        const secSnap = await get(ref(database, `private_chats/party_${cleanCode}/security`));
        if (secSnap.exists()) {
          const sec = secSnap.val() || {};
          if (sec.locked && sec.hash) {
            if (!providedPassword) {
              inlineOverlayMode = { type: "enter_pw", code: cleanCode, err: "" };
              renderModal();
              return;
            }
            const enteredHash = await hashPassword(providedPassword);
            if (enteredHash !== sec.hash) {
              inlineOverlayMode = { type: "enter_pw", code: cleanCode, err: "Incorrect password. Access denied." };
              renderModal();
              return;
            }
          }
        }
      } catch (e) {}
    }

    inlineOverlayMode = null;
    await leaveParty(true);
    partyRoomCode = cleanCode;
    partyHostUid = isCreate ? myUid : null;
    partyLockedSeats = {};
    allowGuestWatch = false;
    roomLocked = false;
    roomPasswordHash = "";
    inlineOverlayMode = null;
    roomLocked = false;
    roomPasswordHash = "";
    roomChatLog = [];
    isMuted = true;
    speakerOn = false;
    knownMemberUids = null;
    mySeatIndex = isCreate ? 0 : -1;

    partyLocalStream = null;

    if (isCreate) {
      await set(ref(database, `private_chats/party_${cleanCode}/hostUid`), myUid).catch(() => {});
      await set(ref(database, `private_chats/party_${cleanCode}/title`), partyRoomTitle).catch(() => {});
      await set(ref(database, `private_chats/party_${cleanCode}/allowGuestWatch`), false).catch(() => {});
    }

    const meRef = ref(database, `private_chats/party_${cleanCode}/members/${myUid}`);
    await set(meRef, {
      uid: myUid,
      name: getMyName(),
      avatarUrl: getMyAvatarUrl(),
      frame: localStorage.getItem("gw_eq_frame") || "",
      seat: mySeatIndex,
      muted: isMuted,
      ts: serverTimestamp()
    });
    onDisconnect(meRef).remove().catch(() => {});
    showBossEntry(getMyName());

    unsubPartyRoom = onValue(ref(database, `private_chats/party_${cleanCode}`), (snap) => {
      if (!snap.exists()) return;
      const room = snap.val() || {};
      partyMembers = room.members || {};
      const curUids = Object.keys(partyMembers);
      if (knownMemberUids === null) {
        knownMemberUids = new Set(curUids);
      } else {
        curUids.forEach((uid) => {
          if (!knownMemberUids.has(uid)) {
            knownMemberUids.add(uid);
            const nm = (partyMembers[uid] && partyMembers[uid].name) || "Player";
            if (uid !== myUid) appendRoomChatLine("", `${nm} joined the room`, true);
          }
        });
      }
      if (room.hostUid) partyHostUid = room.hostUid;
      partyLockedSeats = room.lockedSeats || {};
      allowGuestWatch = Boolean(room.allowGuestWatch);
      const sec = room.security || {};
      const nextLocked = Boolean(sec.locked && sec.hash);
      if (nextLocked !== roomLocked) {
        roomLocked = nextLocked;
        roomPasswordHash = sec.hash || "";
        const lockPill = document.getElementById("gwVrLockRoomBtn");
        if (lockPill) {
          lockPill.className = `px-2 py-1.5 rounded-xl ${roomLocked ? "bg-rose-600/25 border border-rose-500/50 text-rose-200" : "bg-slate-800 text-slate-300"} text-[11px] font-bold flex items-center gap-1 cursor-pointer`;
          lockPill.innerHTML = `${ico(roomLocked ? "lock" : "lock_open", "gw-ico-sm")} ${roomLocked ? "Private" : "Lock"}`;
        }
      } else {
        roomPasswordHash = sec.hash || "";
      }
      if (room.title) {
        partyRoomTitle = String(room.title).slice(0, 32);
        const tEl = document.getElementById("gwVrTitleText");
        if (tEl) tEl.innerText = partyRoomTitle;
      }
      if (partyMembers[myUid] && Number.isInteger(partyMembers[myUid].seat)) {
        mySeatIndex = partyMembers[myUid].seat;
      }
      if (room.watch && room.watch.videoId) {
        if (!watchPanelOpen) {
          watchPanelOpen = true;
          const col = document.getElementById("gwVrWatchCollapse");
          if (col) col.classList.remove("hidden");
        }
        renderWatchVideo(room.watch.videoId);
      } else if (activeWatchVideoId && !room.watch) {
        renderWatchVideo("");
      }
      renderSeatsGrid();
      syncPartyAudioPeers(cleanCode, partyMembers);
      syncRoomIndex(cleanCode, partyMembers, roomLocked);
    });
    renderModal();
  }

  async function leaveParty(silent) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (typeof unsubPartyRoom === "function") { try { unsubPartyRoom(); } catch (e) {} }
    unsubPartyRoom = null;
    Object.values(partyChannels).forEach((c) => { try { c.close(); } catch (e) {} });
    partyChannels = {};
    Object.values(partyPeers).forEach((pc) => { try { pc.close(); } catch (e) {} });
    partyPeers = {};
    if (partyLocalStream) {
      partyLocalStream.getTracks().forEach((t) => t.stop());
      partyLocalStream = null;
    }
    if (database && myUid && partyRoomCode) {
      const code = partyRoomCode;
      const remainingUids = Object.keys(partyMembers || {}).filter((u) => u !== myUid);
      if (remainingUids.length === 0) {
        remove(ref(database, `private_chats/party_${code}`)).catch(() => {});
        remove(ref(database, `private_chats/party_index/${code}`)).catch(() => {});
      } else {
        remove(ref(database, `private_chats/party_${code}/members/${myUid}`)).catch(() => {});
        if (partyHostUid === myUid) {
          const nextHostUid = remainingUids[0];
          const nextHost = partyMembers[nextHostUid] || {};
          set(ref(database, `private_chats/party_${code}/hostUid`), nextHostUid).catch(() => {});
          set(ref(database, `private_chats/party_index/${code}/hostUid`), nextHostUid).catch(() => {});
          set(ref(database, `private_chats/party_index/${code}/hostName`), nextHost.name || "Player").catch(() => {});
        }
        set(ref(database, `private_chats/party_index/${code}/count`), remainingUids.length).catch(() => {});
      }
    }
    document.querySelectorAll("audio[data-gw-party-audio]").forEach((a) => a.remove());
    partyRoomCode = null;
    partyHostUid = null;
    partyLockedSeats = {};
    allowGuestWatch = false;
    partyMembers = {};
    mySeatIndex = -1;
    activeWatchVideoId = "";
    watchPanelOpen = false;
    isMuted = true;
    speakerOn = false;
    knownMemberUids = null;
    if (!silent) {
      activeTab = "radio";
      const m = document.getElementById("gwPartyShopModal");
      if (m) m.classList.add("hidden");
      updateReturnPill();
      if (arcadePage === "rooms") fetchLiveRooms();
    }
  }

  function setupDataChannel(peerUid, ch) {
    partyChannels[peerUid] = ch;
    ch.onmessage = (ev) => handleRoomP2PMessage(ev.data);
  }

  function syncPartyAudioPeers(code, members) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid) return;
    const uids = Object.keys(members || {}).slice(0, SEAT_COUNT);
    Object.keys(partyPeers).forEach((existingUid) => {
      if (!uids.includes(existingUid)) {
        try { partyPeers[existingUid].close(); } catch (e) {}
        delete partyPeers[existingUid];
        delete partyChannels[existingUid];
        document.querySelectorAll(`audio[data-gw-party-audio="${existingUid}"]`).forEach((a) => a.remove());
      }
    });
    uids.forEach(async (peerUid) => {
      if (peerUid === myUid || partyPeers[peerUid]) return;
      if (myUid < peerUid) {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        partyPeers[peerUid] = pc;
        setupDataChannel(peerUid, pc.createDataChannel("gw_room_chat"));
        if (partyLocalStream) {
          partyLocalStream.getTracks().forEach((t) => pc.addTrack(t, partyLocalStream));
        }
        pc.ontrack = (ev) => attachPartyRemoteAudio(peerUid, ev.streams[0]);
        try {
          const offer = await pc.createOffer({ offerToReceiveAudio: true });
          await pc.setLocalDescription(offer);
          await new Promise((r) => setTimeout(r, 1000));
          const sigId = `${myUid}_${peerUid}`;
          await set(ref(database, `private_chats/party_${code}/sig/${sigId}/offer`), {
            type: pc.localDescription.type, sdp: pc.localDescription.sdp
          });
          onValue(ref(database, `private_chats/party_${code}/sig/${sigId}/answer`), async (s) => {
            if (s.exists() && pc.signalingState === "have-local-offer") {
              try { await pc.setRemoteDescription(s.val()); } catch (e) {}
            }
          });
        } catch (e) {}
      } else {
        const sigId = `${peerUid}_${myUid}`;
        onValue(ref(database, `private_chats/party_${code}/sig/${sigId}/offer`), async (s) => {
          if (!s.exists() || partyPeers[peerUid]) return;
          const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
          partyPeers[peerUid] = pc;
          pc.ondatachannel = (ev) => setupDataChannel(peerUid, ev.channel);
          if (partyLocalStream) {
            partyLocalStream.getTracks().forEach((t) => pc.addTrack(t, partyLocalStream));
          }
          pc.ontrack = (ev) => attachPartyRemoteAudio(peerUid, ev.streams[0]);
          try {
            await pc.setRemoteDescription(s.val());
            const ans = await pc.createAnswer();
            await pc.setLocalDescription(ans);
            await new Promise((r) => setTimeout(r, 1000));
            await set(ref(database, `private_chats/party_${code}/sig/${sigId}/answer`), {
              type: pc.localDescription.type, sdp: pc.localDescription.sdp
            });
          } catch (e) {}
        });
      }
    });
  }

  function attachPartyRemoteAudio(peerUid, stream) {
    if (!stream) return;
    let a = document.querySelector(`audio[data-gw-party-audio="${peerUid}"]`);
    if (!a) {
      a = document.createElement("audio");
      a.setAttribute("data-gw-party-audio", peerUid);
      a.autoplay = true;
      a.playsInline = true;
      document.body.appendChild(a);
    }
    a.muted = !speakerOn;
    a.volume = speakerOn ? 1 : 0;
    a.srcObject = stream;
  }

  /* ==================== 5. COIN SHOP ==================== */
  function isItemEquipped(item) {
    if (item.cat === "theme") return localStorage.getItem("gw_chat_theme") === item.val;
    if (item.cat === "frame") return localStorage.getItem("gw_eq_frame") === item.val;
    if (item.cat === "perk") return localStorage.getItem(`gw_eq_${item.val}`) === "1";
    return false;
  }

  function buyOrEquipItem(item) {
    const owned = getOwnedItems();
    const isOwned = owned.includes(item.id);
    if (!isOwned) {
      const wallet = readWallet();
      const coins = Number(wallet.coins || 0);
      if (coins < item.price) {
        toast(`Need ${item.price} Coins (You have ${coins}).`);
        return;
      }
      writeWallet(coins - item.price);
      owned.push(item.id);
      localStorage.setItem("gw_owned_shop", JSON.stringify(owned));
      toast(`Unlocked ${item.name}`);
    } else if (isItemEquipped(item)) {
      if (item.cat === "theme") {
        localStorage.removeItem("gw_chat_theme");
        if (typeof window.gwApplyChatAppearance === "function") window.gwApplyChatAppearance();
      } else if (item.cat === "frame") {
        localStorage.removeItem("gw_eq_frame");
        applyEquippedCosmetics();
      } else if (item.cat === "perk") {
        localStorage.removeItem(`gw_eq_${item.val}`);
        applyEquippedCosmetics();
      }
      toast(`Unequipped ${item.name}`);
      renderModal();
      return;
    } else {
      toast(`Equipped ${item.name}`);
    }

    if (item.cat === "theme") {
      localStorage.setItem("gw_chat_theme", item.val);
      if (typeof window.gwApplyChatAppearance === "function") window.gwApplyChatAppearance();
    } else if (item.cat === "frame") {
      localStorage.setItem("gw_eq_frame", item.val);
      applyEquippedCosmetics();
    } else if (item.cat === "perk") {
      localStorage.setItem(`gw_eq_${item.val}`, "1");
      applyEquippedCosmetics();
      if (item.val === "boss_entry") showBossEntry(getMyName());
    }
    renderModal();
  }

  /* ==================== 6. HUB MODAL UI ==================== */
  function openHubModal(defaultTab) {
    if (defaultTab) activeTab = defaultTab;
    renderModal();
  }
  window.gwOpenPartyShopHub = openHubModal;

  function renderModal() {
    const isFullScreenRoom = Boolean(activeTab === "party" && partyRoomCode);
    let m = document.getElementById("gwPartyShopModal");
    if (!m) {
      m = document.createElement("div");
      m.id = "gwPartyShopModal";
      document.body.appendChild(m);
    }
    m.className = isFullScreenRoom
      ? "fixed inset-0 z-[125] bg-[#060912] flex flex-col overflow-hidden"
      : "fixed inset-0 z-[125] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3";

    const owned = getOwnedItems();
    const curCoins = readWallet().coins;
    const hostMode = isHost();
    const watchAllowed = canControlWatch();
    let bodyHtml = "";

    const watchSectionHtml = `
      <div class="p-2.5 rounded-xl bg-slate-900/95 border border-sky-500/30 space-y-2 mb-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-extrabold text-sky-300 flex items-center gap-1">${ico("tv")} Watch Together</span>
          <div class="flex items-center gap-2">
            ${partyRoomCode && hostMode ? `<button type="button" id="gwGuestWatchPermBtn" class="px-2 py-0.5 rounded-full text-[10px] font-bold ${allowGuestWatch ? "bg-emerald-600/30 text-emerald-300 border border-emerald-500/40" : "bg-slate-800 text-slate-300 border border-slate-700"} cursor-pointer">Guests: ${allowGuestWatch ? "Allowed" : "Locked"}</button>` : ""}
            ${activeWatchVideoId && watchAllowed ? `<button type="button" id="gwWatchClearBtn" class="text-[10px] font-bold text-rose-300 hover:text-white cursor-pointer">Stop</button>` : ""}
          </div>
        </div>
        ${watchAllowed ? `
          <div class="flex gap-1.5">
            <input id="gwWatchUrlInp" type="text" placeholder="Paste YouTube link or video ID..." class="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white" />
            <button type="button" id="gwWatchPasteBtn" class="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer shrink-0">Paste</button>
            <button type="button" id="gwWatchPlayBtn" class="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold cursor-pointer shrink-0">Play</button>
          </div>
        ` : `<div class="text-[10.5px] text-slate-400">Host controls playback. Ask the Host to enable Guest Watch access.</div>`}
        <div id="gwWatchFrameWrap"></div>
      </div>
    `;

    if (activeTab === "party") {
      bodyHtml = partyRoomCode ? `
        <div class="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
          <div class="flex items-center justify-between gap-2 bg-slate-900/90 border border-slate-700/80 rounded-xl px-3 py-2">
            <div class="min-w-0 flex items-center gap-1.5">
              ${ico("meeting_room", "gw-ico-sm text-sky-300")}
              <div class="min-w-0">
                <div class="flex items-center gap-1">
                  <span id="gwVrTitleText" class="text-xs font-extrabold text-white truncate">${esc(partyRoomTitle)}</span>
                  ${hostMode ? `<button type="button" id="gwVrRenameBtn" title="Rename Room" class="text-slate-400 hover:text-sky-300 cursor-pointer">${ico("edit", "gw-ico-sm")}</button>` : ""}
                  ${hostMode ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px] font-black">HOST</span>` : ""}
                </div>
                <div class="text-[10px] text-slate-400">Code: ${esc(partyRoomCode)}</div>
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              ${hostMode ? `<button type="button" id="gwVrLockRoomBtn" title="${roomLocked ? "Unlock Room" : "Lock as Private Room"}" class="px-2 py-1.5 rounded-xl ${roomLocked ? "bg-rose-600/25 border border-rose-500/50 text-rose-200" : "bg-slate-800 text-slate-300"} text-[11px] font-bold flex items-center gap-1 cursor-pointer">${ico(roomLocked ? "lock" : "lock_open", "gw-ico-sm")} ${roomLocked ? "Private" : "Lock"}</button>` : (roomLocked ? `<span class="px-2 py-1 rounded-xl bg-rose-600/20 text-rose-300 text-[10px] font-bold flex items-center gap-0.5">${ico("lock", "gw-ico-sm")} Private</span>` : "")}
              <button type="button" id="gwVrShareBtn" title="Share in Chat" class="px-2 py-1.5 rounded-xl bg-sky-600/25 border border-sky-500/40 text-sky-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer">${ico("share", "gw-ico-sm")} Share</button>
              <button type="button" id="gwVrToggleWatchBtn" class="px-2 py-1.5 rounded-xl ${watchPanelOpen ? "bg-indigo-600 text-white" : "bg-slate-800 text-sky-300"} text-[11px] font-bold flex items-center gap-1 cursor-pointer">${ico("tv", "gw-ico-sm")} Watch</button>
              <button type="button" id="gwPartyLeaveBtn" class="px-2 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-bold cursor-pointer">Leave</button>
            </div>
          </div>

          <div class="gw-vr-stage gw-vr-fullscreen-stage" id="gwVrStage">
            <div class="gw-vr-window-frame"></div>
            <div id="gwVrWatchCollapse" class="${watchPanelOpen ? "" : "hidden"}">${watchSectionHtml}</div>
            <div class="gw-vr-seats ${watchPanelOpen ? "is-watch-open" : ""}" id="gwVrSeatsGrid"></div>
            <div class="gw-vr-chat-feed is-fs" id="gwVrChatFeed"></div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button type="button" id="gwPartyMuteBtn" class="px-3 py-1.5 rounded-full ${isMuted ? "bg-rose-600/25 border-rose-500/50 text-rose-200" : "bg-emerald-600/25 border-emerald-500/50 text-emerald-200"} border text-[11px] font-extrabold flex items-center gap-1 cursor-pointer">
                ${ico(isMuted ? "mic_off" : "mic")} ${isMuted ? "Mic Off" : "Mic On"}
              </button>
              <button type="button" id="gwVrSpeakerBtn" class="px-3 py-1.5 rounded-full ${speakerOn ? "bg-sky-600/25 border-sky-500/50 text-sky-200" : "bg-slate-800 border-slate-700 text-slate-300"} border text-[11px] font-extrabold flex items-center gap-1 cursor-pointer">
                ${ico(speakerOn ? "volume_up" : "volume_off")} ${speakerOn ? "Speaker On" : "Speaker Off"}
              </button>
              <button type="button" id="gwVrStandBtn" class="${mySeatIndex < 0 ? "hidden" : ""} px-3 py-1.5 rounded-full bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer">
                ${ico("chair_alt")} Stand Up
              </button>
            </div>
            <div class="flex items-center gap-1">
              ${ROOM_REACT_ICONS.map(r => `<button type="button" class="gw-vr-react-btn w-7 h-7 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center cursor-pointer" data-ricon="${r.icon}" data-rcolor="${r.color}" title="${r.label}"><span class="gw-ico gw-ico-sm" style="color:${r.color};">${r.icon}</span></button>`).join("")}
            </div>
          </div>

          <form id="gwVrChatForm" class="flex gap-1.5">
            <input id="gwVrChatInp" type="text" maxlength="120" placeholder="Message room..." class="flex-1 bg-slate-950 border border-slate-700 rounded-full px-3 py-1.5 text-xs text-white" autocomplete="off" />
            <button type="submit" class="px-3.5 py-1.5 rounded-full bg-indigo-600 text-white text-xs font-extrabold flex items-center gap-1 cursor-pointer">${ico("send")}</button>
          </form>
        </div>
      ` : ``;
    } else if (activeTab === "radio") {
      bodyHtml = `
        <div class="space-y-3">
                    <div class="grid grid-cols-2 gap-2">
            <button type="button" data-rad="lofi" class="gw-rad-btn py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-sky-400 text-xs font-extrabold text-white flex items-center justify-center gap-1.5 cursor-pointer">${ico("headphones", "gw-ico-sm text-sky-300")} Lo-Fi Chill</button>
            <button type="button" data-rad="synth" class="gw-rad-btn py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-pink-400 text-xs font-extrabold text-white flex items-center justify-center gap-1.5 cursor-pointer">${ico("graphic_eq", "gw-ico-sm text-pink-300")} Synthwave Beats</button>
          </div>
          <button type="button" id="gwPickMp3Btn" class="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-sky-300 flex items-center justify-center gap-1.5 cursor-pointer">${ico("audio_file")} Play Audio from Device</button>
          <button type="button" id="gwStopRadioBtn" class="w-full py-2 rounded-xl bg-rose-600/20 text-rose-300 text-xs font-bold cursor-pointer">Stop Radio</button>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-400/30">
          <span class="text-xs font-bold text-amber-200">Your Coin Balance</span>
          <span id="gwShopCoinBalance" class="text-sm font-black text-amber-300">${curCoins} Coins</span>
        </div>
        <div class="space-y-2 max-h-[50dvh] overflow-y-auto pr-1">
          ${SHOP_ITEMS.map((it) => {
            const has = owned.includes(it.id);
            const eq = has && isItemEquipped(it);
            return `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                <div class="min-w-0">
                  <div class="text-xs font-extrabold text-white truncate">${esc(it.name)}</div>
                  <div class="text-[10px] text-slate-400 truncate">${esc(it.desc)}</div>
                </div>
                <button type="button" data-shop-id="${esc(it.id)}" class="gw-shop-buy shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-extrabold ${eq ? "bg-rose-600 text-white" : (has ? "bg-emerald-600 text-white" : "bg-amber-500 text-slate-950")} cursor-pointer">
                  ${eq ? "Unequip" : (has ? "Equip" : `${it.price} Coins`)}
                </button>
              </div>
            `;
          }).join("")}
        </div>
      `;
    }

    m.innerHTML = `
      <div class="${isFullScreenRoom ? "gw-vr-fullscreen-shell p-3 gap-2.5" : "w-full max-w-md rounded-2xl bg-[#0b1120] border border-slate-700 p-4 space-y-3 shadow-2xl"}">
        <div class="flex items-center justify-between shrink-0">
          <h3 class="text-sm font-extrabold text-white">${isFullScreenRoom ? "Voice Room" : (inlineOverlayMode ? "Private Room" : "Radio &amp; Coin Shop")}</h3>
          <div class="flex items-center gap-2">
            <button type="button" id="gwHubCloseBtn" title="${isFullScreenRoom ? "Minimize Room" : "Close"}" class="text-slate-400 hover:text-white font-bold cursor-pointer">${ico(isFullScreenRoom ? "keyboard_arrow_down" : "close")}</button>
          </div>
        </div>
        ${(isFullScreenRoom || inlineOverlayMode) ? "" : `
          <div class="grid grid-cols-2 gap-1.5 shrink-0">
            <button type="button" data-htab="radio" class="gw-htab py-1.5 rounded-xl text-xs font-extrabold ${activeTab === "radio" ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300"} cursor-pointer">Lo-Fi Radio</button>
            <button type="button" data-htab="shop" class="gw-htab py-1.5 rounded-xl text-xs font-extrabold ${activeTab === "shop" ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300"} cursor-pointer">Coin Shop</button>
          </div>
        `}
        ${bodyHtml}
        ${inlineOverlayMode === "rename_room" ? `
          <div class="gw-vr-pop-overlay">
            <div class="gw-vr-pop-card space-y-3">
              <div class="text-sm font-extrabold text-white flex items-center gap-2">${ico("edit", "gw-ico-sm text-sky-400")} Rename Voice Room</div>
              <form id="gwVrRenameForm" class="space-y-3">
                <input id="gwVrRenameInp" type="text" maxlength="32" value="${esc(partyRoomTitle)}" placeholder="Enter room name..." class="w-full bg-slate-950 border border-slate-700 focus:border-sky-400 rounded-xl px-3 py-2.5 text-xs text-white outline-none" required />
                <div class="flex gap-2">
                  <button type="button" id="gwVrCancelPwBtn" class="flex-1 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer">Cancel</button>
                  <button type="submit" class="flex-1 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 text-white text-xs font-extrabold cursor-pointer">Save</button>
                </div>
              </form>
            </div>
          </div>
        ` : (inlineOverlayMode === "set_lock" ? `
          <div class="gw-vr-pop-overlay">
            <div class="gw-vr-pop-card space-y-3">
              <div class="text-sm font-extrabold text-white flex items-center gap-2">${ico("lock", "gw-ico-sm text-rose-400")} Lock as Private Room</div>
              <form id="gwVrSetPwForm" class="space-y-3">
                <input id="gwVrSetPwInp" type="password" minlength="3" maxlength="20" placeholder="Enter room password..." class="w-full bg-slate-950 border border-slate-700 focus:border-rose-400 rounded-xl px-3 py-2.5 text-xs text-white outline-none" required />
                <div class="flex gap-2">
                  <button type="button" id="gwVrCancelPwBtn" class="flex-1 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer">Cancel</button>
                  <button type="submit" class="flex-1 py-2 rounded-xl bg-rose-600 text-white text-xs font-extrabold cursor-pointer">Lock</button>
                </div>
              </form>
            </div>
          </div>
        ` : (inlineOverlayMode && inlineOverlayMode.type === "enter_pw" ? `
          <div class="gw-vr-pop-overlay">
            <div class="gw-vr-pop-card space-y-3">
              <div class="text-sm font-extrabold text-white flex items-center gap-2">${ico("lock", "gw-ico-sm text-amber-400")} Private Room #${esc(inlineOverlayMode.code)}</div>
              ${inlineOverlayMode.err ? `<div class="text-[11px] font-bold text-rose-400">${esc(inlineOverlayMode.err)}</div>` : ""}
              <form id="gwVrEnterPwForm" class="space-y-3">
                <input id="gwVrEnterPwInp" type="password" maxlength="20" placeholder="Room password..." class="w-full bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl px-3 py-2.5 text-xs text-white outline-none" required />
                <div class="flex gap-2">
                  <button type="button" id="gwVrCancelPwBtn" class="flex-1 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer">Cancel</button>
                  <button type="submit" class="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold cursor-pointer">Enter</button>
                </div>
              </form>
            </div>
          </div>
        ` : ""))}
      </div>
    `;
    m.classList.remove("hidden");
    updateReturnPill();

    m.onclick = (ev) => { if (ev.target === m) { m.classList.add("hidden"); updateReturnPill(); } };
    m.querySelector("#gwHubCloseBtn").onclick = () => { m.classList.add("hidden"); updateReturnPill(); };
    m.querySelectorAll(".gw-htab").forEach((b) => {
      b.onclick = () => { activeTab = b.getAttribute("data-htab"); renderModal(); };
    });

    if (activeTab === "party") {
      if (partyRoomCode) {
        renderSeatsGrid();
        const feed = document.getElementById("gwVrChatFeed");
        if (feed) {
          feed.innerHTML = "";
          roomChatLog.forEach((l) => {
            const div = document.createElement("div");
            div.className = "gw-vr-chat-line";
            div.innerHTML = l.isSystem
              ? `<span class="text-amber-300 font-semibold">${esc(l.text)}</span>`
              : `<b class="text-sky-300 mr-1">${esc(l.sender)}</b><span>${esc(l.text)}</span>`;
            feed.appendChild(div);
          });
          feed.scrollTop = feed.scrollHeight;
        }
        const rnBtn = m.querySelector("#gwVrRenameBtn");
        if (rnBtn) rnBtn.onclick = () => {
          if (!isHost()) return;
          inlineOverlayMode = "rename_room";
          renderModal();
        };
        const shBtn = m.querySelector("#gwVrShareBtn");
        if (shBtn) shBtn.onclick = shareRoomToChat;

        const lrBtn = m.querySelector("#gwVrLockRoomBtn");
        if (lrBtn) lrBtn.onclick = () => {
          if (!isHost() || !partyRoomCode) return;
          if (roomLocked) {
            const database = ensureDb();
            roomLocked = false;
            roomPasswordHash = "";
            if (database) remove(ref(database, `private_chats/party_${partyRoomCode}/security`)).catch(() => {});
            appendRoomChatLine("", "Host unlocked the room (Public by Code).", true);
            renderModal();
          } else {
            inlineOverlayMode = "set_lock";
            renderModal();
          }
        };

        const twBtn = m.querySelector("#gwVrToggleWatchBtn");
        if (twBtn) twBtn.onclick = () => {
          watchPanelOpen = !watchPanelOpen;
          const col = document.getElementById("gwVrWatchCollapse");
          if (col) col.classList.toggle("hidden", !watchPanelOpen);
          twBtn.className = `px-2.5 py-1.5 rounded-xl ${watchPanelOpen ? "bg-indigo-600 text-white" : "bg-slate-800 text-sky-300"} text-[11px] font-bold flex items-center gap-1 cursor-pointer`;
          renderSeatsGrid();
        };
        const stBtn = m.querySelector("#gwVrStandBtn");
        if (stBtn) stBtn.onclick = standUpFromSeat;

        const permBtn = m.querySelector("#gwGuestWatchPermBtn");
        if (permBtn) permBtn.onclick = () => {
          if (!isHost() || !partyRoomCode) return;
          const database = ensureDb();
          allowGuestWatch = !allowGuestWatch;
          if (database) {
            set(ref(database, `private_chats/party_${partyRoomCode}/allowGuestWatch`), allowGuestWatch).catch(() => {});
          }
          renderModal();
        };

        m.querySelectorAll(".gw-vr-react-btn").forEach((rb) => {
          rb.onclick = () => {
            const iconName = rb.getAttribute("data-ricon");
            const color = rb.getAttribute("data-rcolor");
            spawnFloatingReaction(iconName, color);
            broadcastRoomP2P({ t: "react", icon: iconName, color });
          };
        });
        const chatForm = m.querySelector("#gwVrChatForm");
        if (chatForm) chatForm.onsubmit = (ev) => {
          ev.preventDefault();
          const inp = m.querySelector("#gwVrChatInp");
          const txt = inp ? inp.value.trim() : "";
          if (!txt) return;
          appendRoomChatLine(getMyName(), txt, false);
          broadcastRoomP2P({ t: "chat", from: getMyName(), text: txt });
          inp.value = "";
        };
      }

      if (activeWatchVideoId) renderWatchVideo(activeWatchVideoId);

      const cancelPwBtn = m.querySelector("#gwVrCancelPwBtn");
      if (cancelPwBtn) cancelPwBtn.onclick = () => { inlineOverlayMode = null; renderModal(); };

      const rnForm = m.querySelector("#gwVrRenameForm");
      if (rnForm) {
        const rnInp = m.querySelector("#gwVrRenameInp");
        if (rnInp) setTimeout(() => { rnInp.focus(); rnInp.select(); }, 40);
        rnForm.onsubmit = (ev) => {
          ev.preventDefault();
          const next = rnInp ? rnInp.value.trim() : "";
          if (!next) return;
          partyRoomTitle = next.slice(0, 32);
          localStorage.setItem("gw_party_room_title", partyRoomTitle);
          inlineOverlayMode = null;
          const database = ensureDb();
          if (database && partyRoomCode) {
            set(ref(database, `private_chats/party_${partyRoomCode}/title`), partyRoomTitle).catch(() => {});
            set(ref(database, `private_chats/party_index/${partyRoomCode}/title`), partyRoomTitle).catch(() => {});
          }
          renderModal();
        };
      }

      const spkBtn = m.querySelector("#gwVrSpeakerBtn");
      if (spkBtn) spkBtn.onclick = () => {
        speakerOn = !speakerOn;
        applySpeakerState();
        renderModal();
      };

      const setPwForm = m.querySelector("#gwVrSetPwForm");
      if (setPwForm) setPwForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const pwInp = m.querySelector("#gwVrSetPwInp");
        const pw = pwInp ? pwInp.value.trim() : "";
        if (pw.length < 3) return toast("Password must be at least 3 characters.");
        const hash = await hashPassword(pw);
        const database = ensureDb();
        roomLocked = true;
        roomPasswordHash = hash;
        inlineOverlayMode = null;
        if (database && partyRoomCode) {
          await set(ref(database, `private_chats/party_${partyRoomCode}/security`), { locked: true, hash }).catch(() => {});
        }
        appendRoomChatLine("", "Host locked this room (Private Mode).", true);
        renderModal();
      };

      const enterPwForm = m.querySelector("#gwVrEnterPwForm");
      if (enterPwForm && inlineOverlayMode && inlineOverlayMode.type === "enter_pw") enterPwForm.onsubmit = (ev) => {
        ev.preventDefault();
        const pwInp = m.querySelector("#gwVrEnterPwInp");
        const pw = pwInp ? pwInp.value.trim() : "";
        joinOrCreateParty(inlineOverlayMode.code, false, pw);
      };


      const lBtn = m.querySelector("#gwPartyLeaveBtn");
      if (lBtn) lBtn.onclick = () => leaveParty(false);
      const muBtn = m.querySelector("#gwPartyMuteBtn");
      if (muBtn) muBtn.onclick = async () => {
        if (isMuted && !partyLocalStream) {
          try {
            partyLocalStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            const track = partyLocalStream.getAudioTracks()[0];
            if (track) {
              Object.values(partyPeers).forEach((pc) => {
                try { pc.addTrack(track, partyLocalStream); } catch (e) {}
              });
            }
          } catch (e) {
            toast("Microphone permission denied.");
            return;
          }
        }
        isMuted = !isMuted;
        if (partyLocalStream) partyLocalStream.getAudioTracks().forEach((t) => { t.enabled = !isMuted; });
        const database = ensureDb();
        const myUid = getMyUid();
        if (database && myUid && partyRoomCode) {
          set(ref(database, `private_chats/party_${partyRoomCode}/members/${myUid}/muted`), isMuted).catch(() => {});
        }
        renderModal();
      };

      const pBtn = m.querySelector("#gwWatchPasteBtn");
      const urlInp = m.querySelector("#gwWatchUrlInp");
      if (pBtn && urlInp) {
        pBtn.onclick = async () => {
          try {
            const clip = await navigator.clipboard.readText();
            if (clip) urlInp.value = clip.trim();
            else toast("Clipboard is empty.");
          } catch (e) {
            urlInp.focus();
            toast("Tap and paste your YouTube link in the box.");
          }
        };
      }

      const wBtn = m.querySelector("#gwWatchPlayBtn");
      if (wBtn && urlInp) {
        wBtn.onclick = () => {
          if (!canControlWatch()) return toast("Only the Host can control Watch Together.");
          const vid = extractYoutubeId(urlInp.value);
          if (!vid) return toast("Enter a valid YouTube link or video ID.");
          renderWatchVideo(vid);
          const database = ensureDb();
          if (database && partyRoomCode) {
            set(ref(database, `private_chats/party_${partyRoomCode}/watch`), { videoId: vid, ts: serverTimestamp() }).catch(() => {});
          }
        };
      }

      const clrBtn = m.querySelector("#gwWatchClearBtn");
      if (clrBtn) {
        clrBtn.onclick = () => {
          if (!canControlWatch()) return toast("Only the Host can stop Watch Together.");
          renderWatchVideo("");
          const database = ensureDb();
          if (database && partyRoomCode) {
            remove(ref(database, `private_chats/party_${partyRoomCode}/watch`)).catch(() => {});
          }
          renderModal();
        };
      }
    } else if (activeTab === "radio") {
      m.querySelectorAll(".gw-rad-btn").forEach((b) => {
        b.onclick = () => startRadio(b.getAttribute("data-rad"));
      });
      m.querySelector("#gwStopRadioBtn").onclick = stopRadio;
      m.querySelector("#gwPickMp3Btn").onclick = () => {
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = "audio/*";
        inp.onchange = () => {
          const f = inp.files && inp.files[0];
          if (!f) return;
          if (!localAudioEl) {
            localAudioEl = document.createElement("audio");
            localAudioEl.loop = true;
          }
          localAudioEl.src = URL.createObjectURL(f);
          startRadio("mp3");
        };
        inp.click();
      };
    } else {
      m.querySelectorAll(".gw-shop-buy").forEach((b) => {
        b.onclick = () => {
          const it = SHOP_ITEMS.find((x) => x.id === b.getAttribute("data-shop-id"));
          if (it) buyOrEquipItem(it);
        };
      });
    }
  }

  /* ==================== 7. CORNER MENU & BOOT ==================== */
  function injectHubButtons() {
    const cornerMenu = document.getElementById("cornerMenuDropdown");
    if (cornerMenu && !document.getElementById("gwMenuPartyShopBtn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "gwMenuPartyShopBtn";
      btn.className = "w-full text-left px-3 py-2.5 rounded-xl text-xs font-extrabold text-emerald-300 hover:bg-emerald-500/15 flex items-center gap-2.5 cursor-pointer";
      btn.innerHTML = `${ico("celebration", "gw-ico-sm text-emerald-300")} <span>Radio &amp; Coin Shop</span>`;
      btn.onclick = () => {
        if (typeof window.closeCornerMenu === "function") window.closeCornerMenu();
        openHubModal(partyRoomCode ? "party" : "radio");
      };
      cornerMenu.appendChild(btn);
    }

    const chatMenu = document.getElementById("chatThreadThreeDotMenu");
    if (chatMenu && !document.getElementById("gwChatHubBtn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "gwChatHubBtn";
      btn.className = "w-full text-left px-3 py-1.5 rounded-xl text-[11px] font-bold text-amber-300 hover:bg-amber-500/15 flex items-center gap-2 cursor-pointer";
      btn.innerHTML = `${ico("storefront", "gw-ico-sm text-amber-300")} Party &amp; Shop`;
      btn.onclick = () => {
        if (typeof window.closeChatThreadThreeDotMenu === "function") window.closeChatThreadThreeDotMenu();
        openHubModal("shop");
      };
      chatMenu.appendChild(btn);
    }
  }

  function boot() {
    injectHubButtons();
    injectArcadeSwitcher();
    applyEquippedCosmetics();
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      injectHubButtons();
      injectArcadeSwitcher();
      applyEquippedCosmetics();
      if (tries > 20) clearInterval(iv);
    }, 600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
