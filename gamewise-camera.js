/* ============================================================================
 * GameWise Filter Camera (Standalone Zero-DB Module)
 * ----------------------------------------------------------------------------
 * - 100% client-side (no server upload, no DB writes, no API limits)
 * - 32 Snapchat-style live color/beauty filters + 18 sticker/frame effects
 * - Direct "Save to Gallery" download straight to the user's phone storage
 * ========================================================================== */
(function () {
  const GW_CAM_FILTERS = [
    { key: "none",      label: "Original",      css: "none" },
    { key: "beauty",    label: "Beauty Smooth", css: "brightness(1.12) contrast(0.96) saturate(1.12)" },
    { key: "porcelain", label: "Porcelain",     css: "brightness(1.16) contrast(0.94) saturate(1.06)" },
    { key: "peach",     label: "Peach Blush",   css: "sepia(0.18) saturate(1.32) brightness(1.08) hue-rotate(-8deg)" },
    { key: "paris",     label: "Paris Rose",    css: "brightness(1.08) contrast(1.04) saturate(1.22) hue-rotate(-14deg)" },
    { key: "sakura",    label: "Sakura Pink",   css: "brightness(1.1) saturate(1.38) hue-rotate(-25deg)" },
    { key: "golden",    label: "Golden Hour",   css: "sepia(0.32) saturate(1.42) brightness(1.07) contrast(1.05)" },
    { key: "sunkiss",   label: "Sun Kissed",    css: "sepia(0.24) saturate(1.48) brightness(1.1)" },
    { key: "honey",     label: "Honey Warm",    css: "sepia(0.36) saturate(1.35) brightness(1.04)" },
    { key: "glow",      label: "Soft Glow",     css: "brightness(1.14) contrast(1.03) saturate(1.18)" },
    { key: "pastel",    label: "Dreamy Pastel", css: "brightness(1.12) contrast(0.88) saturate(1.15)" },
    { key: "vivid",     label: "Vivid HDR",     css: "saturate(1.6) contrast(1.14) brightness(1.04)" },
    { key: "popart",    label: "Pop Art",       css: "saturate(2.0) contrast(1.25) brightness(1.05)" },
    { key: "sunset",    label: "Sunset Warm",   css: "sepia(0.26) saturate(1.55) hue-rotate(-15deg) brightness(1.03)" },
    { key: "tropical",  label: "Tropical Vibe", css: "saturate(1.55) hue-rotate(12deg) brightness(1.06)" },
    { key: "autumn",    label: "Autumn Gold",   css: "sepia(0.45) saturate(1.35) hue-rotate(-12deg) contrast(1.08)" },
    { key: "retro",     label: "Retro 90s",     css: "sepia(0.42) contrast(1.12) saturate(0.92) brightness(0.98)" },
    { key: "vintage",   label: "Vintage Film",  css: "sepia(0.55) contrast(1.18) brightness(0.95) saturate(0.85)" },
    { key: "polaroid",  label: "Polaroid 80s",  css: "sepia(0.3) contrast(1.15) brightness(1.06) saturate(1.1)" },
    { key: "sepia",     label: "Sepia Classic", css: "sepia(0.85) contrast(1.1) brightness(0.98)" },
    { key: "tokyo",     label: "Tokyo Neon",    css: "saturate(1.7) contrast(1.18) hue-rotate(15deg) brightness(1.03)" },
    { key: "cyber",     label: "Cyber Purple",  css: "saturate(1.5) contrast(1.2) hue-rotate(255deg) brightness(1.02)" },
    { key: "synth",     label: "Synthwave",     css: "saturate(1.75) contrast(1.22) hue-rotate(285deg) brightness(1.04)" },
    { key: "matrix",    label: "Matrix Green",  css: "saturate(1.45) hue-rotate(95deg) contrast(1.2) brightness(0.98)" },
    { key: "mint",      label: "Emerald Mint",  css: "saturate(1.25) hue-rotate(120deg) brightness(1.05)" },
    { key: "ocean",     label: "Ocean Teal",    css: "saturate(1.32) hue-rotate(155deg) brightness(1.04)" },
    { key: "arctic",    label: "Arctic Blue",   css: "hue-rotate(180deg) saturate(1.15) brightness(1.08) contrast(1.04)" },
    { key: "moon",      label: "Moonlight",     css: "saturate(0.65) hue-rotate(195deg) contrast(1.18) brightness(0.94)" },
    { key: "cinema",    label: "Matte Cinema",  css: "contrast(1.22) saturate(0.82) brightness(0.96)" },
    { key: "moody",     label: "Moody Dark",    css: "contrast(1.3) brightness(0.86) saturate(0.78)" },
    { key: "bw",        label: "Noir B&W",      css: "grayscale(1) contrast(1.25) brightness(1.02)" },
    { key: "silver",    label: "Silver Chrome", css: "grayscale(1) contrast(1.45) brightness(1.1)" }
  ];

  const GW_CAM_EFFECTS = {
    crown:     { border: "border-4 border-amber-400/85", color: "#fbbf24", sticker: "👑", pos: "top" },
    bunny:     { border: "border-2 border-pink-300/80", color: "#f9a8d4", sticker: "🐰 ✨", pos: "top" },
    cat:       { border: "border-2 border-rose-300/80", color: "#fda4af", sticker: "🐱 💕", pos: "top" },
    halo:      { border: "border-2 border-yellow-300/80", color: "#fde047", sticker: "😇 ✨", pos: "top" },
    devil:     { border: "border-4 border-red-500/80", color: "#ef4444", sticker: "😈 🔥", pos: "top" },
    hearts:    { border: "border-4 border-rose-400/85", color: "#fb7185", sticker: "😍 💖 💕", pos: "top" },
    love:      { border: "border-2 border-pink-500/85", color: "#ec4899", sticker: "🥰 💘 🥰", pos: "top" },
    cool:      { border: "border-4 border-sky-400/85", color: "#38bdf8", sticker: "😎 ⚡", pos: "top" },
    star:      { border: "border-4 border-amber-300/85", color: "#fcd34d", sticker: "🌟 ⭐ 🌟", pos: "top" },
    butterfly: { border: "border-2 border-purple-400/85", color: "#c084fc", sticker: "🦋 ✨ 🦋", pos: "top" },
    fire:      { border: "border-4 border-orange-500/85", color: "#fb923c", sticker: "🔥 💯 🔥", pos: "top" },
    bolt:      { border: "border-4 border-cyan-400/85", color: "#22d3ee", sticker: "⚡ 💥 ⚡", pos: "top" },
    rainbow:   { border: "border-4 border-emerald-400/85", color: "#34d399", sticker: "🌈 ✨ 🌈", pos: "top" },
    neon:      { border: "border-4 border-sky-400 shadow-[0_0_28px_rgba(56,189,248,0.65)]", color: "#38bdf8", sticker: "", pos: "top" },
    sparkle:   { border: "border-2 border-pink-400/85", color: "#f472b6", sticker: "✨ 💖 ✨", pos: "top" },
    party:     { border: "border-4 border-fuchsia-400/85", color: "#e879f9", sticker: "🎉 🥳 🎊", pos: "top" },
    pro:       { border: "border-4 border-indigo-500", color: "#6366f1", sticker: "GAMEWISE", pos: "bottom" }
  };

  let camStream = null;
  let camFacing = "user";
  let camFilter = "none";
  let camFrame = "none";
  let capturedDataUrl = "";

  function notify(msg) {
    const t = document.getElementById("gwToast");
    if (!t) return;
    t.innerText = msg;
    t.classList.remove("hidden");
    clearTimeout(notify._t);
    notify._t = setTimeout(() => t.classList.add("hidden"), 3000);
  }

  function getCssFilter(key) {
    const f = GW_CAM_FILTERS.find(x => x.key === key);
    return f ? f.css : "none";
  }

  function renderChips() {
    const fStrip = document.getElementById("gwCamFiltersStrip");
    const eStrip = document.getElementById("gwCamEffectsStrip");
    if (fStrip && !fStrip.dataset.init) {
      fStrip.dataset.init = "1";
      fStrip.innerHTML = GW_CAM_FILTERS.map(f => {
        const act = f.key === camFilter;
        return `<button type="button" onclick="selectCamFilter('${f.key}', this)" class="gw-cam-chip px-3 py-1 rounded-full text-[11px] ${act ? 'font-extrabold bg-sky-500 text-slate-950' : 'font-bold bg-slate-800 text-slate-200'} shrink-0 cursor-pointer">${f.label}</button>`;
      }).join("");
    }
    if (eStrip && !eStrip.dataset.init) {
      eStrip.dataset.init = "1";
      const effNames = [
        ["none", "None"], ["crown", "Crown"], ["bunny", "Bunny Ears"], ["cat", "Cat Cute"],
        ["halo", "Angel Halo"], ["devil", "Devil Vibes"], ["hearts", "Heart Glow"], ["love", "Love Eyes"],
        ["cool", "Cool Shades"], ["star", "Starry"], ["butterfly", "Butterflies"], ["fire", "Fire Mode"],
        ["bolt", "Lightning"], ["rainbow", "Rainbow"], ["neon", "Neon Rim"], ["sparkle", "Sparkles"],
        ["party", "Party"], ["pro", "GameWise"]
      ];
      eStrip.innerHTML = `<span class="text-[10px] font-bold text-slate-400 uppercase shrink-0">Effects:</span>` +
        effNames.map(([k, lbl]) => `<button type="button" onclick="selectCamFrame('${k}')" class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-slate-900 border border-slate-700 text-slate-200 hover:border-sky-400 shrink-0 cursor-pointer">${lbl}</button>`).join("");
    }
  }

  async function startStream() {
    if (camStream) {
      camStream.getTracks().forEach(t => t.stop());
      camStream = null;
    }
    const vid = document.getElementById("gwCamVideo");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notify("Camera is not supported on this browser.");
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: camFacing, width: { ideal: 1080 }, height: { ideal: 1440 } },
        audio: false
      });
      if (vid) {
        vid.srcObject = camStream;
        vid.style.transform = camFacing === "user" ? "scaleX(-1)" : "none";
        vid.style.filter = getCssFilter(camFilter);
        vid.play().catch(() => {});
      }
    } catch (e) {
      notify("Camera permission is required to take photos.");
    }
  }

  window.openFilterCameraModal = function () {
    const m = document.getElementById("gwFilterCameraModal");
    if (!m) return;
    capturedDataUrl = "";
    const vid = document.getElementById("gwCamVideo");
    const cv = document.getElementById("gwCamPreviewCanvas");
    const lc = document.getElementById("gwCamLiveControls");
    const ca = document.getElementById("gwCamCaptureActions");
    if (vid) vid.classList.remove("hidden");
    if (cv) cv.classList.add("hidden");
    if (lc) lc.classList.remove("hidden");
    if (ca) ca.classList.add("hidden");
    renderChips();
    m.classList.remove("hidden");
    startStream();
  };

  window.closeFilterCameraModal = function () {
    if (camStream) {
      camStream.getTracks().forEach(t => t.stop());
      camStream = null;
    }
    capturedDataUrl = "";
    const c = document.getElementById("gwCamPreviewCanvas");
    if (c) { const ctx = c.getContext("2d"); if (ctx) ctx.clearRect(0, 0, c.width, c.height); }
    const m = document.getElementById("gwFilterCameraModal");
    if (m) m.classList.add("hidden");
  };

  window.flipFilterCamera = function () {
    camFacing = (camFacing === "user") ? "environment" : "user";
    startStream();
  };

  window.selectCamFilter = function (key, btn) {
    camFilter = key || "none";
    const vid = document.getElementById("gwCamVideo");
    if (vid) vid.style.filter = getCssFilter(camFilter);
    document.querySelectorAll(".gw-cam-chip").forEach(el => {
      el.className = "gw-cam-chip px-3 py-1 rounded-full text-[11px] font-bold bg-slate-800 text-slate-200 shrink-0 cursor-pointer";
    });
    if (btn) btn.className = "gw-cam-chip px-3 py-1 rounded-full text-[11px] font-extrabold bg-sky-500 text-slate-950 shrink-0 cursor-pointer";
  };

  window.selectCamFrame = function (frameKey) {
    camFrame = frameKey || "none";
    const ov = document.getElementById("gwCamFrameOverlay");
    const st = document.getElementById("gwCamStickerOverlay");
    if (!ov || !st) return;
    ov.className = "pointer-events-none absolute inset-4 rounded-3xl transition-all duration-200";
    st.textContent = "";
    const eff = GW_CAM_EFFECTS[camFrame];
    if (eff) {
      eff.border.split(" ").forEach(c => { if (c) ov.classList.add(c); });
      st.textContent = eff.sticker;
    }
  };

  window.captureFilterPhoto = function () {
    const vid = document.getElementById("gwCamVideo");
    const canvas = document.getElementById("gwCamPreviewCanvas");
    if (!vid || !canvas || !vid.videoWidth) return;
    const w = vid.videoWidth;
    const h = vid.videoHeight;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.filter = getCssFilter(camFilter);
    if (camFacing === "user") {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(vid, 0, 0, w, h);
    ctx.restore();

    const eff = GW_CAM_EFFECTS[camFrame];
    if (eff) {
      ctx.save();
      ctx.lineWidth = Math.max(8, Math.round(w * 0.014));
      ctx.strokeStyle = eff.color;
      ctx.strokeRect(20, 20, w - 40, h - 40);
      if (eff.sticker) {
        ctx.font = `bold ${Math.round(w * 0.07)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.fillStyle = "#ffffff";
        ctx.fillText(eff.sticker, w / 2, eff.pos === "bottom" ? Math.round(h * 0.94) : Math.round(h * 0.11));
      }
      ctx.restore();
    }

    capturedDataUrl = canvas.toDataURL("image/png");
    vid.classList.add("hidden");
    canvas.classList.remove("hidden");
    document.getElementById("gwCamLiveControls").classList.add("hidden");
    document.getElementById("gwCamCaptureActions").classList.remove("hidden");
  };

  window.retakeFilterPhoto = function () {
    capturedDataUrl = "";
    document.getElementById("gwCamVideo").classList.remove("hidden");
    document.getElementById("gwCamPreviewCanvas").classList.add("hidden");
    document.getElementById("gwCamLiveControls").classList.remove("hidden");
    document.getElementById("gwCamCaptureActions").classList.add("hidden");
  };

  window.downloadCapturedFilterPhoto = function () {
    if (!capturedDataUrl) return;
    const a = document.createElement("a");
    a.href = capturedDataUrl;
    a.download = `GameWise-Photo-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    notify("Photo saved to your phone gallery");
  };
})();
