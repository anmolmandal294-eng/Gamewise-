/* ============================================================================
 * GameWise Calls  v64.0.0
 * ----------------------------------------------------------------------------
 * 1:1 voice / video calling for chat (private messages) and in-game.
 *
 * DESIGN RULES (जान-बूझकर ऐसे बनाया गया है):
 *   - Media NEVER touches the database. Audio/video is pure WebRTC P2P.
 *   - No recording, no history, no transcripts, no media server, no logs in DB.
 *   - Signaling is ephemeral: 2 tiny writes per call, and BOTH sides' nodes are
 *     removed the moment the call ends (plus onDisconnect, so a crashed/killed
 *     tab cleans itself up even if the app never runs again).
 *   - ICE is non-trickle: candidates are inside the SDP, so there is NO
 *     per-candidate write storm (that is what usually melts a Realtime DB).
 *   - CallBrain ("AI manager") keeps it smooth: one call at a time, auto ring
 *     timeout, stale-node sweep, network watchdog (auto audio-only on weak
 *     network), auto-mute in background, auto cleanup on exit.
 *
 * DB shape (only while a call is being set up / running):
 *   calls/<calleeUid>/<callId> = {fromUid, fromName, kind, ctx, roomId,
 *                                 state:"ringing", offer:{type,sdp}, createdAt}
 *   calls/<callerUid>/<callId> = {fromUid, fromName, state:"accepted",
 *                                 answer:{type,sdp}, createdAt}
 *                             | {state:"declined"|"ended", reason, createdAt}
 * => deleted at the end. Nothing is left behind.
 * ========================================================================== */

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase, ref, set, remove, get, onValue, onDisconnect, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const VERSION = "65.0.0";
const RING_TIMEOUT_MS = 35000;      // nobody answered -> auto cancel
const STALE_MS = 120000;            // crashed peer leftover -> sweep
const MAX_CALL_MS = 45 * 60 * 1000; // hard cap, keeps devices/DB healthy
const NET_TICK_MS = 4000;
const ICE_WAIT_MS = 3200;

const STUN = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" }
];

/* ------------------------------------------------------------------ state -- */
const S = {
  ready: false,
  uid: null,
  db: null,
  auth: null,
  inboxRef: null,
  inboxUnsub: null,
  phase: "idle",            // idle | outgoing | incoming | active
  role: null,               // caller | callee
  callId: null,
  peerUid: null,
  peerName: "",
  kind: "voice",            // voice | video
  ctx: "chat",              // chat | game
  roomId: null,
  pc: null,
  localStream: null,
  remoteStream: null,
  startedAt: 0,
  muted: false,
  camOff: false,
  autoMuted: false,
  iceRestarts: 0,
  degraded: false,
  badNetTicks: 0,
  goodNetTicks: 0,
  renegotiating: false,
  endedReason: "",
  pendingOffer: null,
  pendingPeer: null,
  timers: { ring: null, tick: null, stats: null, sweep: null, disc: null },
  disconnects: [],
  seenIncoming: new Set(),
  stats: { calls: 0, answered: 0, declined: 0, failed: 0, repairs: 0, lastNet: null }
};

const els = {};
const br = () => (typeof window !== "undefined" ? window.GameWiseCallHost || null : null);

/* ------------------------------------------------------------------ utils -- */
function toast(msg) {
  try {
    const b = br();
    if (b && typeof b.toast === "function") return b.toast(msg);
  } catch (e) {}
  try {
    const el = document.getElementById("gwToast");
    if (!el) return;
    el.innerText = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 3400);
  } catch (e) {}
}
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function initials(name) {
  const parts = String(name || "P").trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0] || "P").join("").toUpperCase();
}
function newCallId() {
  return "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}
function isSupported() {
  return (
    typeof RTCPeerConnection !== "undefined" &&
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function"
  );
}
function clearTimer(k) {
  if (S.timers[k]) {
    clearTimeout(S.timers[k]);
    clearInterval(S.timers[k]);
    S.timers[k] = null;
  }
}
function resetDisconnects() {
  S.disconnects.forEach((d) => {
    try { d.cancel(); } catch (e) {}
  });
  S.disconnects = [];
}

/* --------------------------------------------------------------- firebase -- */
function boot() {
  try {
    if (getApps().length) S.db = getDatabase(getApp());
    else return setTimeout(boot, 400);
    S.auth = getAuth(getApp());
  } catch (e) {
    return setTimeout(boot, 800);
  }
  const attach = (u) => {
    if (!u || !u.uid) return;
    if (S.uid === u.uid && S.inboxUnsub) return;
    if (S.inboxUnsub) {
      try { S.inboxUnsub(); } catch (e) {}
      S.inboxUnsub = null;
    }
    S.uid = u.uid;
    S.ready = true;
    watchInbox();
    startSweeper();
  };
  if (S.auth.currentUser) attach(S.auth.currentUser);
  onAuthStateChanged(S.auth, (u) => { if (u) attach(u); });
}

function watchInbox() {
  if (!S.db || !S.uid) return;
  S.inboxRef = ref(S.db, "calls/" + S.uid);
  S.inboxUnsub = onValue(S.inboxRef, (snap) => {
    const val = snap.val() || {};
    Object.keys(val).forEach((id) => handleInboxEntry(id, val[id] || {}));
  }, () => {});
}

function handleInboxEntry(id, node) {
  if (!node || typeof node !== "object") return;
  const state = node.state || "ringing";
  const from = node.fromUid || "";
  if (!from || from === S.uid) return;

  // Caller side: our outgoing call got answered / declined / ended.
  if (S.callId === id && S.role === "caller") {
    if (state === "accepted" && node.answer && S.phase === "outgoing") {
      applyAnswer(node.answer, from, node.fromName);
      return;
    }
    if (state === "declined") {
      finishCall(node.reason === "busy" ? "busy" : "declined", true);
      return;
    }
    if (state === "renegotiate_answer" && node.answer && S.pc) {
      try {
        S.pc.setRemoteDescription(new RTCSessionDescription(node.answer)).catch(() => {});
      } catch (e) {}
      return;
    }
    if (state === "ended") {
      finishCall(node.reason || "ended", true);
      return;
    }
    return;
  }

  // Active call ICE restart / renegotiation from peer
  if (S.callId === id && state === "renegotiate" && node.offer && S.pc) {
    (async () => {
      try {
        await S.pc.setRemoteDescription(new RTCSessionDescription(node.offer));
        const ans = await S.pc.createAnswer();
        await S.pc.setLocalDescription(ans);
        await waitForIce(S.pc);
        await set(ref(S.db, "calls/" + from + "/" + id), {
          fromUid: S.uid,
          toUid: from,
          state: "renegotiate_answer",
          answer: { type: "answer", sdp: S.pc.localDescription && S.pc.localDescription.sdp },
          createdAt: Date.now()
        });
      } catch (e) {}
    })();
    return;
  }

  // Callee side: a new incoming ring.
  if (state === "ringing" && node.offer && node.offer.sdp) {
    // अपनी ही चालू कॉल का ring node दोबारा मिले तो ignore करें, वरना
    // accept के बाद ऐप खुद को "busy" बताकर call काट देता था.
    if (S.callId === id) return;
    if (S.phase !== "idle") {
      // Already busy -> politely tell the caller and delete their node.
      declineRemote(id, from, "busy");
      return;
    }
    if (S.seenIncoming.has(id)) return;
    S.seenIncoming.add(id);
    S.incoming = { id, from, name: node.fromName || "Player", kind: node.kind === "video" ? "video" : "voice", ctx: node.ctx || "chat", roomId: node.roomId || null, offer: node.offer };
    S.callId = id;
    S.peerUid = from;
    S.peerName = node.fromName || "Player";
    S.kind = node.kind === "video" ? "video" : "voice";
    S.ctx = node.ctx || "chat";
    S.roomId = node.roomId || null;
    S.role = "callee";
    S.phase = "incoming";
    showRing();
    armRingTimeout();
    return;
  }

  // Stale leftovers (crash): sweep by age.
  const age = Date.now() - Number(node.createdAt || 0);
  if (age > STALE_MS) removePath("calls/" + S.uid + "/" + id);
}

function removePath(path) {
  if (!S.db) return;
  try { remove(ref(S.db, path)).catch(() => {}); } catch (e) {}
}

/* ---------------------------------------------------------------- calling -- */
function showRing() {
  ensureUi();
  const inc = S.incoming || {};
  els.ringName.textContent = inc.name || "Player";
  els.ringSub.textContent = (inc.kind === "video" ? "📹 Incoming video call" : "📞 Incoming voice call") + (inc.ctx === "game" ? " · in game" : "");
  els.ringAvatar.textContent = initials(inc.name);
  els.ring.classList.remove("hidden");
  ringtone(true);
  try { if (navigator.vibrate) navigator.vibrate([220, 140, 220]); } catch (e) {}
}

function hideRing() {
  if (els.ring) els.ring.classList.add("hidden");
  ringtone(false);
}

function armRingTimeout() {
  clearTimer("ring");
  S.timers.ring = setTimeout(() => {
    if (S.phase === "incoming") {
      declineRemote(S.callId, S.peerUid, "missed");
      toast("Call missed — no answer");
      finishCall("missed", true, true);
    } else if (S.phase === "outgoing") {
      finishCall("no-answer", true);
    }
  }, RING_TIMEOUT_MS);
}

export async function startCall(opts) {
  if (!isSupported()) return toast("Calls are not supported in this browser");
  if (!S.ready) return toast("Still connecting. Try again in a moment.");
  if (S.phase !== "idle") return toast("A call is already in progress");
  const peerUid = opts && opts.uid;
  const peerName = (opts && opts.name) || "Player";
  if (!peerUid || peerUid === S.uid) return toast("A call needs another player");

  S.role = "caller";
  S.peerUid = peerUid;
  S.peerName = peerName;
  S.kind = opts.kind === "video" ? "video" : "voice";
  S.ctx = opts.ctx === "game" ? "game" : "chat";
  S.roomId = opts.roomId || null;
  S.callId = newCallId();
  S.phase = "outgoing";
  S.stats.calls++;

  ensureUi();
  showBar("Calling " + peerName + "…");

  try {
    await openMedia(S.kind);
    if (S.phase !== "outgoing") return; // cancelled while permission prompt was open
    const pc = newPeer();
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: S.kind === "video"
    });
    await pc.setLocalDescription(offer);
    await waitForIce(pc);
    const sdp = pc.localDescription && pc.localDescription.sdp;
    await set(ref(S.db, "calls/" + peerUid + "/" + S.callId), {
      fromUid: S.uid,
      toUid: peerUid,
      fromName: (br() && br().myName && br().myName()) || "Player",
      kind: S.kind,
      ctx: S.ctx,
      roomId: S.roomId || null,
      state: "ringing",
      offer: { type: "offer", sdp },
      createdAt: Date.now(),
      ts: serverTimestamp()
    });
    armDisconnectCleanup();
    armRingTimeout();
    updateBar();
  } catch (err) {
    S.stats.failed++;
    S.lastError = errCode(err);
    finishCall(callFailReason(err), true);
  }
}

