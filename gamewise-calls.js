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

const VERSION = "64.1.0";
const RING_TIMEOUT_MS = 35000;      // nobody answered -> auto cancel
const STALE_MS = 120000;            // crashed peer leftover -> sweep
const MAX_CALL_MS = 45 * 60 * 1000; // hard cap, keeps devices/DB healthy
const NET_TICK_MS = 4000;
const ICE_WAIT_MS = 2600;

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
    if (state === "ended") {
      finishCall(node.reason || "ended", true);
      return;
    }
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
    (ev.streams && ev.streams[0] ? ev.streams[0].getTracks() : [ev.track]).forEach((t) => {
      try { S.remoteStream.addTrack(t); } catch (e) {}
    });
    if (els.remote) els.remote.play().catch(() => {});
    if (els.audio && S.kind !== "video") els.audio.play().catch(() => {});
  };

  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === "connected") {
      S.iceRestarts = 0;
      clearTimer("disc");
      startActiveTimers();
      updateBar();
    } else if (st === "failed") {
      S.stats.failed++;
      finishCall("network", true);
    } else if (st === "disconnected") {
      clearTimer("disc");
      S.timers.disc = setTimeout(() => {
        if (pc.connectionState !== "connected" && S.phase === "active") {
          S.stats.failed++;
          finishCall("network", true);
        }
      }, 8000);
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
    p.encodings[0].maxBitrate = 300000;
    p.encodings[0].maxFramerate = 15;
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

async function netTick() {
  if (!S.pc || S.phase !== "active") return;
  let rtt = null, loss = 0, inBitrate = null;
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
        if (typeof r.bytesReceived === "number") inBitrate = r.bytesReceived;
      }
    });
  } catch (e) { return; }

  S.stats.lastNet = { rtt, loss, at: Date.now() };
  const prev = S.lastLoss == null ? loss : S.lastLoss;
  const deltaLoss = Math.max(0, loss - prev);
  S.lastLoss = loss;

  if (!S.degraded && S.kind === "video" && ((rtt != null && rtt > 480) || deltaLoss > 12)) {
    degradeToAudioOnly(rtt, deltaLoss);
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
  toast("🤖 AI Manager: network weak (RTT " + (rtt || "?") + "ms, loss " + lost + ") → audio-only mode");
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

function renderGwcAvatar(el, uid, name) {
  if (!el) return;
  const av = getPeerAvatarUrl(uid);
  const init = String(name || "P").trim().charAt(0).toUpperCase() || "P";
  if (av) {
    el.innerHTML = `<img src="${av.replace(/"/g, "&quot;")}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:9999px;" />`;
  } else {
    el.textContent = init;
  }
}

function ensureUi() {
  if (els.ring) return;
  injectStyle();
  const wrap = document.createElement("div");
  wrap.innerHTML = `
  <div id="gwcRing" class="gwc-ring hidden">
    <div class="gwc-ring-card">
      <div class="gwc-avatar" id="gwcRingAvatar">P</div>
      <div class="gwc-ring-name" id="gwcRingName">Player</div>
      <div class="gwc-ring-sub" id="gwcRingSub">Incoming call</div>
      <div class="gwc-ring-actions">
        <button type="button" class="gwc-btn gwc-decline" id="gwcDeclineBtn"><span>✕</span><em>Decline</em></button>
        <button type="button" class="gwc-btn gwc-accept" id="gwcAcceptBtn"><span>✓</span><em>Accept</em></button>
      </div>
      <p class="gwc-privacy">🔒 End-to-end encrypted · P2P · Zero DB load</p>
    </div>
  </div>

  <!-- Full-Screen WhatsApp-Style Voice & Video Call Overlay + Floating Mini Pill -->
  <div id="gwcBar" class="gwc-bar hidden gwc-voice">
    <audio id="gwcAudio" autoplay></audio>

    <!-- Full-Screen Video Stage (Video Call Mode) -->
    <div id="gwcVideoStage" class="gwc-video-stage">
      <video id="gwcRemote" class="gwc-remote" autoplay playsinline></video>
      <video id="gwcLocal" class="gwc-local" autoplay muted playsinline></video>
    </div>

    <!-- Top Header -->
    <div class="gwc-fs-top">
      <button type="button" class="gwc-circle-sm" id="gwcMinBtn" title="Minimize">↙↗</button>
      <div class="gwc-fs-title">
        <div id="gwcBarName" class="gwc-bar-name">Player</div>
        <div class="gwc-enc-row">
          <span>🔒</span>
          <span id="gwcEncLabel">End-to-end encrypted</span>
          <span class="gwc-dot"></span>
          <span id="gwcTimer" class="gwc-timer">0:00</span>
        </div>
      </div>
      <div class="gwc-fs-right-stack">
        <button type="button" class="gwc-circle-sm" id="gwcAddBtn" title="Call Info">👤+</button>
        <button type="button" class="gwc-circle-sm gwc-vid-only" id="gwcFlipBtn" title="Flip Camera">📷</button>
        <button type="button" class="gwc-circle-sm gwc-vid-only" id="gwcFxBtn" title="Soft Glow Effect">🪄</button>
      </div>
    </div>

    <!-- Center Avatar (Voice Call Mode) -->
    <div id="gwcVoiceCenter" class="gwc-voice-center">
      <div id="gwcVoiceAvatar" class="gwc-voice-avatar">P</div>
    </div>

    <!-- Minimized Floating Bar (When Minimized During Game) -->
    <div id="gwcMiniPill" class="gwc-mini-pill">
      <span class="gwc-dot"></span>
      <span id="gwcMiniName" class="gwc-mini-name">Call</span>
      <span id="gwcMiniTimer" class="gwc-timer">0:00</span>
      <button type="button" class="gwc-mini-exp" id="gwcExpandBtn" title="Expand">⤢</button>
      <button type="button" class="gwc-mini-end" id="gwcMiniHangBtn" title="End">✕</button>
    </div>

    <!-- Bottom Controls: 2x3 Grid (Voice Call) OR 5-Button Pill (Video Call) -->
    <div class="gwc-bottom-wrap">
      <!-- Voice 2x3 Dock -->
      <div id="gwcVoiceDock" class="gwc-voice-dock">
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn gwc-active-white" id="gwcSpkBtn" title="Speaker">🔊</button>
          <span>Speaker</span>
        </div>
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn" id="gwcVoiceToVidBtn" title="Video">📹</button>
          <span>Video</span>
        </div>
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn" id="gwcMicBtn" title="Mute">🎤</button>
          <span id="gwcMicLbl">Mute</span>
        </div>
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn" id="gwcMoreBtn" title="More">•••</button>
          <span>More</span>
        </div>
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn" id="gwcShareBtn" title="Share">⬆️</button>
          <span>Share</span>
        </div>
        <div class="gwc-dock-item">
          <button type="button" class="gwc-dock-btn gwc-end-red" id="gwcHangBtn" title="End">📞</button>
          <span>End</span>
        </div>
      </div>

      <!-- Video 5-Button Pill Dock -->
      <div id="gwcVideoDock" class="gwc-video-dock">
        <button type="button" class="gwc-pill-btn" id="gwcVidMoreBtn" title="More">•••</button>
        <button type="button" class="gwc-pill-btn gwc-active-white" id="gwcVidSpkBtn" title="Speaker">🔊</button>
        <button type="button" class="gwc-pill-btn" id="gwcCamBtn" title="Camera">🎥</button>
        <button type="button" class="gwc-pill-btn" id="gwcVidMicBtn" title="Mute">🎤</button>
        <button type="button" class="gwc-pill-btn gwc-end-red" id="gwcVidHangBtn" title="End">📞</button>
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
  els.local = document.getElementById("gwcLocal");
  els.audio = document.getElementById("gwcAudio");
  els.barName = document.getElementById("gwcBarName");
  els.timer = document.getElementById("gwcTimer");
  els.miniTimer = document.getElementById("gwcMiniTimer");
  els.miniName = document.getElementById("gwcMiniName");
  els.voiceAvatar = document.getElementById("gwcVoiceAvatar");
  els.mic = document.getElementById("gwcMicBtn");
  els.vidMic = document.getElementById("gwcVidMicBtn");
  els.micLbl = document.getElementById("gwcMicLbl");
  els.cam = document.getElementById("gwcCamBtn");
  els.spk = document.getElementById("gwcSpkBtn");
  els.vidSpk = document.getElementById("gwcVidSpkBtn");
  els.min = document.getElementById("gwcMinBtn");

  document.getElementById("gwcAcceptBtn").addEventListener("click", () => acceptCall());
  document.getElementById("gwcDeclineBtn").addEventListener("click", () => declineCall("declined"));
  document.getElementById("gwcHangBtn").addEventListener("click", () => hangup());
  document.getElementById("gwcVidHangBtn").addEventListener("click", () => hangup());
  document.getElementById("gwcMiniHangBtn").addEventListener("click", () => hangup());
  els.mic.addEventListener("click", toggleMic);
  els.vidMic.addEventListener("click", toggleMic);
  els.cam.addEventListener("click", toggleCam);
  els.spk.addEventListener("click", toggleSpeaker);
  els.vidSpk.addEventListener("click", toggleSpeaker);

  els.min.addEventListener("click", () => els.bar.classList.add("gwc-min"));
  document.getElementById("gwcExpandBtn").addEventListener("click", () => els.bar.classList.remove("gwc-min"));

  document.getElementById("gwcFlipBtn").addEventListener("click", flipCamera);
  document.getElementById("gwcFxBtn").addEventListener("click", () => {
    S.fxOn = !S.fxOn;
    if (els.local) els.local.style.filter = S.fxOn ? "brightness(1.1) contrast(1.06) saturate(1.15)" : "";
    toast(S.fxOn ? "✨ Soft Glow Effect ON" : "Soft Glow Effect OFF");
  });
  document.getElementById("gwcVoiceToVidBtn").addEventListener("click", () => {
    toast("📹 Video mode ke liye Video Call button se call start karein");
  });
  document.getElementById("gwcAddBtn").addEventListener("click", () => {
    toast("🔒 End-to-end encrypted P2P Call");
  });
  document.getElementById("gwcMoreBtn").addEventListener("click", () => {
    toast("🎧 Clear Voice & Low-Data Mode Active");
  });
  document.getElementById("gwcVidMoreBtn").addEventListener("click", () => {
    toast("🎥 480p Low-Data Video Mode Active");
  });
  document.getElementById("gwcShareBtn").addEventListener("click", () => {
    if (S.roomId) {
      toast(`🏠 Room Code: ${S.roomId}`);
    } else {
      toast("🔒 P2P Call active — zero server recording");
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
      video: { facingMode: S.facingMode, width: { ideal: 480 }, height: { ideal: 640 }, frameRate: { ideal: 15, max: 20 } }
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
    if (els.local) els.local.srcObject = S.localStream;
    toast(S.facingMode === "environment" ? "📷 Back Camera" : "🤳 Front Camera");
  } catch (e) {
    toast("⚠️ Camera switch not available on this device");
  }
}

function showBar(label) {
  ensureUi();
  els.bar.classList.remove("hidden", "gwc-min");
  const nm = label || S.peerName || "Player";
  els.barName.textContent = nm;
  if (els.miniName) els.miniName.textContent = nm;
  renderGwcAvatar(els.voiceAvatar, S.peerUid, nm);
  const isVid = S.kind === "video";
  els.bar.classList.toggle("gwc-voice", !isVid);
  els.bar.classList.toggle("gwc-video", isVid);
  if (isVid && els.local && S.localStream) {
    try { els.local.srcObject = S.localStream; els.local.play().catch(() => {}); } catch (e) {}
  }
  updateBar();
}

function updateBar() {
  if (!els.bar || els.bar.classList.contains("hidden")) return;
  const nm = S.peerName || "Player";
  els.barName.textContent = S.phase === "active" ? nm : ("Calling " + nm + "...");
  if (els.miniName) els.miniName.textContent = nm;
  renderGwcAvatar(els.voiceAvatar, S.peerUid, nm);
  if (els.mic) {
    els.mic.textContent = S.muted ? "🎙️" : "🎤";
    els.mic.classList.toggle("gwc-active-white", Boolean(S.muted));
  }
  if (els.vidMic) {
    els.vidMic.textContent = S.muted ? "🔇" : "🎤";
    els.vidMic.classList.toggle("gwc-active-white", Boolean(S.muted));
  }
  if (els.micLbl) els.micLbl.textContent = S.muted ? "Unmute" : "Mute";
  if (els.cam) {
    els.cam.textContent = S.camOff ? "🚫" : "🎥";
    els.cam.classList.toggle("gwc-active-white", Boolean(S.camOff));
  }
  const spkOn = !S.speakerOff;
  if (els.spk) els.spk.classList.toggle("gwc-active-white", spkOn);
  if (els.vidSpk) els.vidSpk.classList.toggle("gwc-active-white", spkOn);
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
      <button type="button" id="gwcChatVoice" class="gwc-head-btn" title="Voice call">📞</button>
      <button type="button" id="gwcChatVideo" class="gwc-head-btn" title="Video call">📹</button>`);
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
    badge.insertAdjacentHTML("beforebegin", `<button type="button" id="gwcGameCall" class="gwc-head-btn" title="Call opponent">📞</button>`);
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
  .gwc-ring{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,.82);backdrop-filter:blur(14px);padding:20px}
  .gwc-ring.hidden,.gwc-bar.hidden{display:none!important}
  .gwc-ring-card{width:100%;max-width:340px;background:linear-gradient(160deg,#0b141a,#111b21);border:1px solid rgba(255,255,255,.14);border-radius:28px;padding:28px 22px 20px;text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.75);animation:gwcPop .18s ease-out}
  @keyframes gwcPop{from{transform:scale(.94);opacity:0}to{transform:scale(1);opacity:1}}
  .gwc-avatar{width:84px;height:84px;margin:0 auto 12px;border-radius:9999px;background:linear-gradient(135deg,#6366f1,#0ea5e9);color:#fff;font-weight:900;font-size:30px;display:flex;align-items:center;justify-content:center;overflow:hidden;box-shadow:0 0 0 6px rgba(56,189,248,.16);animation:gwcPulse 1.6s infinite}
  @keyframes gwcPulse{0%,100%{box-shadow:0 0 0 6px rgba(56,189,248,.16)}50%{box-shadow:0 0 0 16px rgba(56,189,248,.04)}}
  .gwc-ring-name{color:#fff;font-weight:800;font-size:18px}
  .gwc-ring-sub{color:#94a3b8;font-size:12px;margin-top:4px}
  .gwc-ring-actions{display:flex;gap:18px;justify-content:center;margin:22px 0 14px}
  .gwc-btn{border:0;border-radius:9999px;width:72px;height:72px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;cursor:pointer;color:#fff;font-weight:800}
  .gwc-btn span{font-size:22px;line-height:1}
  .gwc-btn em{font-style:normal;font-size:10px;opacity:.9}
  .gwc-accept{background:linear-gradient(135deg,#22c55e,#16a34a);box-shadow:0 12px 30px rgba(34,197,94,.35)}
  .gwc-decline{background:linear-gradient(135deg,#ef4444,#b91c1c);box-shadow:0 12px 30px rgba(239,68,68,.3)}
  .gwc-privacy{color:#94a3b8;font-size:10px;margin:2px 0 0}

  /* Full-Screen Call Overlay */
  .gwc-bar{position:fixed;inset:0;z-index:2147482999;background-color:#0b141a;background-image:radial-gradient(rgba(255,255,255,.04) 1px,transparent 1px),radial-gradient(circle at 50% 28%,rgba(14,165,233,.12),transparent 58%);background-size:22px 22px,100% 100%;display:flex;flex-direction:column;justify-content:space-between;color:#fff;font-family:system-ui,-apple-system,sans-serif;overflow:hidden}
  .gwc-fs-top{position:relative;z-index:5;display:flex;align-items:flex-start;justify-content:space-between;padding:max(16px,env(safe-area-inset-top,16px)) 16px 10px;gap:10px}
  .gwc-fs-title{flex:1;text-align:center;min-width:0;padding-top:4px}
  .gwc-bar-name{color:#ffffff;font-size:19px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 2px 10px rgba(0,0,0,.55)}
  .gwc-enc-row{display:inline-flex;align-items:center;gap:5px;margin-top:3px;font-size:11px;color:#cbd5e1;font-weight:600;text-shadow:0 1px 6px rgba(0,0,0,.6)}
  .gwc-dot{width:6px;height:6px;border-radius:9999px;background:#22c55e;box-shadow:0 0 8px #22c55e;display:inline-block}
  .gwc-timer{color:#e2e8f0;font-size:11px;font-variant-numeric:tabular-nums;font-weight:700}
  .gwc-circle-sm{width:40px;height:40px;border-radius:9999px;background:rgba(30,41,59,.78);border:1px solid rgba(255,255,255,.16);color:#fff;font-size:14px;font-weight:800;display:flex;align-items:center;justify-content:center;cursor:pointer;backdrop-filter:blur(10px);flex:0 0 auto}
  .gwc-fs-right-stack{display:flex;flex-direction:column;gap:10px;align-items:center}
  .gwc-voice .gwc-vid-only{display:none}
  .gwc-video #gwcAddBtn{display:flex}

  /* Voice Center DP */
  .gwc-voice-center{flex:1;display:flex;align-items:center;justify-content:center;padding:20px}
  .gwc-video .gwc-voice-center{display:none}
  .gwc-voice-avatar{width:144px;height:144px;border-radius:9999px;background:linear-gradient(135deg,#4f46e5,#0ea5e9);color:#fff;font-weight:900;font-size:52px;display:flex;align-items:center;justify-content:center;overflow:hidden;border:3px solid rgba(255,255,255,.22);box-shadow:0 22px 60px rgba(0,0,0,.6)}

  /* Video Stage */
  .gwc-video-stage{display:none;position:absolute;inset:0;background:#000}
  .gwc-video .gwc-video-stage{display:block}
  .gwc-remote{width:100%;height:100%;object-fit:cover;background:#050810;display:block}
  .gwc-local{position:absolute;right:14px;bottom:106px;width:108px;height:152px;border-radius:18px;object-fit:cover;background:#0f172a;border:2px solid rgba(255,255,255,.38);box-shadow:0 14px 34px rgba(0,0,0,.7);transform:scaleX(-1);z-index:4}

  /* Bottom Docks */
  .gwc-bottom-wrap{position:relative;z-index:5;padding:0 16px max(22px,env(safe-area-inset-bottom,22px));display:flex;justify-content:center}
  .gwc-voice-dock{width:100%;max-width:360px;background:rgba(22,30,36,.94);border:1px solid rgba(255,255,255,.1);border-radius:28px;padding:18px 14px;display:grid;grid-template-columns:repeat(3,1fr);gap:16px 8px;backdrop-filter:blur(16px);box-shadow:0 18px 46px rgba(0,0,0,.65)}
  .gwc-video .gwc-voice-dock{display:none}
  .gwc-dock-item{display:flex;flex-direction:column;align-items:center;gap:6px;font-size:11px;font-weight:600;color:#cbd5e1}
  .gwc-dock-btn{width:54px;height:54px;border-radius:9999px;border:0;background:rgba(255,255,255,.1);color:#fff;font-size:20px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .12s ease,background .15s ease}
  .gwc-dock-btn:active{transform:scale(.93)}
  .gwc-dock-btn.gwc-active-white,.gwc-pill-btn.gwc-active-white{background:#ffffff!important;color:#0f172a!important}
  .gwc-end-red{background:#ef4444!important;color:#fff!important;box-shadow:0 8px 22px rgba(239,68,68,.42)}

  .gwc-video-dock{display:none;background:rgba(20,27,32,.92);border:1px solid rgba(255,255,255,.14);border-radius:9999px;padding:10px 14px;gap:12px;align-items:center;backdrop-filter:blur(16px);box-shadow:0 16px 40px rgba(0,0,0,.7)}
  .gwc-video .gwc-video-dock{display:flex}
  .gwc-pill-btn{width:46px;height:46px;border-radius:9999px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .12s ease,background .15s ease}
  .gwc-pill-btn:active{transform:scale(.93)}

  /* Minimized Mode (During Gameplay) */
  .gwc-mini-pill{display:none;align-items:center;gap:8px;padding:8px 12px;width:100%}
  .gwc-mini-name{color:#f8fafc;font-size:12px;font-weight:700;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gwc-mini-exp,.gwc-mini-end{width:28px;height:28px;border-radius:9999px;border:0;color:#fff;font-size:12px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center}
  .gwc-mini-exp{background:rgba(56,189,248,.25);color:#7dd3fc}
  .gwc-mini-end{background:#ef4444}
  .gwc-bar.gwc-min{inset:auto;top:12px;right:12px;width:210px;height:auto;border-radius:9999px;background:rgba(15,23,42,.95);border:1px solid rgba(56,189,248,.4);box-shadow:0 14px 36px rgba(0,0,0,.7)}
  .gwc-bar.gwc-min .gwc-fs-top,.gwc-bar.gwc-min .gwc-voice-center,.gwc-bar.gwc-min .gwc-bottom-wrap,.gwc-bar.gwc-min .gwc-video-stage{display:none!important}
  .gwc-bar.gwc-min .gwc-mini-pill{display:flex}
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
