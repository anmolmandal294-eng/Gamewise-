/* ============================================================================
 * GameWise Party, Radio & Coin Shop  v105.0.0
 * ----------------------------------------------------------------------------
 * Standalone modular hub (accessible from Corner Menu & Chat Options):
 *  - 4-Player Voice Party Room (WebRTC P2P Mesh Audio, 0% media DB load)
 *  - Watch Together inside Voice Party (YouTube Sync)
 *  - Built-in Lo-Fi & Gaming Beats Radio (100% Web Audio API + local MP3, 0% DB)
 *  - Coin Shop: Chat Themes, Animated Avatar Frames, Glowing Name & Boss Entry
 * Zero changes to Home Screen, Bottom Nav, app.js, or styles.css.
 * ========================================================================== */

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase, ref, set, remove, get, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

(function () {
  if (window.__gwPartyLoaded) return;
  window.__gwPartyLoaded = true;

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

  let db = null;
  let activeTab = "party";
  let partyRoomCode = null;
  let partyLocalStream = null;
  let partyPeers = {}; // peerUid -> RTCPeerConnection
  let unsubPartyRoom = null;
  let isMuted = false;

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

  /* ==================== 1. AVATAR FRAMES & BOSS ENTRY ==================== */
  function getOwnedItems() {
    try { return JSON.parse(localStorage.getItem("gw_owned_shop") || "[]"); } catch (e) { return []; }
  }

  function applyEquippedCosmetics() {
    const frame = localStorage.getItem("gw_eq_frame") || "";
    const glow = localStorage.getItem("gw_eq_name_glow") === "1";
    const avIds = ["myProfileAvatar", "chatRoomAvatar", "headerProfileAvatar"];
    avIds.forEach((id) => {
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
    b.innerText = `⚡ ${name || getMyName()} entered the Arena!`;
    document.body.appendChild(b);
    setTimeout(() => { if (b.parentNode) b.remove(); }, 2700);
  }

  /* ==================== 2. BUILT-IN LO-FI & GAMING BEATS RADIO ==================== */
  function ensureRadioMiniBar() {
    let bar = document.getElementById("gwRadioMiniBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "gwRadioMiniBar";
      bar.className = "hidden";
      bar.innerHTML = `
        <span class="text-xs font-extrabold text-sky-300" id="gwRadioMiniLabel">🎧 Lo-Fi</span>
        <button type="button" id="gwRadioMiniToggle" class="px-2.5 py-1 rounded-full bg-sky-600 text-white text-[10px] font-black cursor-pointer">Play</button>
        <button type="button" id="gwRadioMiniClose" class="text-slate-400 hover:text-white text-xs font-bold cursor-pointer">✕</button>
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
    const bar = ensureRadioMiniBar();
    bar.classList.remove("hidden");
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
    if (lbl) lbl.innerText = radioPreset === "synth" ? "⚡ Synth" : radioPreset === "mp3" ? "🎵 Local MP3" : "🎧 Lo-Fi";
    if (tgl) tgl.innerText = radioPlaying ? "Pause" : "Play";
  }

  /* ==================== 3. 4-PLAYER VOICE PARTY & WATCH TOGETHER ==================== */
  function extractYoutubeId(url) {
    const m = String(url || "").match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{11})/);
    return m ? m[1] : (/^[A-Za-z0-9_-]{11}$/.test(String(url || "").trim()) ? String(url).trim() : null);
  }

  async function joinOrCreateParty(code) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid) return toast("Sign in first to join a Voice Party.");
    const cleanCode = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8)
      || ("GW" + Math.random().toString(36).slice(2, 6).toUpperCase());

    await leaveParty(true);
    partyRoomCode = cleanCode;

    try {
      partyLocalStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (e) {
      partyLocalStream = null;
      toast("Mic permission denied — joined in listen/watch mode.");
    }

    const meRef = ref(database, `private_chats/party_${cleanCode}/members/${myUid}`);
    await set(meRef, { uid: myUid, name: getMyName(), ts: serverTimestamp() });
    onDisconnect(meRef).remove().catch(() => {});

    showBossEntry(getMyName());

    unsubPartyRoom = onValue(ref(database, `private_chats/party_${cleanCode}`), (snap) => {
      if (!snap.exists()) return;
      const room = snap.val() || {};
      const members = room.members || {};
      const watch = room.watch || null;
      renderPartyState(cleanCode, members, watch);
      syncPartyAudioPeers(cleanCode, members);
    });
    renderModal();
  }

  async function leaveParty(silent) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (typeof unsubPartyRoom === "function") { try { unsubPartyRoom(); } catch (e) {} }
    unsubPartyRoom = null;
    Object.values(partyPeers).forEach((pc) => { try { pc.close(); } catch (e) {} });
    partyPeers = {};
    if (partyLocalStream) {
      partyLocalStream.getTracks().forEach((t) => t.stop());
      partyLocalStream = null;
    }
    if (database && myUid && partyRoomCode) {
      remove(ref(database, `private_chats/party_${partyRoomCode}/members/${myUid}`)).catch(() => {});
    }
    document.querySelectorAll("audio[data-gw-party-audio]").forEach((a) => a.remove());
    partyRoomCode = null;
    if (!silent) renderModal();
  }

  function syncPartyAudioPeers(code, members) {
    const database = ensureDb();
    const myUid = getMyUid();
    if (!database || !myUid) return;
    const uids = Object.keys(members || {}).slice(0, 4);
    uids.forEach(async (peerUid) => {
      if (peerUid === myUid || partyPeers[peerUid]) return;
      if (myUid < peerUid) {
        // Initiate WebRTC P2P offer
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        partyPeers[peerUid] = pc;
        if (partyLocalStream) {
          partyLocalStream.getTracks().forEach((t) => pc.addTrack(t, partyLocalStream));
        }
        pc.ontrack = (ev) => attachPartyRemoteAudio(peerUid, ev.streams[0]);
        try {
          const offer = await pc.createOffer({ offerToReceiveAudio: true });
          await pc.setLocalDescription(offer);
          await new Promise((r) => setTimeout(r, 1200));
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
        // Answerer listens for offer
        const sigId = `${peerUid}_${myUid}`;
        onValue(ref(database, `private_chats/party_${code}/sig/${sigId}/offer`), async (s) => {
          if (!s.exists() || partyPeers[peerUid]) return;
          const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
          partyPeers[peerUid] = pc;
          if (partyLocalStream) {
            partyLocalStream.getTracks().forEach((t) => pc.addTrack(t, partyLocalStream));
          }
          pc.ontrack = (ev) => attachPartyRemoteAudio(peerUid, ev.streams[0]);
          try {
            await pc.setRemoteDescription(s.val());
            const ans = await pc.createAnswer();
            await pc.setLocalDescription(ans);
            await new Promise((r) => setTimeout(r, 1200));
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
    a.srcObject = stream;
  }

  function renderPartyState(code, members, watch) {
    const listEl = document.getElementById("gwPartyMembersList");
    if (listEl) {
      const entries = Object.values(members || {}).slice(0, 4);
      listEl.innerHTML = entries.map((m) => `
        <div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800">
          <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
          <span class="text-xs font-bold text-white truncate">${esc(m.name || "Player")}</span>
        </div>
      `).join("");
    }
    const ytWrap = document.getElementById("gwWatchFrameWrap");
    if (ytWrap && watch && watch.videoId) {
      if (ytWrap.dataset.vid !== watch.videoId) {
        ytWrap.dataset.vid = watch.videoId;
        ytWrap.innerHTML = `<iframe class="w-full aspect-video rounded-xl border border-white/10" src="https://www.youtube.com/embed/${esc(watch.videoId)}?autoplay=1&rel=0" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
      }
    }
  }

  /* ==================== 4. COIN SHOP ==================== */
  async function buyOrEquipItem(item) {
    const owned = getOwnedItems();
    const isOwned = owned.includes(item.id);
    if (!isOwned) {
      const database = ensureDb();
      const myUid = getMyUid();
      if (!database || !myUid) return toast("Sign in to buy from the Coin Shop.");
      try {
        const wRef = ref(database, `player_wallets/${myUid}`);
        const snap = await get(wRef);
        const wData = snap.exists() ? (snap.val() || {}) : {};
        const coins = Number(wData.coins || 0);
        if (coins < item.price) return toast(`Need ${item.price} Coins (You have ${coins}).`);
        const nextCoins = coins - item.price;
        await set(wRef, { ...wData, coins: nextCoins, updatedAt: Date.now() });
        const hc = document.getElementById("headerCoinCount");
        if (hc) hc.innerText = String(nextCoins);
        owned.push(item.id);
        localStorage.setItem("gw_owned_shop", JSON.stringify(owned));
        toast(`Unlocked ${item.name}!`);
      } catch (e) {
        return toast("Could not complete purchase.");
      }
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

  /* ==================== 5. HUB MODAL UI ==================== */
  function openHubModal(defaultTab) {
    if (defaultTab) activeTab = defaultTab;
    renderModal();
  }
  window.gwOpenPartyShopHub = openHubModal;

  function renderModal() {
    let m = document.getElementById("gwPartyShopModal");
    if (!m) {
      m = document.createElement("div");
      m.id = "gwPartyShopModal";
      m.className = "fixed inset-0 z-[125] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3";
      document.body.appendChild(m);
    }

    const owned = getOwnedItems();
    let bodyHtml = "";

    if (activeTab === "party") {
      bodyHtml = partyRoomCode ? `
        <div class="space-y-3">
          <div class="flex items-center justify-between bg-slate-900 border border-emerald-500/30 rounded-xl p-3">
            <div>
              <div class="text-[10px] text-emerald-400 font-bold uppercase">Live Voice Party (Max 4)</div>
              <div class="text-sm font-black text-white">Room Code: ${esc(partyRoomCode)}</div>
            </div>
            <div class="flex gap-1.5">
              <button type="button" id="gwPartyMuteBtn" class="px-3 py-1.5 rounded-xl bg-slate-800 text-xs font-bold text-white cursor-pointer">${isMuted ? "Unmute" : "Mute"}</button>
              <button type="button" id="gwPartyLeaveBtn" class="px-3 py-1.5 rounded-xl bg-rose-600 text-xs font-bold text-white cursor-pointer">Leave</button>
            </div>
          </div>
          <div id="gwPartyMembersList" class="grid grid-cols-2 gap-2"></div>
          <div class="pt-2 border-t border-slate-800 space-y-2">
            <div class="text-xs font-extrabold text-sky-300">Watch Together (YouTube Sync)</div>
            <div class="flex gap-2">
              <input id="gwWatchUrlInp" type="text" placeholder="Paste YouTube link..." class="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white" />
              <button type="button" id="gwWatchPlayBtn" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold cursor-pointer">Sync</button>
            </div>
            <div id="gwWatchFrameWrap"></div>
          </div>
        </div>
      ` : `
        <div class="space-y-3">
          <p class="text-xs text-slate-300">Create or join a 4-player Voice Party room (P2P audio) and Watch YouTube Together.</p>
          <button type="button" id="gwCreatePartyBtn" class="w-full py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 text-white text-xs font-extrabold cursor-pointer">Create New Voice Party</button>
          <div class="flex gap-2">
            <input id="gwJoinPartyCodeInp" type="text" maxlength="8" placeholder="Enter Room Code..." class="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white uppercase" />
            <button type="button" id="gwJoinPartyBtn" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold cursor-pointer">Join</button>
          </div>
        </div>
      `;
    } else if (activeTab === "radio") {
      bodyHtml = `
        <div class="space-y-3">
          <p class="text-xs text-slate-300">Built-in client-side background beats (0% database load).</p>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" data-rad="lofi" class="gw-rad-btn py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-sky-400 text-xs font-extrabold text-white cursor-pointer">🎧 Lo-Fi Chill</button>
            <button type="button" data-rad="synth" class="gw-rad-btn py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-pink-400 text-xs font-extrabold text-white cursor-pointer">⚡ Synthwave Beats</button>
          </div>
          <button type="button" id="gwPickMp3Btn" class="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-sky-300 cursor-pointer">Play MP3 from Phone</button>
          <button type="button" id="gwStopRadioBtn" class="w-full py-2 rounded-xl bg-rose-600/20 text-rose-300 text-xs font-bold cursor-pointer">Stop Radio</button>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="space-y-2 max-h-[55dvh] overflow-y-auto pr-1">
          ${SHOP_ITEMS.map((it) => {
            const has = owned.includes(it.id);
            return `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                <div class="min-w-0">
                  <div class="text-xs font-extrabold text-white truncate">${esc(it.name)}</div>
                  <div class="text-[10px] text-slate-400 truncate">${esc(it.desc)}</div>
                </div>
                <button type="button" data-shop-id="${esc(it.id)}" class="gw-shop-buy shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-extrabold ${has ? "bg-emerald-600 text-white" : "bg-amber-500 text-slate-950"} cursor-pointer">
                  ${has ? "Equip" : `${it.price} Coins`}
                </button>
              </div>
            `;
          }).join("")}
        </div>
      `;
    }

    m.innerHTML = `
      <div class="w-full max-w-md rounded-2xl bg-[#0b1120] border border-slate-700 p-4 space-y-3 shadow-2xl">
        <div class="flex items-center justify-between">
          <h3 class="text-sm font-extrabold text-white">Party, Radio &amp; Shop</h3>
          <button type="button" id="gwHubCloseBtn" class="text-slate-400 hover:text-white font-bold cursor-pointer">✕</button>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <button type="button" data-htab="party" class="gw-htab py-1.5 rounded-xl text-xs font-extrabold ${activeTab === "party" ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300"} cursor-pointer">Voice Party</button>
          <button type="button" data-htab="radio" class="gw-htab py-1.5 rounded-xl text-xs font-extrabold ${activeTab === "radio" ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300"} cursor-pointer">Lo-Fi Radio</button>
          <button type="button" data-htab="shop" class="gw-htab py-1.5 rounded-xl text-xs font-extrabold ${activeTab === "shop" ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300"} cursor-pointer">Coin Shop</button>
        </div>
        ${bodyHtml}
      </div>
    `;
    m.classList.remove("hidden");

    m.querySelector("#gwHubCloseBtn").onclick = () => m.classList.add("hidden");
    m.querySelectorAll(".gw-htab").forEach((b) => {
      b.onclick = () => { activeTab = b.getAttribute("data-htab"); renderModal(); };
    });

    if (activeTab === "party") {
      const cBtn = m.querySelector("#gwCreatePartyBtn");
      if (cBtn) cBtn.onclick = () => joinOrCreateParty("");
      const jBtn = m.querySelector("#gwJoinPartyBtn");
      if (jBtn) jBtn.onclick = () => joinOrCreateParty(m.querySelector("#gwJoinPartyCodeInp").value);
      const lBtn = m.querySelector("#gwPartyLeaveBtn");
      if (lBtn) lBtn.onclick = () => leaveParty(false);
      const muBtn = m.querySelector("#gwPartyMuteBtn");
      if (muBtn) muBtn.onclick = () => {
        isMuted = !isMuted;
        if (partyLocalStream) partyLocalStream.getAudioTracks().forEach((t) => { t.enabled = !isMuted; });
        muBtn.innerText = isMuted ? "Unmute" : "Mute";
      };
      const wBtn = m.querySelector("#gwWatchPlayBtn");
      if (wBtn) wBtn.onclick = () => {
        const vid = extractYoutubeId(m.querySelector("#gwWatchUrlInp").value);
        const database = ensureDb();
        if (!vid || !database || !partyRoomCode) return toast("Enter a valid YouTube URL.");
        set(ref(database, `private_chats/party_${partyRoomCode}/watch`), { videoId: vid, ts: serverTimestamp() }).catch(() => {});
      };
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
          ensureRadioMiniBar().classList.remove("hidden");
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

  /* ==================== 6. CORNER MENU & BOOT ==================== */
  function injectHubButtons() {
    const cornerMenu = document.getElementById("cornerMenuDropdown");
    if (cornerMenu && !document.getElementById("gwMenuPartyShopBtn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "gwMenuPartyShopBtn";
      btn.className = "w-full text-left px-3 py-2.5 rounded-xl text-xs font-extrabold text-emerald-300 hover:bg-emerald-500/15 flex items-center gap-2.5 cursor-pointer";
      btn.innerHTML = `<span class="gw-ico gw-ico-sm text-emerald-300" aria-hidden="true">celebration</span> <span>Party, Radio &amp; Shop</span>`;
      btn.onclick = () => {
        if (typeof window.closeCornerMenu === "function") window.closeCornerMenu();
        openHubModal("party");
      };
      cornerMenu.appendChild(btn);
    }

    const chatMenu = document.getElementById("chatThreadThreeDotMenu");
    if (chatMenu && !document.getElementById("gwChatHubBtn")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "gwChatHubBtn";
      btn.className = "w-full text-left px-3 py-1.5 rounded-xl text-[11px] font-bold text-amber-300 hover:bg-amber-500/15 flex items-center gap-2 cursor-pointer";
      btn.innerHTML = `<span class="gw-ico gw-ico-sm text-amber-300" aria-hidden="true">storefront</span> Party &amp; Shop`;
      btn.onclick = () => {
        if (typeof window.closeChatThreadThreeDotMenu === "function") window.closeChatThreadThreeDotMenu();
        openHubModal("shop");
      };
      chatMenu.appendChild(btn);
    }
  }

  function boot() {
    injectHubButtons();
    applyEquippedCosmetics();
    let tries = 0;
    const iv = setInterval(() => {
      tries++;
      injectHubButtons();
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