function errCode(err) {
  if (!err) return "";
  return String(err.code || err.name || err.message || "error").slice(0, 60);
}
function callFailReason(err) {
  const name = (err && err.name) || "";
  const code = errCode(err);
  if (name === "NotAllowedError" || name === "SecurityError") return "permission";
  if (/permission_denied/i.test(code)) {
    try {
      console.warn("[GameWise Calls] permission_denied on calls/* — the deployed Realtime Database rules do not allow calls yet. " +
        "Publish site/database.rules.json: Firebase Console → Realtime Database → Rules → paste → Publish.");
    } catch (e) {}
    return "rules";
  }
  if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError") return "mic-device";
  return "failed";
}

export async function acceptCall() {
  if (S.phase !== "incoming" || !S.incoming) return;
  const inc = S.incoming;
  hideRing();
  clearTimer("ring");
  S.phase = "active";
  S.stats.answered++;
  S.seenIncoming.delete(inc.id);
  // अपना ring node तुरंत हटाएँ: accept के बाद यही node inbox में बचा रह जाता था.
  removePath("calls/" + S.uid + "/" + inc.id);
  ensureUi();
  showBar("Connecting…");
  try {
    await openMedia(inc.kind);
    const pc = newPeer();
    await pc.setRemoteDescription(new RTCSessionDescription(inc.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIce(pc);
    await set(ref(S.db, "calls/" + inc.from + "/" + inc.id), {
      fromUid: S.uid,
      toUid: inc.from,
      fromName: (br() && br().myName && br().myName()) || "Player",
      state: "accepted",
      answer: { type: "answer", sdp: pc.localDescription && pc.localDescription.sdp },
      createdAt: Date.now(),
      ts: serverTimestamp()
    });
    armDisconnectCleanup();
    startActiveTimers();
    updateBar();
  } catch (err) {
    S.stats.failed++;
    S.lastError = errCode(err);
    const reason = callFailReason(err);
    await reportEnd(inc.from, inc.id, reason);
    finishCall(reason, true);
  }
}

export async function declineCall(reason) {
  if (S.phase !== "incoming") return;
  const inc = S.incoming;
  await declineRemote(S.callId, S.peerUid, reason || "declined");
  hideRing();
  finishCall("declined", true, true);
  if (inc) S.seenIncoming.delete(inc.id);
}

async function declineRemote(callId, peerUid, reason) {
  if (!callId || !peerUid || !S.db) return;
  try {
    await set(ref(S.db, "calls/" + peerUid + "/" + callId), {
      fromUid: S.uid,
      toUid: peerUid,
      state: "declined",
      reason: reason || "declined",
      createdAt: Date.now()
    });
    setTimeout(() => {
      removePath("calls/" + peerUid + "/" + callId);
      removePath("calls/" + S.uid + "/" + callId);
    }, 2500);
  } catch (e) {}
}

async function reportEnd(peerUid, callId, reason) {
  if (!peerUid || !callId || !S.db) return;
  try {
    await set(ref(S.db, "calls/" + peerUid + "/" + callId), {
      fromUid: S.uid,
      toUid: peerUid,
      state: "ended",
      reason: reason || "ended",
      createdAt: Date.now()
    });
    setTimeout(() => removePath("calls/" + peerUid + "/" + callId), 1500);
  } catch (e) {}
}

/* ------------------------------------------------------------------ webrtc -- */
function iceServers() {
  const extra = Array.isArray(window.GW_CALL_ICE) ? window.GW_CALL_ICE : [];
  return { iceServers: STUN.concat(extra), iceCandidatePoolSize: 2, bundlePolicy: "max-bundle" };
}

async function openMedia(kind) {
  if (S.localStream) return S.localStream;
  const constraints = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: kind === "video"
      ? { width: { ideal: 640, max: 854 }, height: { ideal: 480, max: 480 }, frameRate: { ideal: 15, max: 20 }, facingMode: "user" }
      : false
  };
  S.localStream = await navigator.mediaDevices.getUserMedia(constraints);
  return S.localStream;
}

function newPeer() {
  const pc = new RTCPeerConnection(iceServers());
  S.pc = pc;
  S.remoteStream = new MediaStream();
  if (els.remote) els.remote.srcObject = S.remoteStream;
  if (els.local && S.localStream && S.kind === "video") {
    try { els.local.srcObject = S.localStream; els.local.play().catch(() => {}); } catch (e) {}
  }
  // Voice call में remote audio सिर्फ़ hidden <video> पर था; कुछ Android browsers
  // पर वो बजता नहीं, इसलिए dedicated <audio> element को भी दें.
  if (els.audio && S.kind !== "video") { try { els.audio.srcObject = S.remoteStream; els.audio.play().catch(() => {}); } catch (e) {} }

  if (S.localStream) {
    S.localStream.getTracks().forEach((t) => {
      const sender = pc.addTrack(t, S.localStream);
      if (t.kind === "audio") tuneAudioSender(sender);
      if (t.kind === "video") tuneVideoSender(sender);
    });
  }

  pc.ontrack = (ev) => {
    const tracks = ev.streams && ev.streams[0] ? ev.streams[0].getTracks() : [ev.track];
    tracks.forEach((t) => {
      const exists = S.remoteStream.getTracks().some((x) => x.id === t.id);
      if (!exists) {
        try { S.remoteStream.addTrack(t); } catch (e) {}
      }
      if (t.kind === "video") {
        t.onmute = () => {
          const rp = document.getElementById("gwcRemotePausedOverlay");
          if (rp && S.phase === "active") rp.classList.remove("hidden");
        };
        t.onunmute = () => {
          const rp = document.getElementById("gwcRemotePausedOverlay");
          if (rp) rp.classList.add("hidden");
          if (els.remote) {
            els.remote.srcObject = S.remoteStream;
            els.remote.play().catch(() => {});
          }
        };
      }
    });
    if (els.remote) {
      els.remote.srcObject = S.remoteStream;
      els.remote.play().catch(() => {});
    }
    if (els.miniRemote && S.kind === "video") {
      els.miniRemote.srcObject = S.remoteStream;
      els.miniRemote.play().catch(() => {});
    }
    if (els.audio && S.kind !== "video") {
      els.audio.srcObject = S.remoteStream;
      els.audio.play().catch(() => {});
    }
  };

  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === "connected") {
      S.iceRestarts = 0;
      S.renegotiating = false;
      clearTimer("disc");
      startActiveTimers();
      updateBar();
    } else if (st === "failed") {
      if (S.phase === "active" && S.iceRestarts < 2) {
        attemptIceRestart();
      } else {
        S.stats.failed++;
        finishCall("network", true);
      }
    } else if (st === "disconnected") {
      clearTimer("disc");
      S.timers.disc = setTimeout(() => {
        if (S.pc === pc && pc.connectionState !== "connected" && S.phase === "active") {
          if (S.iceRestarts < 2) {
            attemptIceRestart();
          } else {
            S.stats.failed++;
            finishCall("network", true);
          }
        }
      }, 3500);
    }
  };
  return pc;
}

function tuneAudioSender(sender) {
  try {
    const p = sender.getParameters();
    p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
    p.encodings[0].maxBitrate = 40000; // speech-only, saves mobile data
    p.degradationPreference = "balanced";
    sender.setParameters(p).catch(() => {});
    if ("contentHint" in sender) sender.contentHint = "speech";
  } catch (e) {}
}
function tuneVideoSender(sender) {
  try {
    const p = sender.getParameters();
    p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
    p.encodings[0].maxBitrate = 420000;
    p.encodings[0].maxFramerate = 20;
    p.degradationPreference = "balanced";
    sender.setParameters(p).catch(() => {});
    if ("contentHint" in sender) sender.contentHint = "motion";
  } catch (e) {}
}

function waitForIce(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { pc.removeEventListener("icegatheringstatechange", onChange); } catch (e) {}
      clearTimeout(t);
      resolve();
    };
    const onChange = () => { if (pc.iceGatheringState === "complete") finish(); };
    const t = setTimeout(finish, ICE_WAIT_MS);
    try { pc.addEventListener("icegatheringstatechange", onChange); } catch (e) { finish(); }
  });
}

async function applyAnswer(answer, fromUid, fromName) {
  try {
    if (!S.pc) throw new Error("no-pc");
    await S.pc.setRemoteDescription(new RTCSessionDescription(answer));
    S.peerUid = fromUid || S.peerUid;
    S.peerName = fromName || S.peerName;
    S.phase = "active";
    clearTimer("ring");
    startActiveTimers();
    updateBar();
  } catch (e) {
    S.stats.failed++;
    finishCall("failed", true);
  }
}

/* ------------------------------------------------------------- call brain -- */
function armDisconnectCleanup() {
  if (!S.db) return;
  resetDisconnects();
  const push = (path) => {
    try {
      const d = onDisconnect(ref(S.db, path));
      d.remove().catch(() => {});
      S.disconnects.push(d);
    } catch (e) {}
  };
  if (S.peerUid && S.callId) push("calls/" + S.peerUid + "/" + S.callId);
  if (S.callId) push("calls/" + S.uid + "/" + S.callId);
}

function startActiveTimers() {
  if (S.phase !== "active") return;
  S.startedAt = S.startedAt || Date.now();
  clearTimer("tick");
  S.timers.tick = setInterval(() => {
    if (S.phase !== "active") return;
    updateTimer();
    if (Date.now() - S.startedAt > MAX_CALL_MS) finishCall("limit", true);
  }, 1000);
  clearTimer("stats");
  S.timers.stats = setInterval(netTick, NET_TICK_MS);
  updateTimer();
}

async function attemptIceRestart() {
  if (!S.pc || !S.db || !S.peerUid || !S.callId || S.renegotiating || S.phase !== "active") return;
  S.renegotiating = true;
  S.iceRestarts++;
  S.stats.repairs++;
  try {
    if (typeof S.pc.restartIce === "function") S.pc.restartIce();
    const offer = await S.pc.createOffer({ iceRestart: true });
    await S.pc.setLocalDescription(offer);
    await waitForIce(S.pc);
    const sdp = S.pc.localDescription && S.pc.localDescription.sdp;
    await set(ref(S.db, "calls/" + S.peerUid + "/" + S.callId), {
      fromUid: S.uid,
      toUid: S.peerUid,
      state: "renegotiate",
      offer: { type: "offer", sdp },
      createdAt: Date.now()
    });
    clearTimer("disc");
    S.timers.disc = setTimeout(() => {
      S.renegotiating = false;
      if (S.pc && S.pc.connectionState !== "connected" && S.phase === "active") {
        S.stats.failed++;
        finishCall("network", true);
      }
    }, 9000);
  } catch (e) {
    S.renegotiating = false;
  }
}

function setVideoBitrateProfile(maxBitrate, maxFramerate) {
  if (!S.pc) return;
  try {
    S.pc.getSenders().forEach((sn) => {
      if (sn.track && sn.track.kind === "video") {
        const p = sn.getParameters();
        p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
        p.encodings[0].maxBitrate = maxBitrate;
        p.encodings[0].maxFramerate = maxFramerate;
        p.degradationPreference = "maintain-framerate";
        sn.setParameters(p).catch(() => {});
      }
    });
  } catch (e) {}
}

async function netTick() {
  if (!S.pc || S.phase !== "active") return;
  let rtt = null, loss = 0;
  try {
    const stats = await S.pc.getStats();
    let pairId = null;
    stats.forEach((r) => {
      if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
    });
    stats.forEach((r) => {
      if (r.type === "candidate-pair" && (pairId ? r.id === pairId : r.nominated && r.state === "succeeded")) {
        if (typeof r.currentRoundTripTime === "number") rtt = Math.round(r.currentRoundTripTime * 1000);
      }
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        if (typeof r.packetsLost === "number") loss = r.packetsLost;
      }
    });
  } catch (e) { return; }

  S.stats.lastNet = { rtt, loss, at: Date.now() };
  const prev = S.lastLoss == null ? loss : S.lastLoss;
  const deltaLoss = Math.max(0, loss - prev);
  S.lastLoss = loss;

  if (S.kind !== "video") return;

  const isVeryBad = (rtt != null && rtt > 620) || deltaLoss > 18;
  const isModerate = (rtt != null && rtt > 260) || deltaLoss > 4;

  if (isVeryBad) {
    S.badNetTicks++;
    S.goodNetTicks = 0;
    if (S.badNetTicks === 1) {
      setVideoBitrateProfile(140000, 12);
    } else if (!S.degraded && S.badNetTicks >= 3) {
      degradeToAudioOnly(rtt, deltaLoss);
    }
  } else if (isModerate) {
    S.badNetTicks = Math.max(0, S.badNetTicks - 1);
    S.goodNetTicks = 0;
    if (!S.degraded) setVideoBitrateProfile(220000, 15);
  } else {
    S.badNetTicks = 0;
    S.goodNetTicks++;
    if (S.degraded && S.goodNetTicks >= 2 && !S.camOff) {
      recoverVideoFromDegrade();
    } else if (!S.degraded && S.goodNetTicks >= 2) {
      setVideoBitrateProfile(380000, 20);
    }
  }
}

function degradeToAudioOnly(rtt, lost) {
  S.degraded = true;
  S.stats.repairs++;
  try {
    const videoTracks = S.localStream ? S.localStream.getVideoTracks() : [];
    videoTracks.forEach((t) => { t.enabled = false; });
    S.pc.getSenders().forEach((sn) => {
      if (sn.track && sn.track.kind === "video") { try { sn.track.enabled = false; } catch (e) {} }
    });
  } catch (e) {}
  if (els.bar) els.bar.classList.add("gwc-audio-only");
  toast("Weak network — paused video temporarily to keep audio clear");
  updateBar();
}

function recoverVideoFromDegrade() {
  S.degraded = false;
  S.badNetTicks = 0;
  S.goodNetTicks = 0;
  S.renegotiating = false;
  try {
    const videoTracks = S.localStream ? S.localStream.getVideoTracks() : [];
    videoTracks.forEach((t) => { t.enabled = !S.camOff; });
    S.pc.getSenders().forEach((sn) => {
      if (sn.track && sn.track.kind === "video") { try { sn.track.enabled = !S.camOff; } catch (e) {} }
    });
    setVideoBitrateProfile(240000, 15);
  } catch (e) {}
  if (els.bar) els.bar.classList.remove("gwc-audio-only");
  toast("Network recovered — video resumed");
  updateBar();
}

function startSweeper() {
  clearTimer("sweep");
  S.timers.sweep = setInterval(() => {
    if (!S.db || !S.uid || !S.inboxRef) return;
    try {
      get(S.inboxRef).then((snap) => {
        const val = snap.val() || {};
        Object.keys(val).forEach((id) => {
          const node = val[id] || {};
          const age = Date.now() - Number(node.createdAt || 0);
          const dead = age > (node.state === "ringing" ? RING_TIMEOUT_MS + 20000 : STALE_MS);
          const notMine = S.callId !== id;
          if (dead && (notMine || S.phase === "idle")) removePath("calls/" + S.uid + "/" + id);
        });
      }).catch(() => {});
    } catch (e) {}
  }, 25000);
}

/* -------------------------------------------------------------------- end -- */
export function hangup() {
  finishCall("hangup", true);
}

function finishCall(reason, notifyPeer, silent) {
  const prevPeerUid = S.peerUid;
  const prevPeerName = S.peerName;
  const prevDur = S.startedAt ? Math.floor((Date.now() - S.startedAt) / 1000) : 0;
  const wasActiveOrRinging = (S.phase === "active" || S.phase === "ringing" || S.phase === "calling");
  const peerUid = S.peerUid;
  const callId = S.callId;
  const wasActive = S.phase === "active";

  resetDisconnects();
  ["ring", "tick", "stats", "sweep", "disc"].forEach(clearTimer);
  clearTimeout(toast._t || 0);
  ringtone(false);
  hideRing();

  try {
    if (S.pc) {
      try { S.pc.getSenders().forEach((sn) => { try { if (sn.track) sn.track.enabled = false; } catch (e) {} }); } catch (e) {}
      S.pc.ontrack = null;
      S.pc.onconnectionstatechange = null;
      S.pc.close();
    }
  } catch (e) {}
  try {
    if (S.localStream) S.localStream.getTracks().forEach((t) => t.stop());
  } catch (e) {}
  S.pc = null;
  S.localStream = null;
  S.remoteStream = null;
  if (els.remote) { try { els.remote.srcObject = null; } catch (e) {} }
  if (els.local) { try { els.local.srcObject = null; } catch (e) {} }
  if (els.miniRemote) { try { els.miniRemote.srcObject = null; } catch (e) {} }
  if (els.audio) { try { els.audio.srcObject = null; } catch (e) {} }

  if (callId && peerUid && S.db) {
    if (notifyPeer) reportEnd(peerUid, callId, reason);
    removePath("calls/" + S.uid + "/" + callId);
    removePath("calls/" + peerUid + "/" + callId);
  }

  S.phase = "idle";
  S.role = null;
  S.callId = null;
  S.incoming = null;
  S.pendingOffer = null;
  S.startedAt = 0;
  S.muted = false;
  S.camOff = false;
  S.autoMuted = false;
  S.iceRestarts = 0;
  S.lastLoss = null;
  S.degraded = false;
  S.badNetTicks = 0;
  S.goodNetTicks = 0;
  S.renegotiating = false;
  if (els.bar) { els.bar.classList.add("hidden"); els.bar.classList.remove("gwc-audio-only"); }
  if (els.fab) els.fab.classList.remove("gwc-calling");

  if (!silent) {
    const msg = {
      hangup: "📴 Call ended",
      declined: "📵 Call declined",
      missed: "📞 Call missed",
      "no-answer": "No answer",
      busy: "The other player is on another call",
      permission: "Microphone and camera permission is required. Allow it in your browser settings.",
      network: "The network dropped the call. Try again with the VPN off.",
      "mic-device": "Microphone or camera is busy or missing. Close other apps and retry.",
      rules: "Calls are blocked by Firebase rules. Realtime Database → Rules me database.rules.json publish karein (calls node).",
      failed: "⚠️ Call connect nahi ho payi",
      limit: "The call ended at the 45-minute limit",
      ended: "📴 Call ended"
    }[reason];
    if (msg) toast(msg + (reason === "failed" && S.lastError ? " (" + S.lastError + ")" : ""));
  }
  if (wasActiveOrRinging && (reason === "hangup" || reason === "ended" || reason === "network") && typeof showCallEndedCard === "function") {
    showCallEndedCard(prevPeerUid, prevPeerName, prevDur);
  }
  S.endedReason = reason;
  S.lastError = "";
}

/* --------------------------------------------------------------------- ui -- */
function getPeerAvatarUrl(uid) {
  try {
    const list = window.gwLatestOnlinePlayersList || [];
    const found = list.find(x => x && x.uid === uid);
    if (found && found.avatarUrl && /^https?:\/\//i.test(found.avatarUrl)) return found.avatarUrl;
  } catch (e) {}
  return "";
}

function getOwnAvatarUrl() {
  try {
    if (typeof window.gwPlayerAvatarUrl === "string" && /^https?:\/\//i.test(window.gwPlayerAvatarUrl)) return window.gwPlayerAvatarUrl;
  } catch (e) {}
  return "";
}

function renderGwcAvatar(el, uid, name, isSelf) {
  if (!el) return;
  const av = isSelf ? getOwnAvatarUrl() : getPeerAvatarUrl(uid);
  const init = String(name || "P").trim().charAt(0).toUpperCase() || "P";
  if (av) {
    el.innerHTML = `<img src="${av.replace(/"/g, "&quot;")}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:9999px;" />`;
  } else {
    el.textContent = init;
  }
}

const GWC_LIVE_FILTERS = [
  { name: "Normal", css: "" },
  { name: "Beauty Smooth", css: "brightness(1.12) contrast(0.96) saturate(1.12)" },
  { name: "Peach Blush", css: "sepia(0.18) saturate(1.32) brightness(1.08) hue-rotate(-8deg)" },
  { name: "Golden Hour", css: "sepia(0.32) saturate(1.42) brightness(1.07)" },
  { name: "Paris Rose", css: "brightness(1.08) contrast(1.04) saturate(1.22) hue-rotate(-14deg)" },
  { name: "Tokyo Neon", css: "saturate(1.7) contrast(1.18) hue-rotate(15deg) brightness(1.03)" },
  { name: "Cyber Purple", css: "saturate(1.5) contrast(1.2) hue-rotate(255deg) brightness(1.02)" },
  { name: "Arctic Cool", css: "hue-rotate(180deg) saturate(1.15) brightness(1.08)" },
  { name: "Retro 90s", css: "sepia(0.42) contrast(1.12) saturate(0.92)" },
  { name: "Noir B&W", css: "grayscale(1) contrast(1.25)" }
];

function applyLocalVideoFilter() {
  if (!els.local) return;
  const parts = [];
  if (S.touchUpOn) parts.push("brightness(1.09) contrast(1.04) saturate(1.1)");
  const fObj = GWC_LIVE_FILTERS[S.filterIdx || 0];
  if (fObj && fObj.css) parts.push(fObj.css);
  if (S.fxMode === 1) parts.push("drop-shadow(0 0 14px rgba(56,189,248,0.75))");
  if (S.fxMode === 2) parts.push("contrast(1.16) saturate(1.28)");
  els.local.style.filter = parts.join(" ");
  if (els.localPiPWrap) {
    els.localPiPWrap.classList.toggle("gwc-bg-vignette", Boolean(S.bgBlurOn));
  }
}

let gwCallBackStatePushed = false;
function pushCallBackHistory() {
  try {
    if (!gwCallBackStatePushed && window.history && window.history.pushState) {
      window.history.pushState({ gwCallFullscreen: 1 }, "");
      gwCallBackStatePushed = true;
    }
  } catch (e) {}
}

function minimizeCallScreen() {
  if (!els.bar || els.bar.classList.contains("hidden")) return;
  els.bar.classList.add("gwc-min");
}

function expandCallScreen() {
  if (!els.bar || els.bar.classList.contains("hidden")) return;
  els.bar.classList.remove("gwc-min");
  pushCallBackHistory();
}

let gwCallEndedTimer = null;
function showCallEndedCard(peerUid, peerName, durSec) {
  ensureUi();
  const card = document.getElementById("gwcEndedModal");
  if (!card) return;
  renderGwcAvatar(document.getElementById("gwcEndedAvatar"), peerUid, peerName || "Player", false);
  const durEl = document.getElementById("gwcEndedDur");
  if (durEl) durEl.textContent = Math.floor(durSec / 60) + ":" + String(durSec % 60).padStart(2, "0");
  card.classList.remove("hidden");
  if (gwCallEndedTimer) clearTimeout(gwCallEndedTimer);
  gwCallEndedTimer = setTimeout(() => { card.classList.add("hidden"); }, 6500);
}

function ensureUi() {
  if (els.ring) return;
  injectStyle();
  const wrap = document.createElement("div");
  wrap.innerHTML = `
  <!-- Top Sliding Incoming Call Banner (Instagram-Style) -->
  <div id="gwcRing" class="gwc-ring hidden">
    <div class="gwc-ring-banner">
      <div class="gwc-ring-left">
        <div class="gwc-avatar" id="gwcRingAvatar">P</div>
        <div class="gwc-ring-meta">
          <div class="gwc-ring-name" id="gwcRingName">Player</div>
          <div class="gwc-ring-sub" id="gwcRingSub">Incoming video call</div>
        </div>
      </div>
      <div class="gwc-ring-actions">
        <button type="button" class="gwc-btn gwc-decline" id="gwcDeclineBtn" title="Decline"><span class="gw-ico" aria-hidden="true">call_end</span></button>
        <button type="button" class="gwc-btn gwc-accept" id="gwcAcceptBtn" title="Accept"><span class="gw-ico" aria-hidden="true">call</span></button>
      </div>
    </div>
  </div>

  <!-- Call Ended Quality Feedback Screen -->
  <div id="gwcEndedModal" class="gwc-ended hidden">
    <button type="button" class="gwc-ended-x" id="gwcEndedCloseBtn" title="Close">✕</button>
    <div class="gwc-ended-inner">
      <div id="gwcEndedAvatar" class="gwc-ended-avatar">P</div>
      <div class="gwc-ended-title">Call ended</div>
      <div id="gwcEndedDur" class="gwc-ended-dur">0:00</div>
      <p class="gwc-ended-q">How was the quality of your call?</p>
      <div class="gwc-ended-fb">
        <button type="button" class="gwc-fb-btn" id="gwcFbGoodBtn"><span>👍</span><em>Good</em></button>
        <button type="button" class="gwc-fb-btn" id="gwcFbBadBtn"><span>👎</span><em>Not good</em></button>
      </div>
    </div>
  </div>

  <!-- Full-Screen Call + Minimized Floating Corner PiP -->
  <div id="gwcBar" class="gwc-bar hidden gwc-voice">
    <audio id="gwcAudio" autoplay></audio>

    <!-- Minimized Top Green Return Strip + Corner Mini Video Card -->
    <div id="gwcReturnTopStrip" class="gwc-return-strip">
      <span>Tap to return to call</span>
      <span id="gwcMiniTimer" class="gwc-timer">0:00</span>
    </div>
    <div id="gwcMiniCard" class="gwc-mini-card" title="Tap to expand call">
      <video id="gwcMiniRemote" class="gwc-mini-vid" autoplay playsinline></video>
      <div id="gwcMiniOverlayName" class="gwc-mini-ov">Call</div>
    </div>

    <!-- Video Stage (Full-Screen Remote + Top-Right Self PiP) -->
    <div id="gwcVideoStage" class="gwc-video-stage">
      <video id="gwcRemote" class="gwc-remote" autoplay playsinline></video>
      <div id="gwcRemotePausedOverlay" class="gwc-paused-stage hidden">
        <div id="gwcRemotePausedAvatar" class="gwc-paused-avatar">P</div>
        <div class="gwc-paused-lbl">Camera paused</div>
      </div>
      <div id="gwcLocalPiPWrap" class="gwc-local-wrap">
        <video id="gwcLocal" class="gwc-local" autoplay muted playsinline></video>
        <div id="gwcLocalPausedOverlay" class="gwc-local-paused hidden">
          <div id="gwcLocalPausedAvatar" class="gwc-local-paused-av">Y</div>
        </div>
      </div>
    </div>

    <!-- Top Header -->
    <div class="gwc-fs-top">
      <button type="button" class="gwc-circle-sm" id="gwcMinBtn" title="Minimize">⌄</button>
      <div class="gwc-fs-title">
        <div id="gwcBarName" class="gwc-bar-name">Player</div>
        <div class="gwc-enc-row">
          <span class="gwc-dot"></span>
          <span id="gwcEncLabel">Connecting...</span>
          <span id="gwcTimer" class="gwc-timer">0:00</span>
        </div>
      </div>
      <button type="button" class="gwc-circle-sm" id="gwcMoreBtn" title="Info">•••</button>
    </div>

    <!-- Center Outgoing/Voice Avatar + Ringing Status -->
    <div id="gwcVoiceCenter" class="gwc-voice-center">
      <div id="gwcVoiceAvatar" class="gwc-voice-avatar">P</div>
      <div id="gwcVoiceStatus" class="gwc-voice-status">Contacting...</div>
    </div>

    <!-- Left-Side Vertical Effects / Touch Up / Color Filters / Backgrounds Bar (Video Call) -->
    <div id="gwcLeftFxBar" class="gwc-left-fx">
      <button type="button" class="gwc-fx-btn" id="gwcFxBtn" title="Effects">
        <span class="gwc-fx-ico">✨</span><span class="gwc-fx-txt">Effects</span>
      </button>
      <button type="button" class="gwc-fx-btn" id="gwcTouchUpBtn" title="Touch up">
        <span class="gwc-fx-ico">🪄</span><span class="gwc-fx-txt">Touch up</span>
      </button>
      <button type="button" class="gwc-fx-btn" id="gwcFilterBtn" title="Color filters">
        <span class="gwc-fx-ico">🎨</span><span class="gwc-fx-txt">Filters</span>
      </button>
      <button type="button" class="gwc-fx-btn" id="gwcBgBtn" title="Backgrounds">
        <span class="gwc-fx-ico">🖼️</span><span class="gwc-fx-txt">Backdrop</span>
      </button>
    </div>

    <!-- Muted Pill -->
    <div id="gwcMutedBanner" class="gwc-muted-pill hidden">🔇 You're muted</div>

    <!-- Bottom 5-Button Control Dock -->
    <div class="gwc-bottom-wrap">
      <div class="gwc-video-dock">
        <button type="button" class="gwc-pill-btn" id="gwcCamBtn" title="Camera On/Off"><span class="gw-ico" aria-hidden="true">video_call</span></button>
        <button type="button" class="gwc-pill-btn" id="gwcMicBtn" title="Mute Mic"><span class="gw-ico" aria-hidden="true">mic</span></button>
        <button type="button" class="gwc-pill-btn gwc-active-white" id="gwcSpkBtn" title="Speaker"><span class="gw-ico" aria-hidden="true">volume_up</span></button>
        <button type="button" class="gwc-pill-btn" id="gwcFlipBtn" title="Flip Camera"><span class="gw-ico" aria-hidden="true">cameraswitch</span></button>
        <button type="button" class="gwc-pill-btn gwc-end-red" id="gwcHangBtn" title="End Call"><span class="gw-ico" aria-hidden="true">call_end</span></button>
      </div>
    </div>
  </div>`;
  document.body.appendChild(wrap);

  els.ring = document.getElementById("gwcRing");
  els.ringAvatar = document.getElementById("gwcRingAvatar");
  els.ringName = document.getElementById("gwcRingName");
  els.ringSub = document.getElementById("gwcRingSub");
  els.bar = document.getElementById("gwcBar");
  els.remote = document.getElementById("gwcRemote");
  els.miniRemote = document.getElementById("gwcMiniRemote");
  els.local = document.getElementById("gwcLocal");
  els.localPiPWrap = document.getElementById("gwcLocalPiPWrap");
  els.audio = document.getElementById("gwcAudio");
  els.barName = document.getElementById("gwcBarName");
  els.encLabel = document.getElementById("gwcEncLabel");
  els.timer = document.getElementById("gwcTimer");
  els.miniTimer = document.getElementById("gwcMiniTimer");
  els.voiceAvatar = document.getElementById("gwcVoiceAvatar");
  els.voiceStatus = document.getElementById("gwcVoiceStatus");
  els.mic = document.getElementById("gwcMicBtn");
  els.cam = document.getElementById("gwcCamBtn");
  els.spk = document.getElementById("gwcSpkBtn");
  els.flip = document.getElementById("gwcFlipBtn");
  els.min = document.getElementById("gwcMinBtn");

  document.getElementById("gwcAcceptBtn").addEventListener("click", () => acceptCall());
  document.getElementById("gwcDeclineBtn").addEventListener("click", () => declineCall("declined"));
  document.getElementById("gwcHangBtn").addEventListener("click", () => hangup());
  els.mic.addEventListener("click", toggleMic);
  els.cam.addEventListener("click", toggleCam);
  els.spk.addEventListener("click", toggleSpeaker);
  els.flip.addEventListener("click", flipCamera);
  els.min.addEventListener("click", minimizeCallScreen);
  document.getElementById("gwcReturnTopStrip").addEventListener("click", expandCallScreen);
  document.getElementById("gwcMiniCard").addEventListener("click", expandCallScreen);

  document.getElementById("gwcMoreBtn").addEventListener("click", () => {
    toast("🔒 P2P Encrypted · Low-Data Mode · Zero DB Load");
  });
  document.getElementById("gwcFxBtn").addEventListener("click", () => {
    S.fxMode = ((S.fxMode || 0) + 1) % 3;
    applyLocalVideoFilter();
    toast(["Effects: OFF", "✨ Effects: Neon Glow", "🎬 Effects: Cinema"][S.fxMode]);
  });
  document.getElementById("gwcTouchUpBtn").addEventListener("click", () => {
    S.touchUpOn = !S.touchUpOn;
    document.getElementById("gwcTouchUpBtn").classList.toggle("gwc-fx-on", S.touchUpOn);
    applyLocalVideoFilter();
    toast(S.touchUpOn ? "🪄 Touch Up ON" : "Touch Up OFF");
  });
  document.getElementById("gwcFilterBtn").addEventListener("click", () => {
    S.filterIdx = ((S.filterIdx || 0) + 1) % GWC_LIVE_FILTERS.length;
    applyLocalVideoFilter();
    toast("Filter: " + GWC_LIVE_FILTERS[S.filterIdx].name);
  });
  document.getElementById("gwcBgBtn").addEventListener("click", () => {
    S.bgBlurOn = !S.bgBlurOn;
    document.getElementById("gwcBgBtn").classList.toggle("gwc-fx-on", S.bgBlurOn);
    applyLocalVideoFilter();
    toast(S.bgBlurOn ? "🖼️ Backdrop Vignette ON" : "Backdrop Vignette OFF");
  });

  // Ended feedback modal handlers (0 DB writes)
  const endedEl = document.getElementById("gwcEndedModal");
  document.getElementById("gwcEndedCloseBtn").addEventListener("click", () => endedEl.classList.add("hidden"));
  document.getElementById("gwcFbGoodBtn").addEventListener("click", () => {
    endedEl.classList.add("hidden");
    toast("👍 Thanks for your feedback!");
  });
  document.getElementById("gwcFbBadBtn").addEventListener("click", () => {
    endedEl.classList.add("hidden");
    toast("👎 Feedback noted — we'll keep improving!");
  });

  // Single-step phone Back button minimizes full-screen call cleanly instead of exiting app!
  window.addEventListener("popstate", () => {
    if (els.bar && !els.bar.classList.contains("hidden") && !els.bar.classList.contains("gwc-min")) {
      gwCallBackStatePushed = false;
      minimizeCallScreen();
    }
  });

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", () => { if (S.phase !== "idle") hangup(); });
  window.addEventListener("beforeunload", () => { if (S.phase !== "idle") hangup(); });
  armButtons();
}

function toggleSpeaker() {
  S.speakerOff = !S.speakerOff;
  if (els.audio) els.audio.muted = Boolean(S.speakerOff);
  if (els.remote) els.remote.muted = Boolean(S.speakerOff);
  updateBar();
  toast(S.speakerOff ? "🔈 Speaker Muted" : "🔊 Speaker ON");
}

async function flipCamera() {
  if (!S.localStream || S.kind !== "video") return;
  S.facingMode = (S.facingMode === "environment") ? "user" : "environment";
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: S.facingMode, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 24 } }
    });
    const newTrack = newStream.getVideoTracks()[0];
    if (!newTrack) return;
    const oldTrack = S.localStream.getVideoTracks()[0];
    if (S.pc) {
      const sender = S.pc.getSenders().find(s => s.track && s.track.kind === "video");
      if (sender) await sender.replaceTrack(newTrack);
    }
    if (oldTrack) {
      S.localStream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    S.localStream.addTrack(newTrack);
    if (S.pc) {
      const vs = S.pc.getSenders().find((s) => s.track && s.track.kind === "video");
      if (vs) tuneVideoSender(vs);
    }
    if (els.local) { els.local.srcObject = S.localStream; els.local.play().catch(() => {}); }
    applyLocalVideoFilter();
    toast(S.facingMode === "environment" ? "📷 Back Camera" : "🤳 Front Camera");
  } catch (e) {
    toast("⚠️ Camera switch not available on this device");
  }
}

function showBar(label) {
  ensureUi();
  const endedEl = document.getElementById("gwcEndedModal");
  if (endedEl) endedEl.classList.add("hidden");
  els.bar.classList.remove("hidden", "gwc-min");
  pushCallBackHistory();
  const nm = label || S.peerName || "Player";
  els.barName.textContent = nm;
  const miniOv = document.getElementById("gwcMiniOverlayName");
  if (miniOv) miniOv.textContent = nm;
  renderGwcAvatar(els.voiceAvatar, S.peerUid, nm, false);
  renderGwcAvatar(document.getElementById("gwcLocalPausedAvatar"), S.uid, "You", true);
  renderGwcAvatar(document.getElementById("gwcRemotePausedAvatar"), S.peerUid, nm, false);

  const isVid = S.kind === "video";
  els.bar.classList.toggle("gwc-voice", !isVid);
  els.bar.classList.toggle("gwc-video", isVid);
  if (isVid && els.local && S.localStream) {
    try { els.local.srcObject = S.localStream; els.local.play().catch(() => {}); } catch (e) {}
  }
  if (isVid && els.miniRemote && S.remoteStream) {
    try { els.miniRemote.srcObject = S.remoteStream; els.miniRemote.play().catch(() => {}); } catch (e) {}
  }
  updateBar();
}

function updateBar() {
  if (!els.bar || els.bar.classList.contains("hidden")) return;
  const nm = S.peerName || "Player";
  els.barName.textContent = nm;
  if (els.encLabel) {
    els.encLabel.textContent = S.phase === "active" ? "End-to-end encrypted" : (S.phase === "ringing" ? "Ringing..." : "Contacting...");
  }
  if (els.voiceStatus) {
    els.voiceStatus.textContent = S.phase === "active" ? "Connected" : (S.phase === "ringing" ? "Ringing..." : "Contacting...");
  }
  const showCenterWait = (S.kind !== "video") || (S.phase !== "active");
  const vc = document.getElementById("gwcVoiceCenter");
  if (vc) vc.style.display = showCenterWait ? "flex" : "none";

  if (els.mic) {
    els.mic.innerHTML = `<span class="gw-ico" aria-hidden="true">${S.muted ? "mic_off" : "mic"}</span>`;
    els.mic.classList.toggle("gwc-active-white", Boolean(S.muted));
  }
  const mutedPill = document.getElementById("gwcMutedBanner");
  if (mutedPill) mutedPill.classList.toggle("hidden", !S.muted);

  if (els.cam) {
    els.cam.style.display = S.kind === "video" ? "flex" : "none";
    els.cam.innerHTML = `<span class="gw-ico" aria-hidden="true">${S.camOff ? "video_camera_front_off" : "video_call"}</span>`;
    els.cam.classList.toggle("gwc-active-white", Boolean(S.camOff));
  }
  const hangEl = document.getElementById("gwcHangBtn");
  if (hangEl) {
    hangEl.innerHTML = `<span class="gw-ico" aria-hidden="true">${S.kind === "video" ? "hangout_video" : "call_end"}</span>`;
  }
  if (els.flip) els.flip.style.display = S.kind === "video" ? "flex" : "none";

  const lp = document.getElementById("gwcLocalPausedOverlay");
  if (lp) lp.classList.toggle("hidden", !S.camOff);

  if (els.spk) {
    els.spk.innerHTML = `<span class="gw-ico" aria-hidden="true">${S.speakerOff ? "volume_off" : "volume_up"}</span>`;
    els.spk.classList.toggle("gwc-active-white", !S.speakerOff);
  }
}

function updateTimer() {
  const secs = S.startedAt ? Math.floor((Date.now() - S.startedAt) / 1000) : 0;
  const txt = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
  if (els.timer) els.timer.textContent = txt;
  if (els.miniTimer) els.miniTimer.textContent = txt;
}

function toggleMic() {
  if (!S.localStream) return;
  S.muted = !S.muted;
  S.autoMuted = false;
  S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.muted; });
  updateBar();
}
function toggleCam() {
  if (!S.localStream || S.kind !== "video") return;
  S.camOff = !S.camOff;
  S.localStream.getVideoTracks().forEach((t) => { t.enabled = !S.camOff; });
  updateBar();
}
function onVisibility() {
  if (S.phase !== "active" || !S.localStream) return;
  const hidden = document.visibilityState === "hidden";
  if (hidden && !S.muted) {
    S.autoMuted = true;
    S.localStream.getAudioTracks().forEach((t) => { t.enabled = false; });
  } else if (!hidden && S.autoMuted) {
    S.autoMuted = false;
    S.localStream.getAudioTracks().forEach((t) => { t.enabled = !S.muted; });
    toast("AI manager: microphone back on (it was auto-muted in the background)");
  }
  updateBar();
}

/* tiny WebAudio ringtone — no files, no network */
let ringCtx = null, ringTimer = null;
function ringtone(on) {
  try {
    if (!on) {
      if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
      if (ringCtx) { ringCtx.close().catch(() => {}); ringCtx = null; }
      return;
    }
    if (ringTimer) return;
    ringCtx = new (window.AudioContext || window.webkitAudioContext)();
    const beep = () => {
      if (!ringCtx) return;
      const o = ringCtx.createOscillator();
      const g = ringCtx.createGain();
      o.type = "sine";
      o.frequency.value = 880;
      g.gain.value = 0.0001;
      o.connect(g).connect(ringCtx.destination);
      const t = ringCtx.currentTime;
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.start(t);
      o.stop(t + 0.55);
    };
    beep();
    ringTimer = setInterval(beep, 1600);
  } catch (e) {}
}

/* ------------------------------------------------------------ entry points -- */
function armButtons() {
  // Chat header: voice + video, inserted just before the Challenge button.
  const anchor = document.getElementById("inviteFriendGameBtn");
  if (anchor && !document.getElementById("gwcChatVoice")) {
    anchor.insertAdjacentHTML("beforebegin", `
      <button type="button" id="gwcChatVoice" class="gwc-head-btn" title="Voice call"><span class="gw-ico gw-ico-sm" aria-hidden="true">call</span></button>
      <button type="button" id="gwcChatVideo" class="gwc-head-btn" title="Video call"><span class="gw-ico gw-ico-sm" aria-hidden="true">video_call</span></button>`);
    document.getElementById("gwcChatVoice").addEventListener("click", () => {
      const f = br() && br().getActiveFriend && br().getActiveFriend();
      if (!f || !f.uid) return toast("Pehle kisi friend ki chat kholein");
      startCall({ uid: f.uid, name: f.name || "Friend", kind: "voice", ctx: "chat" });
    });
    document.getElementById("gwcChatVideo").addEventListener("click", () => {
      const f = br() && br().getActiveFriend && br().getActiveFriend();
      if (!f || !f.uid) return toast("Pehle kisi friend ki chat kholein");
      startCall({ uid: f.uid, name: f.name || "Friend", kind: "video", ctx: "chat" });
    });
  }

  // In-game header: one call button that resolves the opponent from the room.
  const badge = document.getElementById("opponentBadge");
  if (badge && !document.getElementById("gwcGameCall")) {
    badge.insertAdjacentHTML("beforebegin", `<button type="button" id="gwcGameCall" class="gwc-head-btn" title="Call opponent"><span class="gw-ico gw-ico-sm" aria-hidden="true">call</span></button>`);
    document.getElementById("gwcGameCall").addEventListener("click", callOpponent);
  }
}

async function callOpponent() {
  if (S.phase !== "idle") return toast("A call is already in progress");
  const roomId = br() && br().getRoomId && br().getRoomId();
  if (!roomId) return toast("Join a match first, then start a call");
  if (!S.ready) return toast("Connecting… try again");
  try {
    let players = null;
    try {
      const pSnap = await get(ref(S.db, "game_rooms/" + roomId + "/players"));
      players = pSnap.val();
    } catch (e) {}
    let oppUid = null, oppName = "";
    if (players && typeof players === "object") {
      Object.keys(players).forEach((uid) => {
        if (!oppUid && uid !== S.uid) {
          oppUid = uid;
          oppName = (players[uid] && (players[uid].name || players[uid].displayName)) || "Opponent";
        }
      });
    }
    if (!oppUid) {
      const sSnap = await get(ref(S.db, "game_rooms/" + roomId + "/seats")).catch(() => null);
      const seats = (sSnap && sSnap.val()) || {};
      Object.keys(seats).forEach((seat) => {
        if (!oppUid && seats[seat] && seats[seat] !== S.uid) oppUid = seats[seat];
      });
    }
    if (!oppUid) return toast("Your opponent is not in the room yet");
    if (!oppName) {
      const b = document.getElementById("opponentBadge");
      oppName = b ? b.innerText.replace(/^.*vs\s*/i, "").trim() || "Opponent" : "Opponent";
    }
    startCall({ uid: oppUid, name: oppName, kind: "voice", ctx: "game", roomId });
  } catch (e) {
    toast("Could not load the opponent's details");
  }
}

/* ------------------------------------------------------------------- style -- */
function injectStyle() {
  if (document.getElementById("gwcStyle")) return;
  const st = document.createElement("style");
  st.id = "gwcStyle";
  st.textContent = `
  .gwc-head-btn{width:32px;height:32px;border-radius:9999px;background:rgba(30,41,59,.9);border:1px solid rgba(148,163,184,.25);color:#e2e8f0;font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 auto;transition:transform .12s ease,background .12s ease}
  .gwc-head-btn:active{transform:scale(.94);background:#334155}
  .hidden{display:none!important}

  /* Incoming Call Top Banner Animation */
  .gwc-ring{position:fixed;top:max(12px,env(safe-area-inset-top,12px));left:12px;right:12px;z-index:2147483000;display:flex;justify-content:center;pointer-events:none;animation:gwcDropIn .24s cubic-bezier(.22,1,.36,1)}
  @keyframes gwcDropIn{from{opacity:0;transform:translateY(-24px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}
  .gwc-ring-banner{pointer-events:auto;width:100%;max-width:410px;background:rgba(15,23,42,.94);backdrop-filter:blur(22px);border:1px solid rgba(255,255,255,.18);border-radius:22px;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,.7)}
  .gwc-ring-left{display:flex;align-items:center;gap:11px;min-width:0}
  .gwc-avatar{width:46px;height:46px;border-radius:9999px;background:linear-gradient(135deg,#6366f1,#0ea5e9);color:#fff;font-weight:900;font-size:18px;display:flex;align-items:center;justify-content:center;overflow:hidden;flex:0 0 auto;animation:gwcPulse 1.6s infinite}
  @keyframes gwcPulse{0%,100%{box-shadow:0 0 0 0 rgba(34,197,94,.45)}50%{box-shadow:0 0 0 10px rgba(34,197,94,0)}}
  .gwc-ring-meta{min-width:0}
  .gwc-ring-name{color:#fff;font-weight:800;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gwc-ring-sub{color:#94a3b8;font-size:11px}
  .gwc-ring-actions{display:flex;gap:10px;flex:0 0 auto}
  .gwc-btn{border:0;border-radius:9999px;width:44px;height:44px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#fff;font-size:18px;font-weight:900;transition:transform .12s ease}
  .gwc-btn:active{transform:scale(.92)}
  .gwc-accept{background:linear-gradient(135deg,#22c55e,#16a34a);box-shadow:0 6px 18px rgba(34,197,94,.4)}
  .gwc-decline{background:linear-gradient(135deg,#ef4444,#b91c1c);box-shadow:0 6px 18px rgba(239,68,68,.38)}

  /* Call Ended Feedback Screen */
  .gwc-ended{position:fixed;inset:0;z-index:2147483001;background:#090d16;display:flex;align-items:center;justify-content:center;padding:24px;animation:gwcFadeIn .22s ease}
  @keyframes gwcFadeIn{from{opacity:0}to{opacity:1}}
  .gwc-ended-x{position:absolute;top:max(18px,env(safe-area-inset-top,18px));right:18px;width:38px;height:38px;border-radius:9999px;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.08);color:#fff;font-size:16px;font-weight:800;cursor:pointer}
  .gwc-ended-inner{text-align:center;color:#fff;max-width:300px;width:100%}
  .gwc-ended-avatar{width:84px;height:84px;border-radius:9999px;margin:0 auto 14px;background:linear-gradient(135deg,#4f46e5,#0ea5e9);display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:900;overflow:hidden}
  .gwc-ended-title{font-size:20px;font-weight:800}
  .gwc-ended-dur{font-size:13px;color:#94a3b8;margin-top:4px;font-variant-numeric:tabular-nums}
  .gwc-ended-q{font-size:14px;font-weight:600;color:#cbd5e1;margin:24px 0 16px}
  .gwc-ended-fb{display:flex;justify-content:center;gap:28px}
  .gwc-fb-btn{background:transparent;border:0;color:#e2e8f0;display:flex;flex-direction:column;align-items:center;gap:6px;cursor:pointer}
  .gwc-fb-btn span{width:54px;height:54px;border-radius:9999px;background:rgba(255,255,255,.1);display:flex;align-items:center;justify-content:center;font-size:22px;transition:transform .12s ease}
  .gwc-fb-btn:active span{transform:scale(.9)}
  .gwc-fb-btn em{font-style:normal;font-size:12px;color:#94a3b8}

  /* Full-Screen Call Stage */
  .gwc-bar{position:fixed;inset:0;z-index:2147482999;background:radial-gradient(circle at 50% 25%,#1e1b4b 0%,#060912 75%);display:flex;flex-direction:column;justify-content:space-between;color:#fff;font-family:system-ui,-apple-system,sans-serif;overflow:hidden;animation:gwcFadeIn .2s ease}
  .gwc-fs-top{position:relative;z-index:6;display:flex;align-items:center;justify-content:space-between;padding:max(14px,env(safe-area-inset-top,14px)) 16px 8px;gap:10px}
  .gwc-fs-title{flex:1;text-align:center;min-width:0}
  .gwc-bar-name{color:#fff;font-size:16px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 2px 8px rgba(0,0,0,.6)}
  .gwc-enc-row{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:#cbd5e1;font-weight:600}
  .gwc-dot{width:6px;height:6px;border-radius:9999px;background:#22c55e;box-shadow:0 0 8px #22c55e;display:inline-block}
  .gwc-timer{color:#e2e8f0;font-size:11px;font-variant-numeric:tabular-nums;font-weight:700}
  .gwc-circle-sm{width:38px;height:38px;border-radius:9999px;background:rgba(15,23,42,.68);border:1px solid rgba(255,255,255,.18);color:#fff;font-size:16px;font-weight:800;display:flex;align-items:center;justify-content:center;cursor:pointer;backdrop-filter:blur(10px);flex:0 0 auto}

  /* Center Avatar & Ringing Status */
  .gwc-voice-center{position:relative;z-index:5;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px}
  .gwc-voice-avatar{width:128px;height:128px;border-radius:9999px;background:linear-gradient(135deg,#4f46e5,#0ea5e9);color:#fff;font-weight:900;font-size:48px;display:flex;align-items:center;justify-content:center;overflow:hidden;border:3px solid rgba(255,255,255,.25);box-shadow:0 18px 50px rgba(0,0,0,.65)}
  .gwc-voice-status{font-size:13px;font-weight:700;color:#e2e8f0;text-shadow:0 2px 8px rgba(0,0,0,.8)}

  /* Video Stage + Top-Right Self PiP + Paused Overlay */
  .gwc-video-stage{display:none;position:absolute;inset:0;background:#000}
  .gwc-video .gwc-video-stage{display:block}
  .gwc-remote{width:100%;height:100%;object-fit:cover;background:#050810;display:block}
  .gwc-paused-stage{position:absolute;inset:0;background:radial-gradient(circle at center,#334155 0%,#0f172a 100%);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;z-index:2}
  .gwc-paused-avatar{width:110px;height:110px;border-radius:9999px;background:#1e293b;display:flex;align-items:center;justify-content:center;font-size:42px;font-weight:900;overflow:hidden;border:2px solid rgba(255,255,255,.25)}
  .gwc-paused-lbl{font-size:12px;color:#cbd5e1;font-weight:700}
  .gwc-local-wrap{position:absolute;right:14px;top:max(66px,calc(env(safe-area-inset-top,14px) + 52px));width:104px;height:148px;border-radius:16px;overflow:hidden;background:#0f172a;border:2px solid rgba(255,255,255,.35);box-shadow:0 14px 34px rgba(0,0,0,.7);z-index:5;transition:all .2s ease}
  .gwc-local-wrap.gwc-bg-vignette::after{content:"";position:absolute;inset:0;box-shadow:inset 0 0 24px 10px rgba(2,6,23,.78);pointer-events:none}
  .gwc-local{width:100%;height:100%;object-fit:cover;transform:scaleX(-1);display:block}
  .gwc-local-paused{position:absolute;inset:0;background:linear-gradient(145deg,#312e81,#0f172a);display:flex;align-items:center;justify-content:center}
  .gwc-local-paused-av{width:48px;height:48px;border-radius:9999px;background:#1e293b;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px;overflow:hidden;border:1.5px solid rgba(255,255,255,.35)}

  /* Left-Side Vertical Effects Bar */
  .gwc-left-fx{display:none;position:absolute;left:12px;top:36%;transform:translateY(-50%);z-index:6;flex-direction:column;gap:12px}
  .gwc-video .gwc-left-fx{display:flex}
  .gwc-fx-btn{background:rgba(15,23,42,.56);border:1px solid rgba(255,255,255,.15);backdrop-filter:blur(10px);border-radius:14px;padding:7px 9px;color:#fff;display:flex;align-items:center;gap:6px;cursor:pointer;font-size:11px;font-weight:700;transition:transform .12s ease,background .15s ease}
  .gwc-fx-btn:active{transform:scale(.94)}
  .gwc-fx-btn.gwc-fx-on{background:rgba(56,189,248,.35);border-color:#38bdf8}
  .gwc-fx-ico{font-size:15px}

  /* Muted Pill */
  .gwc-muted-pill{position:relative;z-index:6;align-self:center;background:rgba(239,68,68,.9);color:#fff;font-size:11px;font-weight:800;padding:5px 12px;border-radius:9999px;margin-bottom:8px;box-shadow:0 6px 18px rgba(0,0,0,.4)}

  /* Bottom 5-Button Control Dock */
  .gwc-bottom-wrap{position:relative;z-index:6;padding:0 16px max(20px,env(safe-area-inset-bottom,20px));display:flex;justify-content:center}
  .gwc-video-dock{display:flex;background:rgba(20,27,32,.9);border:1px solid rgba(255,255,255,.14);border-radius:9999px;padding:10px 14px;gap:12px;align-items:center;backdrop-filter:blur(16px);box-shadow:0 16px 40px rgba(0,0,0,.7)}
  .gwc-pill-btn{width:46px;height:46px;border-radius:9999px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .12s ease,background .15s ease}
  .gwc-pill-btn:active{transform:scale(.92)}
  .gwc-pill-btn.gwc-active-white{background:#ffffff!important;color:#0f172a!important}
  .gwc-end-red{background:#ef4444!important;color:#fff!important;box-shadow:0 8px 22px rgba(239,68,68,.45)}

  /* Minimized Mode: Top Green "Tap to return to call" Strip + Corner Mini Video Card */
  .gwc-return-strip,.gwc-mini-card{display:none}
  .gwc-bar.gwc-min{inset:0;background:transparent!important;pointer-events:none}
  .gwc-bar.gwc-min .gwc-fs-top,.gwc-bar.gwc-min .gwc-voice-center,.gwc-bar.gwc-min .gwc-bottom-wrap,.gwc-bar.gwc-min .gwc-video-stage,.gwc-bar.gwc-min .gwc-left-fx,.gwc-bar.gwc-min .gwc-muted-pill{display:none!important}
  .gwc-bar.gwc-min .gwc-return-strip{pointer-events:auto;position:fixed;top:0;left:0;right:0;height:28px;background:#16a34a;color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;z-index:2147483000;box-shadow:0 4px 12px rgba(0,0,0,.4)}
  .gwc-bar.gwc-min .gwc-mini-card{pointer-events:auto;position:fixed;top:36px;right:12px;width:96px;height:132px;border-radius:14px;overflow:hidden;background:#0f172a;border:2px solid rgba(255,255,255,.35);box-shadow:0 12px 30px rgba(0,0,0,.75);display:flex;align-items:flex-end;justify-content:center;cursor:pointer;z-index:2147483000}
  .gwc-mini-vid{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000}
  .gwc-mini-ov{position:relative;z-index:2;width:100%;background:rgba(0,0,0,.6);color:#fff;font-size:10px;font-weight:700;text-align:center;padding:3px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  `;
  document.head.appendChild(st);
}

/* -------------------------------------------------------------- public api -- */
const api = {
  version: VERSION,
  isSupported,
  startCall,
  acceptCall,
  declineCall,
  hangup,
  get phase() { return S.phase; },
  get peerUid() { return S.peerUid; },
  report() {
    return {
      version: VERSION,
      phase: S.phase,
      role: S.role,
      peerUid: S.peerUid,
      peerName: S.peerName,
      kind: S.kind,
      ctx: S.ctx,
      roomId: S.roomId,
      callId: S.callId,
      muted: S.muted,
      degraded: S.degraded,
      durationSec: S.startedAt ? Math.round((Date.now() - S.startedAt) / 1000) : 0,
      connection: S.pc ? S.pc.connectionState : "none",
      ice: S.pc ? S.pc.iceConnectionState : "none",
      signaling: "calls/<uid>/<callId> (ephemeral)",
      recording: false,
      historySaved: false,
      stats: S.stats,
      endedReason: S.endedReason
    };
  },
  /** Optional: bring your own TURN (strict mobile networks) */
  setIceServers(list) {
    window.GW_CALL_ICE = Array.isArray(list) ? list : [];
  }
};

window.GameWiseCalls = api;
if (typeof window !== "undefined") {
  boot();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { ensureUi(); armButtons(); }, { once: true });
  } else {
    setTimeout(() => { try { ensureUi(); armButtons(); } catch (e) {} }, 0);
  }
  // Re-arm buttons if the app re-renders its header later.
  setTimeout(armButtons, 2500);
  setTimeout(armButtons, 7000);
}
