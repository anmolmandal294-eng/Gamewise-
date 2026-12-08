// GameWise Main Application Logic (ES Module)
    import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
    import {
      getAuth, setPersistence, browserLocalPersistence, signInAnonymously, onAuthStateChanged,
      GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut
    } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
    import {
      getDatabase, ref, push, set, get, update, remove, onValue, off, onDisconnect, query, limitToLast, runTransaction
    } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
    import {
      getFirestore, doc, getDoc, setDoc, collection, getDocs, query as fsQuery, orderBy as fsOrderBy, limit as fsLimit, increment as fsIncrement
    } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

    const firebaseConfig = {
      apiKey: "AIzaSyBgs7Zju9Cf5RVtxFmam00FlpMKZ7yLEpU",
      authDomain: "gamewise-5e33a.firebaseapp.com",
      databaseURL: "https://gamewise-5e33a-default-rtdb.firebaseio.com",
      projectId: "gamewise-5e33a",
      storageBucket: "gamewise-5e33a.firebasestorage.app",
      messagingSenderId: "207734072478",
      appId: "1:207734072478:web:9fbf898256eb662547078f"
    };

    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    setPersistence(auth, browserLocalPersistence).catch(() => {});
    const db = getDatabase(app);
    let fsDb = null;
    try { fsDb = getFirestore(app); } catch (e) { fsDb = null; }
    var gwPlayerAvatarUrl = "";
    var gwPlayerLevelsMap = {};
    try {
      const rawLvls = safeGetStorage("gw_player_levels_v1");
      if (rawLvls) {
        const parsedLvls = JSON.parse(rawLvls);
        if (parsedLvls && typeof parsedLvls === "object") gwPlayerLevelsMap = parsedLvls;
      }
    } catch (e) {}
    var gwPlayerBio = "";
    var gwPrivacyBlockFriendReqs = false;
    var gwPrivacyHideProfileFromStrangers = false;
    var gwNotifBootTs = Date.now();
    var gwNotifiedEventKeys = new Set();
    var gwLiveNotifTimer = null;
    var gwLiveNotifAction = null;
    var gwNotificationsEnabled = true;
    var gwSharedAudioCtx = null;

    // ==================== CLOUDINARY CDN & HYBRID CLOUD CONFIG (v29) ====================
    let gwCloudConfig = {
      cloudName: "grakii2a",
      uploadPreset: "gamewise_icons",
      firestoreEnabled: true,
      cloudinaryEnabled: true
    };

    async function uploadCompressedIconToCloudinary(compressedDataUrl) {
      if (!gwCloudConfig.cloudinaryEnabled || !gwCloudConfig.cloudName || !gwCloudConfig.uploadPreset) {
        return { url: compressedDataUrl, viaCloudinary: false };
      }
      try {
        const formData = new FormData();
        formData.append("file", compressedDataUrl);
        formData.append("upload_preset", gwCloudConfig.uploadPreset.trim());
        formData.append("folder", "gamewise_icons");
        const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(gwCloudConfig.cloudName.trim())}/image/upload`;
        const resp = await fetch(endpoint, { method: "POST", body: formData });
        if (!resp.ok) throw new Error("Cloudinary status " + resp.status);
        const data = await resp.json();
        if (data && data.secure_url) {
          // Optimize CDN delivery automatically (WebP/AVIF auto format, auto quality, 256px square)
          const optUrl = String(data.secure_url).replace("/upload/", "/upload/f_auto,q_auto,w_256,c_limit/");
          return { url: optUrl, viaCloudinary: true };
        }
      } catch (err) {
        console.warn("Cloudinary fallback to compressed local data:", err && err.message);
      }
      return { url: compressedDataUrl, viaCloudinary: false };
    }
    const googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: "select_account" });

    const OWNER_EMAIL = "am6150881@gmail.com";
    const isIOSorMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    const memoryStorage = {};
    function safeGetStorage(key) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return memoryStorage[key] || null;
      }
    }
    function safeSetStorage(key, val) {
      try {
        window.localStorage.setItem(key, val);
      } catch (e) {
        memoryStorage[key] = val;
      }
    }

    let toastTimer = null;
    function showToast(msg) {
      const el = document.getElementById("gwToast");
      if (!el) return;
      el.innerText = msg;
      el.classList.remove("hidden");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        el.classList.add("hidden");
      }, 3400);
    }
    window.addEventListener("error", (ev) => {
      if (ev && ev.message) console.error("GameWise Runtime Error:", ev.message);
    });

    const tabSessionId = "tab_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    function generatePersistentDeviceIdentity() {
      let existing = safeGetStorage("gw_device_id");
      if (existing && /^GW-DEV-[A-Z0-9]{8,}$/.test(existing)) return existing;
      const hwSig = [
        navigator.platform || "P",
        screen.width + "x" + screen.height,
        navigator.hardwareConcurrency || 4,
        Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
      ].join("|");
      let h = 2166136261;
      for (let i = 0; i < hwSig.length; i++) {
        h ^= hwSig.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const randPart = (window.crypto && window.crypto.getRandomValues)
        ? Array.from(window.crypto.getRandomValues(new Uint32Array(2))).map(n => n.toString(36).toUpperCase()).join("").slice(0, 8)
        : Math.random().toString(36).slice(2, 10).toUpperCase();
      const freshId = `GW-DEV-${(h >>> 0).toString(36).toUpperCase()}${randPart}`;
      safeSetStorage("gw_device_id", freshId);
      return freshId;
    }
    let deviceId = generatePersistentDeviceIdentity();

    // ==================== STRICT REAL GMAIL & OWNER VERIFICATION HELPERS ====================
    function isVerifiedGmailAccount(userObj) {
      if (!userObj || userObj.isAnonymous || !userObj.email) return false;
      const emailLower = String(userObj.email).trim().toLowerCase();
      const hasGoogleProvider = Array.isArray(userObj.providerData) &&
        userObj.providerData.some(p => p && p.providerId === "google.com");
      const isGmailAddress = emailLower.endsWith("@gmail.com") || emailLower.endsWith("@googlemail.com");
      return Boolean(hasGoogleProvider && isGmailAddress);
    }

    function isAuthorizedOwnerUser(userObj) {
      if (!isVerifiedGmailAccount(userObj)) return false;
      return String(userObj.email).trim().toLowerCase() === OWNER_EMAIL;
    }

    // ==================== DARK / LIGHT / SYSTEM THEME ENGINE ====================
    const systemDarkMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : { matches: true };
    let currentThemeMode = safeGetStorage("gw_theme_mode") || "dark";

    function applyThemeMode(mode) {
      const rootEl = document.documentElement;
      const effectiveDark = mode === "dark" || (mode === "system" && systemDarkMedia.matches);
      if (effectiveDark) {
        rootEl.classList.remove("light-theme");
      } else {
        rootEl.classList.add("light-theme");
      }

      ["dark", "light", "system"].forEach(m => {
        const btn = document.getElementById(`theme-btn-${m}`);
        if (!btn) return;
        if (m === mode) {
          btn.className = "py-1.5 px-1.5 rounded-lg text-[11px] font-bold bg-indigo-600 text-white transition";
        } else {
          btn.className = "py-1.5 px-1.5 rounded-lg text-[11px] font-bold bg-slate-800 text-slate-300 hover:text-white transition";
        }
      });
    }

    window.setThemeMode = function(mode) {
      currentThemeMode = ["dark", "light", "system"].includes(mode) ? mode : "dark";
      safeSetStorage("gw_theme_mode", currentThemeMode);
      applyThemeMode(currentThemeMode);
    };

    // ==================== MULTI-LANGUAGE DICTIONARY ====================
    const translations = {
      en: {
        menuArcade: "Arcade",
        menuFriends: "Friends & Chat",
        menuLounge: "Global",
        menuStudio: "Developer Studio",
        menuAdmin: "Admin Panel",
        lblLanguage: "Language",
        lblTheme: "Appearance",
        onlineLabel: "online",
        tabArcade: "Arcade",
        tabFriends: "Friends",
        tabLounge: "Global",
        tabStudio: "Studio",
        heroBadge: "Live multiplayer",
        heroTitle: "Play live with anyone",
        heroSubtitle: "Find a match in seconds, add friends and chat privately.",
        btnRandomMatch: "Random match",
        btnRoomCode: "Room code",
        gamesSectionTitle: "Games",
        btnPlayLive: "Play 1v1",
        incomingReqTitle: "Friend requests",
        myFriendsTitle: "Friends",
        myFriendsSub: "Tap a friend to open a private chat.",
        noFriendsMsg: "No friends yet. Send a request from the online list or after a match.",
        liveOnlineTitle: "Online players",
        onlyYouOnline: "No other players are online right now. Share the link to invite friends.",
        privateChatTitle: "Private chat",
        privateChatSub: "Select a friend on the left",
        privateChatEmpty: "Once a friend request is accepted, your private chat appears here.",
        btnChallenge: "Challenge",
        btnSend: "Send",
        statusTitle: "24-hour status",
        statusSub: "Share a mood or a game challenge",
        btnPostStatus: "Post status",
        btnChallengeNow: "Challenge now",
        studioTitle: "Developer Studio",
        studioSub: "Upload a single-file HTML5 game and test it in full screen before publishing.",
        lblGameTitle: "Game title *",
        lblCategory: "Category",
        lblSubType: "Submission type",
        lblPasteCode: "Single-file HTML/JS game code *",
        btnPreview: "Full-screen preview",
        btnUploadGame: "Submit for approval",
        btnExit: "Exit",
        btnAddFriend: "Add friend",
        searchingTitle: "Finding a match…",
        btnPlayBot: "Play vs AI",
        liveMatchChat: "Match chat",
        privateRoomTitle: "Private room",
        selectGameLabel: "Game:",
        btnCreateRoom: "Create room",
        btnJoin: "Join",
        postStatusModalTitle: "New status",
        btnCancel: "Cancel",
        btnPostLive: "Post",
        quickChips: ["Let's play a game!", "Send a friend request!", "Good game!"],
        yourTurn: "Your turn",
        oppTurn: "Waiting for opponent…",
        youWon: "You won the match",
        matchDraw: "Match drawn",
        rematch: "Rematch"
      },
      hi: {
        menuArcade: "गेमवाइज़ आर्केड",
        menuFriends: "फ्रेंड्स और प्राइवेट चैट",
        menuLounge: "ग्लोबल",
        menuStudio: "डेवलपर स्टूडियो",
        menuAdmin: "एडमिन पैनल",
        lblLanguage: "भाषा",
        lblTheme: "थीम मोड",
        onlineLabel: "ऑनलाइन",
        tabArcade: "आर्केड",
        tabFriends: "फ्रेंड्स",
        tabLounge: "ग्लोबल",
        tabStudio: "स्टूडियो",
        heroBadge: "ज़ीरो-लैग ग्लोबल सिंक इंजन",
        heroTitle: "किसी के भी साथ लाइव खेलें",
        heroSubtitle: "रियल-टाइम में नए प्लेयर्स से जुड़ें, फ्रेंड रिक्वेस्ट भेजें और प्राइवेट चैट करें।",
        btnRandomMatch: "रैंडम मैच",
        btnRoomCode: "रूम कोड",
        gamesSectionTitle: "🔥 ज़ीरो-लैग मल्टीप्लेयर गेम्स",
        btnPlayLive: "🎮 लाइव 1v1 खेलें",
        incomingReqTitle: "🔔 नई फ्रेंड रिक्वेस्ट",
        myFriendsTitle: "मेरे फ्रेंड्स",
        myFriendsSub: "प्राइवेट चैट खोलने के लिए फ्रेंड पर टैप करें।",
        noFriendsMsg: "अभी कोई फ्रेंड नहीं है। ऑनलाइन लिस्ट या मैच से रिक्वेस्ट भेजें!",
        liveOnlineTitle: "🟢 लाइव ऑनलाइन प्लेयर्स",
        onlyYouOnline: "अभी कोई अन्य असली प्लेयर ऑनलाइन नहीं है। लिंक शेयर करके दोस्तों को बुलाएं!",
        privateChatTitle: "🔒 प्राइवेट चैट",
        privateChatSub: "बाईं तरफ से किसी फ्रेंड को चुनें",
        privateChatEmpty: "फ्रेंड रिक्वेस्ट स्वीकार होते ही आप यहाँ 100% प्राइवेट चैट कर सकेंगे।",
        btnChallenge: "चैलेंज दें",
        btnSend: "भेजें",
        statusTitle: "✨ 24 घंटे का टेक्स्ट स्टेटस",
        statusSub: "अपना मूड या गेम चैलेंज शेयर करें (लाइव सिंक)",
        btnPostStatus: "+ स्टेटस डालें",
        btnChallengeNow: "⚔️ अभी चैलेंज करें",
        studioTitle: "🛠️ गेमवाइज़ डेवलपर स्टूडियो",
        studioSub: "अपना सिंगल-फाइल HTML5 गेम अपलोड करें और फुल-स्क्रीन प्रीव्यू में बिना लैग के चेक करें।",
        lblGameTitle: "गेम का नाम *",
        lblCategory: "कैटेगरी",
        lblSubType: "अपलोड का तरीका",
        lblPasteCode: "सिंगल-फाइल HTML/JS गेम कोड *",
        btnPreview: "फुल-स्क्रीन प्रीव्यू देखें",
        btnUploadGame: "गेम अपलोड करें",
        btnExit: "बाहर निकलें",
        btnAddFriend: "फ्रेंड बनाएं",
        searchingTitle: "ज़ीरो-लैग मैच जुड़ रहा है...",
        btnPlayBot: "अभी AI बॉट के साथ खेलें",
        liveMatchChat: "लाइव मैच चैट",
        privateRoomTitle: "🔑 प्राइवेट रूम मैच",
        selectGameLabel: "गेम चुनें:",
        btnCreateRoom: "रूम बनाएं",
        btnJoin: "जुड़ें",
        postStatusModalTitle: "नया स्टेटस लिखें",
        btnCancel: "रद्द करें",
        btnPostLive: "लाइव पोस्ट करें",
        quickChips: ["आजा गेम खेलते हैं!", "फ्रेंड रिक्वेस्ट भेजो!", "बढ़िया खेले!"],
        yourTurn: "🟢 आपकी बारी",
        oppTurn: "की बारी...",
        youWon: "🎉 आप मैच जीत गए!",
        matchDraw: "🤝 मैच ड्रॉ रहा!",
        rematch: "🔄 दोबारा खेलें"
      },
      bn: {
        menuArcade: "গেমওয়াইজ আর্কেড",
        menuFriends: "বন্ধু এবং প্রাইভেট চ্যাট",
        menuLounge: "গ্লোবাল",
        menuStudio: "ডেভেলপার স্টুডিও",
        menuAdmin: "অ্যাডমিন প্যানেল",
        lblLanguage: "ভাষা",
        lblTheme: "থিম মোড",
        onlineLabel: "অনলাইন",
        tabArcade: "আর্কেড",
        tabFriends: "বন্ধুরা",
        tabLounge: "গ্লোবাল",
        tabStudio: "স্টুডিও",
        heroBadge: "জিরো-ল্যাগ গ্লোবাল সিঙ্ক ইঞ্জিন",
        heroTitle: "যেকোনো কারো সাথে লাইভ খেলুন",
        heroSubtitle: "রিয়েল-টাইমে খেলোয়াড়দের সাথে যুক্ত হন, ফ্রেন্ড রিকোয়েস্ট পাঠান এবং প্রাইভেট চ্যাট করুন।",
        btnRandomMatch: "র‍্যান্ডম ম্যাচ",
        btnRoomCode: "রুম কোড",
        gamesSectionTitle: "🔥 জিরো-ল্যাগ মাল্টিপ্লেয়ার গেমস",
        btnPlayLive: "🎮 লাইভ 1v1 খেলুন",
        incomingReqTitle: "🔔 নতুন ফ্রেন্ড রিকোয়েস্ট",
        myFriendsTitle: "আমার বন্ধুরা",
        myFriendsSub: "প্রাইভেট চ্যাট খুলতে বন্ধুর নামে ট্যাপ করুন।",
        noFriendsMsg: "এখনও কোনো বন্ধু নেই। অনলাইন তালিকা থেকে রিকোয়েস্ট পাঠান!",
        liveOnlineTitle: "🟢 লাইভ অনলাইন প্লেয়ার",
        onlyYouOnline: "এখন অন্য কোনো আসল প্লেয়ার অনলাইনে নেই। বন্ধুদের আমন্ত্রণ জানান!",
        privateChatTitle: "🔒 প্রাইভেট চ্যাট",
        privateChatSub: "বাম দিক থেকে একজন বন্ধু নির্বাচন করুন",
        privateChatEmpty: "ফ্রেন্ড রিকোয়েস্ট গৃহীত হলে আপনি এখানে ১০০% প্রাইভেট চ্যাট করতে পারবেন।",
        btnChallenge: "চ্যালেঞ্জ",
        btnSend: "পাঠান",
        statusTitle: "✨ ২৪ ঘণ্টার টেক্সট স্ট্যাটাস",
        statusSub: "আপনার গেম চ্যালেঞ্জ শেয়ার করুন",
        btnPostStatus: "+ স্ট্যাটাস দিন",
        btnChallengeNow: "⚔️ চ্যালেঞ্জ করুন",
        studioTitle: "🛠️ ডেভেলপার স্টুডিও",
        studioSub: "আপনার HTML5 গেম আপলোড করুন এবং ফুল-স্ক্রিন প্রিভিউ দেখুন।",
        lblGameTitle: "গেমের নাম *",
        lblCategory: "ক্যাটাগরি",
        lblSubType: "আপলোডের ধরন",
        lblPasteCode: "HTML/JS কোড পেস্ট করুন *",
        btnPreview: "ফুল-স্ক্রিন প্রিভিউ",
        btnUploadGame: "আপলোড করুন",
        btnExit: "বের হন",
        btnAddFriend: "বন্ধু করুন",
        searchingTitle: "লাইভ ম্যাচ খোঁজা হচ্ছে...",
        btnPlayBot: "AI বটের সাথে খেলুন",
        liveMatchChat: "লাইভ ম্যাচ চ্যাট",
        privateRoomTitle: "🔑 প্রাইভেট রুম ম্যাচ",
        selectGameLabel: "গেম নির্বাচন করুন:",
        btnCreateRoom: "রুম তৈরি করুন",
        btnJoin: "যোগ দিন",
        postStatusModalTitle: "নতুন স্ট্যাটাস লিখুন",
        btnCancel: "বাতিল",
        btnPostLive: "পোস্ট করুন",
        quickChips: ["এসো গেম খেলি!", "ফ্রেন্ড রিকোয়েস্ট পাঠাও!", "দারুণ খেলেছ!"],
        yourTurn: "🟢 আপনার চাল",
        oppTurn: "এর চাল...",
        youWon: "🎉 আপনি জিতেছেন!",
        matchDraw: "🤝 ম্যাচ ড্র!",
        rematch: "🔄 আবার খেলুন"
      },
      es: {
        menuArcade: "Arcade GameWise",
        menuFriends: "Amigos y Chat Privado",
        menuLounge: "Global",
        menuStudio: "Estudio Dev",
        menuAdmin: "Panel Admin",
        lblLanguage: "Idioma",
        lblTheme: "Modo de Tema",
        onlineLabel: "En línea",
        tabArcade: "Arcade",
        tabFriends: "Amigos",
        tabLounge: "Global",
        tabStudio: "Estudio",
        heroBadge: "Motor Global Sin Lag",
        heroTitle: "Juega en Vivo con Todos",
        heroSubtitle: "Conecta en tiempo real, envía solicitudes de amistad y chatea en privado.",
        btnRandomMatch: "Partida Rápida",
        btnRoomCode: "Código de Sala",
        gamesSectionTitle: "🔥 Juegos Multijugador Sin Lag",
        btnPlayLive: "🎮 Jugar 1v1 en Vivo",
        incomingReqTitle: "🔔 Solicitudes de Amistad",
        myFriendsTitle: "Mis Amigos",
        myFriendsSub: "Toca un amigo para abrir el chat privado.",
        noFriendsMsg: "Aún no tienes amigos. ¡Envía solicitudes desde la lista en línea!",
        liveOnlineTitle: "🟢 Jugadores en Línea",
        onlyYouOnline: "No hay otros jugadores reales en línea ahora. ¡Comparte el enlace!",
        privateChatTitle: "🔒 Chat Privado",
        privateChatSub: "Selecciona un amigo a la izquierda",
        privateChatEmpty: "Cuando acepten tu solicitud, podrán chatear 100% en privado aquí.",
        btnChallenge: "Retar",
        btnSend: "Enviar",
        statusTitle: "✨ Estados de 24h",
        statusSub: "Comparte tu reto de juego en vivo",
        btnPostStatus: "+ Publicar Estado",
        btnChallengeNow: "⚔️ Retar Ahora",
        studioTitle: "🛠️ Estudio de Desarrolladores",
        studioSub: "Sube tu juego HTML5 y pruébalo en pantalla completa sin lag.",
        lblGameTitle: "Título del Juego *",
        lblCategory: "Categoría",
        lblSubType: "Tipo de Envío",
        lblPasteCode: "Pega el Código HTML/JS *",
        btnPreview: "Vista Previa Pantalla Completa",
        btnUploadGame: "Subir y Optimizar",
        btnExit: "Salir",
        btnAddFriend: "Agregar Amigo",
        searchingTitle: "Buscando Partida Sin Lag...",
        btnPlayBot: "Jugar contra Bot IA",
        liveMatchChat: "Chat de Partida",
        privateRoomTitle: "🔑 Sala Privada",
        selectGameLabel: "Elige Juego:",
        btnCreateRoom: "Crear Sala",
        btnJoin: "Unirse",
        postStatusModalTitle: "Publicar Estado 24h",
        btnCancel: "Cancelar",
        btnPostLive: "Publicar",
        quickChips: ["¡Juguemos una partida!", "¡Envía solicitud!", "¡Buen juego!"],
        yourTurn: "🟢 Tu Turno",
        oppTurn: "Turno...",
        youWon: "🎉 ¡Ganaste la Partida!",
        matchDraw: "🤝 ¡Empate!",
        rematch: "🔄 Revancha"
      }
    };

    let currentLang = safeGetStorage("gw_lang") || "en";
    const _mlSel = document.getElementById("menuLanguageSelect"); if (_mlSel) _mlSel.value = currentLang;
    const _slSel = document.getElementById("settingsLangSelect"); if (_slSel) _slSel.value = currentLang;

    function t(key) {
      return (translations[currentLang] && translations[currentLang][key]) || translations.en[key] || key;
    }

    window.changeAppLanguage = function(lang) {
      currentLang = translations[lang] ? lang : "en";
      safeSetStorage("gw_lang", currentLang);
      const _mlSel = document.getElementById("menuLanguageSelect"); if (_mlSel) _mlSel.value = currentLang;
    const _slSel = document.getElementById("settingsLangSelect"); if (_slSel) _slSel.value = currentLang;
      applyTranslations();
      renderGames();
      renderMyFriends();
      renderOnlinePlayers(latestOnlineList);
      if (typeof activePrivateFriend !== "undefined" && activePrivateFriend && activePrivateFriend.uid) {
        const subEl = document.getElementById("privateChatSub");
        const isBlk = Boolean(blockedUsersMap[activePrivateFriend.uid] || (myFriendsMap[activePrivateFriend.uid] && myFriendsMap[activePrivateFriend.uid].blocked));
        if (subEl && !isBlk) {
          const isOnlineNow = (latestOnlineList || []).some(p => p && p.uid === activePrivateFriend.uid);
          subEl.innerText = isOnlineNow ? "🟢 Active now" : "⚫ Offline";
          subEl.className = isOnlineNow ? "text-[10px] text-emerald-400 font-semibold truncate" : "text-[10px] text-slate-400 truncate";
        }
      }
      renderStatuses(latestStatusList);
      if (currentUserUid && deviceId) {
        update(ref(db, `presence/${deviceId}`), { lang: currentLang, ts: Date.now() }).catch(() => {});
      }
    };

    function applyTranslations() {
      document.querySelectorAll("[data-i18n]").forEach(el => {
        const key = el.getAttribute("data-i18n");
        if (key && translations[currentLang][key]) {
          el.innerText = translations[currentLang][key];
        }
      });
      const chipsBar = document.getElementById("quickChipsBar");
      if (chipsBar) {
        const chips = t("quickChips");
        chipsBar.innerHTML = `
          <button type="button" onclick="sendQuickText('🔥')" class="hover:scale-125 transition">🔥</button>
          <button type="button" onclick="sendQuickText('🎮')" class="hover:scale-125 transition">🎮</button>
          <button type="button" onclick="sendQuickText('😂')" class="hover:scale-125 transition">😂</button>
          <button type="button" onclick="sendQuickText('🏆')" class="hover:scale-125 transition">🏆</button>
          ${chips.map(c => `<button type="button" onclick="sendQuickText('${escapeHTML(c)}')" class="text-xs bg-slate-800 px-2.5 py-0.5 rounded text-slate-300 hover:text-white shrink-0">${escapeHTML(c)}</button>`).join("")}
        `;
      }
    }

    let currentUserUid = null;
    let playerName = safeGetStorage("gw_player_name") || "Player_" + Math.floor(100 + Math.random() * 899);
    let currentChatRoom = "hindi";
    let activeGameObj = null;
    let listenersInitialized = false;
    let authInProgress = false;

    // Developer & Owner Gmail Profile State
    let devGoogleProfile = null;
    let isOwnerVerified = false;
    let registeredDevelopersList = [];
    let verifiedDevelopersMap = {};
    let gamePlaysMap = {};

    function emailToFirebaseKey(emailStr) {
      return String(emailStr || "").trim().toLowerCase().replace(/[.#$/\[\]]/g, "_");
    }

    function isAdminGameRecord(g) {
      if (!g) return false;
      const em = String(g.authorEmail || "").trim().toLowerCase();
      const au = String(g.author || "").trim().toLowerCase();
      return em === OWNER_EMAIL || au === "am6150881" || au === OWNER_EMAIL || au === "admin verified";
    }

    function getGameDisplayAuthor(g) {
      if (isAdminGameRecord(g)) return "Admin Verified";
      return String((g && g.author) || "Developer");
    }

    function isEmailVerifiedDeveloper(emailStr) {
      const clean = String(emailStr || "").trim().toLowerCase();
      if (!clean) return false;
      if (clean === OWNER_EMAIL) return true;
      return Boolean(verifiedDevelopersMap[emailToFirebaseKey(clean)] && verifiedDevelopersMap[emailToFirebaseKey(clean)].verified);
    }

    function getPublicRoleBadgeHtml(emailStr, roleHint = "", verifiedHint = false, compact = false) {
      const clean = String(emailStr || "").trim().toLowerCase();
      const isAdmin = (clean === OWNER_EMAIL || roleHint === "admin");
      if (isAdmin) {
        return compact
          ? `<span class="inline-flex items-center gap-0.5 text-[9px] font-extrabold text-amber-300" title="GameWise Owner & Verified Admin"><span class="gw-verified-tick gw-verified-tick-gold">✓</span></span>`
          : `<span class="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full gw-badge-admin" title="Official Verified Admin">Admin <span class="gw-verified-tick gw-verified-tick-gold">✓</span></span>`;
      }
      const isDev = Boolean((clean && clean.endsWith("@gmail.com")) || roleHint === "dev");
      const isVerDev = Boolean(verifiedHint || isEmailVerifiedDeveloper(clean));
      if (isDev) {
        if (compact) {
          return isVerDev
            ? `<span class="inline-flex items-center gap-0.5 text-[9px] font-extrabold text-sky-300" title="Verified Developer"><span class="gw-verified-tick">✓</span></span>`
            : `<span class="inline-flex items-center text-[9px] font-semibold text-indigo-300" title="GameWise Developer">Dev</span>`;
        }
        return isVerDev
          ? `<span class="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full gw-badge-dev" title="Admin-Verified Developer">Dev <span class="gw-verified-tick">✓</span></span>`
          : `<span class="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full gw-badge-dev" title="Registered Developer">Developer</span>`;
      }
      return "";
    }

    function updateHeaderPlayerTagUI() {
      const tagBtn = document.getElementById("playerTag");
      if (tagBtn) {
        tagBtn.className = "hidden";
        tagBtn.innerHTML = "";
      }
      const bOrb = document.getElementById("bottomProfileOrb");
      if (bOrb) {
        const av = (typeof sanitizeSafeAvatarUrl === "function" && gwPlayerAvatarUrl) ? sanitizeSafeAvatarUrl(gwPlayerAvatarUrl) : "";
        bOrb.innerHTML = av
          ? `<img src="${escapeHTML(av)}" alt="" class="w-full h-full object-cover rounded-full" />`
          : `<span class="gw-ico" aria-hidden="true">person</span>`;
      }
    }

    var registeredPlayerProfile = null;
    function getStoredLoginSource() {
      return safeGetStorage("gw_login_source_v1") || "developer";
    }
    function setStoredLoginSource(src) {
      safeSetStorage("gw_login_source_v1", src);
    }

    window.handleHeaderProfileClick = function() {
      // Developers & Admin open their profile window; Registered Players & Guests open Rename/Player modal!
      if (devGoogleProfile && devGoogleProfile.email) {
        window.openDeveloperProfileWindow();
      } else {
        window.openNameEditModal();
      }
    };

    // Real-time Match & Room state
    let currentRoomId = null;
    let currentRoomRef = null;
    let currentGameStateRef = null;
    let currentCustomSyncRef = null;
    let activeLobbyWaitRef = null;
    let activeRoomWatchRef = null;
    let matchTimeout = null;
    let countdownInterval = null;
    // v77: AI fallback — search real players for a limited time, then our own Master AI takes the seat.
    const GW_AI_SEARCH_MS = 15000;
    const GW_AI_ROOM_ADOPT_MS = 22000;
    let gwAiFallbackTimer = null;
    let gwAiFallbackTick = null;
    let gwAiFallbackDeadline = 0;
    let gwLobbyHumansCache = [];
    let heartbeatInterval = null;
    let ghostSweepInterval = null;
    let myRole = "p1";
    let currentOpponentUid = null;
    let currentOpponentName = "AI Bot";
    let isBotMatch = false;
    let botPaceTimer = null;

    // Friends & Private Chat state
    let myFriendsMap = {};
    let activePrivateFriend = null;

    // ---- GameWise Calls bridge (v64) -------------------------------------
    // gamewise-calls.js is a separate module; it reads live values from here so
    // that calls always use the *current* user, chat partner and room.
    try {
      window.GameWiseCallHost = {
        version: "64",
        getMyUid: () => (auth.currentUser && auth.currentUser.uid) || currentUserUid || null,
        myName: () => {
          try { if (playerName && String(playerName).trim()) return String(playerName).trim(); } catch (e) {}
          try {
            const el = document.getElementById("myProfileName") || document.getElementById("profileName");
            if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
          } catch (e) {}
          return "Player";
        },
        getActiveFriend: () => (activePrivateFriend && activePrivateFriend.uid
          ? { uid: activePrivateFriend.uid, name: activePrivateFriend.name || "Friend" }
          : null),
        getRoomId: () => currentRoomId || null,
        toast: (msg) => { try { showToast(msg); } catch (e) {} }
      };
    } catch (e) {}
    let activePrivateChatRef = null;
    let communityGamesList = [];
    let disabledBuiltinMap = {};
    let pendingGamesList = [];
    let rejectedGamesMap = {};
    let selectedStudioIconData = "";
    let editingIconContext = { pathType: "", idOrKey: "", newIconData: "" };
    let latestOnlineList = [];
    let latestStatusList = [];

    // Dedicated Full-Screen Preview state
    let activePreviewPayload = { type: "code", code: "", url: "", title: "", pendingKey: null };

    updateHeaderPlayerTagUI();

    function escapeHTML(str) {
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    const bannedWords = ["gaali", "abuse", "spam", "idiot", "stupid"];
    function cleanText(str) {
      let clean = str;
      bannedWords.forEach(w => {
        clean = clean.replace(new RegExp(w, "gi"), "***");
      });
      return escapeHTML(clean);
    }

    // ==================== DEVELOPER USER PROFILE WINDOW & STATS ====================
    function refreshDeveloperProfileWindow() {
      const winEl = document.getElementById("developerProfileWindow");
      if (!devGoogleProfile || !devGoogleProfile.email) {
        if (winEl) winEl.classList.add("hidden");
        return;
      }

      const emailLower = devGoogleProfile.email.toLowerCase();
      const myAccepted = communityGamesList.filter(g => String(g.authorEmail || "").toLowerCase() === emailLower);
      const myPending = pendingGamesList.filter(g => String(g.authorEmail || "").toLowerCase() === emailLower);
      const myRejected = rejectedGamesMap ? Object.entries(rejectedGamesMap)
        .map(([k, v]) => ({ key: k, ...v }))
        .filter(g => String(g.authorEmail || "").toLowerCase() === emailLower) : [];
      const totalSubmitted = myAccepted.length + myPending.length + myRejected.length;

      document.getElementById("profileWinName").innerText = devGoogleProfile.name || playerName;
      document.getElementById("profileWinEmail").innerText = devGoogleProfile.email;
      const renameBtn = document.getElementById("ownerRenameDevProfileBtn");
      if (renameBtn) {
        renameBtn.classList.toggle("hidden", !isOwnerVerified);
      }
      const roleBadgeEl = document.getElementById("profileWinRoleBadge");
      if (roleBadgeEl) {
        roleBadgeEl.innerHTML = getPublicRoleBadgeHtml(devGoogleProfile.email, isOwnerVerified ? "admin" : "dev", isEmailVerifiedDeveloper(devGoogleProfile.email), false);
        roleBadgeEl.classList.remove("hidden");
      }
      const avatarBox = document.getElementById("profileWinAvatar");
      if (devGoogleProfile.photoURL) {
        avatarBox.innerHTML = `<img src="${escapeHTML(devGoogleProfile.photoURL)}" alt="Profile" class="w-full h-full object-contain bg-slate-950 p-0.5 rounded-xl" />`;
      } else {
        avatarBox.innerText = "👤";
      }

      document.getElementById("profStatTotal").innerText = totalSubmitted;
      document.getElementById("profStatPending").innerText = myPending.length;
      document.getElementById("profStatApproved").innerText = myAccepted.length;
      document.getElementById("profStatRevenue").innerText = "Coming Soon";

      const listBox = document.getElementById("developerGamesBreakdownList");
      if (!totalSubmitted) {
        listBox.innerHTML = `<p class="text-xs text-slate-500">No games submitted yet. Upload a game from Studio to track status.</p>`;
        return;
      }

      const rows = [
        ...myPending.map(g => ({
          idOrKey: g.key,
          pathType: "pending_games",
          title: g.title,
          category: g.category,
          iconData: g.iconData || "",
          statusLabel: "⏳ Pending",
          statusClass: "bg-amber-500/20 text-amber-300 border-amber-500/30"
        })),
        ...myRejected.map(g => {
          let rLabel = "❌ Rejected";
          let rReason = g.adminFeedback || "Rejected by the admin.";
          if (g.rejectType === "icon" || (g.iconRejected && !g.gameRejected)) {
            rLabel = "🖼️ Icon Rejected";
            rReason = "The icon was the issue. Use 'Edit Icon' to replace only the icon.";
          } else if (g.rejectType === "game" || (g.gameRejected && !g.iconRejected)) {
            rLabel = "Game Rejected";
            rReason = "The game was the issue. Fix the code, URL or gameplay and submit it again from Studio.";
          } else if (g.rejectType === "both" || (g.iconRejected && g.gameRejected)) {
            rLabel = "⛔ Icon & Game Rejected";
            rReason = "Both the icon and the game were the issue. Replace the icon, fix the game and submit again.";
          }
          return {
            idOrKey: g.key,
            pathType: "rejected_games",
            title: g.title,
            category: g.category,
            iconData: g.iconData || "",
            statusLabel: rLabel,
            reasonText: rReason,
            statusClass: "bg-rose-500/20 text-rose-300 border-rose-500/30"
          };
        }),
        ...myAccepted.map(g => ({
          idOrKey: g.id,
          pathType: "approved_games",
          title: g.title,
          category: g.category,
          iconData: g.iconData || "",
          statusLabel: "✅ Accepted",
          statusClass: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
        }))
      ];

      listBox.innerHTML = rows.map(item => {
        const thumbHtml = item.iconData
          ? `<img src="${escapeHTML(item.iconData)}" alt="Icon" class="w-10 h-10 rounded-lg object-contain bg-slate-950 p-0.5 border border-slate-700 shrink-0" />`
          : `<div class="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-lg shrink-0"><span class="gw-ico text-lg text-slate-400" aria-hidden="true">sports_esports</span></div>`;
        return `
        <div class="bg-slate-900/85 border border-slate-800 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 animate-profile-in">
          <div class="flex items-center gap-3 min-w-0">
            ${thumbHtml}
            <div class="min-w-0">
              <h4 class="text-xs font-extrabold text-white truncate">${escapeHTML(item.title)} <span class="text-slate-400 font-semibold">(${escapeHTML(item.category)})</span></h4>
              ${item.reasonText ? `<p class="text-[11px] text-amber-300 font-semibold mt-0.5">${escapeHTML(item.reasonText)}</p>` : ""}
              <p class="text-[11px] text-slate-400 mt-0.5">Ad Revenue: <span class="text-pink-400 font-semibold">Coming Soon</span></p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 no-select">
            <button type="button" onclick="openEditGameIconModal('${escapeHTML(item.pathType)}', '${escapeHTML(item.idOrKey)}')" class="text-[11px] bg-sky-600/25 hover:bg-sky-600 text-sky-300 hover:text-white border border-sky-500/30 font-bold px-2.5 py-1 rounded-lg transition cursor-pointer">
              ✏️ Edit Icon
            </button>
            <span class="text-[11px] font-bold border px-2.5 py-1 rounded-lg ${item.statusClass}">${item.statusLabel}</span>
            <span class="text-[10px] font-bold bg-slate-800 text-amber-300 px-2 py-1 rounded-lg">💰 Coming Soon</span>
          </div>
        </div>
      `;
      }).join("");
    }

    window.openDeveloperProfileWindow = function() {
      if (!devGoogleProfile || !devGoogleProfile.email) {
        showToast("🔒 Please sign in with your Gmail account first.");
        return;
      }
      refreshDeveloperProfileWindow();
      const winEl = document.getElementById("developerProfileWindow");
      const contentEl = document.getElementById("profileWinContent");
      winEl.classList.remove("hidden");
      if (contentEl) {
        contentEl.classList.remove("animate-profile-in");
        void contentEl.offsetWidth;
        contentEl.classList.add("animate-profile-in");
      }
    };

    window.closeDeveloperProfileWindow = function() {
      document.getElementById("developerProfileWindow").classList.add("hidden");
    };

    window.openOwnerDevRenameModal = function() {
      if (!isOwnerVerified || !devGoogleProfile) {
        showToast("⛔ Only Admin can rename the Developer Profile.");
        return;
      }
      const inp = document.getElementById("ownerDevRenameInput");
      if (inp) inp.value = devGoogleProfile.name || "";
      document.getElementById("ownerDevRenameModal").classList.remove("hidden");
      setTimeout(() => { if (inp) inp.focus(); }, 50);
    };

    window.closeOwnerDevRenameModal = function() {
      document.getElementById("ownerDevRenameModal").classList.add("hidden");
    };

    window.submitOwnerDevRenameForm = async function(e) {
      e.preventDefault();
      if (!isOwnerVerified || !devGoogleProfile) {
        showToast("⛔ Only Admin can rename the Developer Profile.");
        closeOwnerDevRenameModal();
        return;
      }
      const inp = document.getElementById("ownerDevRenameInput");
      const newName = (inp && inp.value.trim() || "").slice(0, 24);
      if (!newName) return;

      devGoogleProfile.name = newName;
      playerName = newName.slice(0, 20);
      safeSetStorage("gw_owner_dev_name", newName);
      safeSetStorage("gw_player_name", playerName);
      if (deviceId) {
        update(ref(db, `presence/${deviceId}`), { name: playerName, roleBadge: "admin", isVerifiedBadge: true, ts: Date.now() }).catch(() => {});
      }
      try {
        await set(ref(db, "owner_profile/displayName"), newName);
        if (devGoogleProfile.uid) {
          await update(ref(db, `developers/${devGoogleProfile.uid}`), { name: newName, ts: Date.now() }).catch(() => {});
        }
      } catch (err) {
        console.warn("owner_profile save:", err && err.code);
      }
      updateDeveloperAndOwnerUI();
      refreshDeveloperProfileWindow();
      closeOwnerDevRenameModal();
      showToast(`✅ Admin Developer Profile renamed to "${newName}"!`);
    };

    // ==================== DEVELOPER & OWNER GMAIL VERIFICATION SYNC ====================
    function updateDeveloperAndOwnerUI() {
      const nameEl = document.getElementById("devAccountName");
      const emailEl = document.getElementById("devAccountEmail");
      const pillEl = document.getElementById("devVerifiedPill");
      const lockedPillEl = document.getElementById("devLockedPill");
      const loginBtn = document.getElementById("devGoogleLoginBtn");
      const openProfBtn = document.getElementById("devOpenProfileBtn");
      const logoutBtn = document.getElementById("devGoogleLogoutBtn");
      const avatarEl = document.getElementById("devAvatarBadge");
      const badgeEl = document.getElementById("devSubmittedCountBadge");
      const lockedGateCard = document.getElementById("studioLockedGateCard");
      const unlockedWorkspace = document.getElementById("studioUnlockedWorkspace");
      const studioTabIcon = document.getElementById("studioTabIcon");
      const menuStudioLockBadge = document.getElementById("menuStudioLockBadge");
      const menuAdminStatusPill = document.getElementById("menuAdminStatusPill");

      const isUnlocked = Boolean(devGoogleProfile && devGoogleProfile.email);

      if (menuAdminStatusPill) {
        if (isOwnerVerified) {
          menuAdminStatusPill.innerText = "✓ Owner";
          menuAdminStatusPill.className = "text-[10px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded";
        } else {
          menuAdminStatusPill.innerText = "Google";
          menuAdminStatusPill.className = "text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded";
        }
      }

      if (isUnlocked) {
        nameEl.innerText = devGoogleProfile.name || playerName;
        emailEl.innerText = devGoogleProfile.email;
        pillEl.innerHTML = isOwnerVerified
          ? `Owner <span class="gw-verified-tick gw-verified-tick-gold ml-0.5">✓</span>`
          : (isEmailVerifiedDeveloper(devGoogleProfile.email)
              ? `🛠️ Verified Developer <span class="gw-verified-tick ml-0.5">✓</span>`
              : `🛠️ Verified Gmail Developer`);
        pillEl.classList.remove("hidden");
        updateHeaderPlayerTagUI();
        lockedPillEl.classList.add("hidden");
        loginBtn.classList.add("hidden");
        if (openProfBtn) openProfBtn.classList.remove("hidden");
        logoutBtn.classList.remove("hidden");
        if (devGoogleProfile.photoURL) {
          avatarEl.innerHTML = `<img src="${escapeHTML(devGoogleProfile.photoURL)}" alt="Dev" class="w-full h-full object-contain bg-slate-950 p-0.5 rounded-xl" />`;
        } else {
          avatarEl.innerHTML = "✅";
        }
        const myCount = communityGamesList.filter(g => g.authorEmail === devGoogleProfile.email).length
                      + pendingGamesList.filter(g => g.authorEmail === devGoogleProfile.email).length;
        badgeEl.innerText = `${myCount} Games • Dev Rev: Soon`;
        lockedGateCard.classList.add("hidden");
        unlockedWorkspace.classList.remove("hidden");
        if (studioTabIcon) studioTabIcon.innerHTML = '<svg class="humbleicons hi-lock-open w-5 h-5" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-4-6V7a4 4 0 1 1 8 0M7 20h10a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1z"/></svg>';
        if (menuStudioLockBadge) {
          menuStudioLockBadge.innerText = "✓ Verified";
          menuStudioLockBadge.className = "text-[10px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded";
        }
        refreshDeveloperProfileWindow();
      } else {
        nameEl.innerText = "Developer Studio Locked";
        emailEl.innerText = "Verify your real @gmail.com Google account to unlock game uploading and User Profile stats.";
        pillEl.classList.add("hidden");
        lockedPillEl.classList.remove("hidden");
        loginBtn.classList.remove("hidden");
        if (openProfBtn) openProfBtn.classList.add("hidden");
        logoutBtn.classList.add("hidden");
        avatarEl.innerHTML = "🔒";
        badgeEl.innerText = "🔒 Locked";
        lockedGateCard.classList.remove("hidden");
        unlockedWorkspace.classList.add("hidden");
        if (studioTabIcon) studioTabIcon.innerHTML = '<svg class="humbleicons hi-lock w-5 h-5" xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 14v2m-4-6V8a4 4 0 1 1 8 0v2m-9 9h10a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1z"/></svg>';
        if (menuStudioLockBadge) {
          menuStudioLockBadge.innerText = "Google";
          menuStudioLockBadge.className = "text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded";
        }
        updateHeaderPlayerTagUI();
        refreshDeveloperProfileWindow();
      }
    }

    async function syncActiveDeveloperSession(userObj) {
      if (!userObj || !isVerifiedGmailAccount(userObj)) return;
      const cleanEmail = String(userObj.email).trim().toLowerCase();
      const devRecordRef = ref(db, `developers/${userObj.uid}`);
      const activeDevName = (devGoogleProfile && devGoogleProfile.uid === userObj.uid && devGoogleProfile.name)
        ? devGoogleProfile.name
        : (userObj.displayName || cleanEmail.split("@")[0]).trim();
      await set(devRecordRef, {
        uid: userObj.uid,
        name: activeDevName,
        email: cleanEmail,
        photoURL: userObj.photoURL || "",
        verifiedGmail: true,
        sdkVerified: true,
        sdkVersion: "3.5.0",
        activeSession: true,
        ts: Date.now()
      }).catch(() => {});
      onDisconnect(devRecordRef).remove().catch(() => {});
    }

    async function clearDeveloperSessionEntry(uidToRemove) {
      if (!uidToRemove) return;
      await remove(ref(db, `developers/${uidToRemove}`)).catch(() => {});
    }

    async function handleVerifiedGoogleUser(userObj, openProfileWindowAfter = false, explicitSource = null) {
      if (!isVerifiedGmailAccount(userObj)) {
        devGoogleProfile = null;
        registeredPlayerProfile = null;
        isOwnerVerified = false;
        updateDeveloperAndOwnerUI();
        updateHeaderPlayerTagUI();
        return false;
      }

      const loginSource = explicitSource || getStoredLoginSource() || "developer";
      const cleanEmail = String(userObj.email).trim().toLowerCase();

      // CHANNEL 1: Official Registered Player (Logged in from Player Name box — NOT Developer, NOT Admin, CAN Rename!)
      if (loginSource === "player") {
        devGoogleProfile = null;
        isOwnerVerified = false;
        const savedRegName = safeGetStorage(`gw_reg_player_name_${userObj.uid}`);
        const resolvedPlayerName = (savedRegName || userObj.displayName || cleanEmail.split("@")[0]).trim().slice(0, 16);
        registeredPlayerProfile = {
          uid: userObj.uid,
          name: resolvedPlayerName,
          email: cleanEmail,
          photoURL: userObj.photoURL || "",
          role: "registered_player",
          loginSource: "player"
        };
        playerName = resolvedPlayerName;
        safeSetStorage("gw_player_name", playerName);
        updateDeveloperAndOwnerUI();
        updateHeaderPlayerTagUI();
        if (currentUserUid && deviceId) {
          update(ref(db, `presence/${deviceId}`), {
            name: playerName,
            roleBadge: "registered",
            loginSource: "player",
            isVerifiedBadge: false,
            avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
            ts: Date.now()
          }).catch(() => {});
        }
        const regPayload = {
          uid: userObj.uid,
          name: playerName,
          email: cleanEmail,
          role: "registered_player",
          loginSource: "player",
          updatedAt: Date.now()
        };
        if (fsDb && gwCloudConfig.firestoreEnabled) {
          getDoc(doc(fsDb, "registered_players", userObj.uid)).then((snap) => {
            if (snap && snap.exists() && snap.data().levels && typeof snap.data().levels === "object") {
              const cloudLvls = snap.data().levels;
              Object.keys(cloudLvls).forEach((k) => {
                const cv = Math.max(1, parseInt(cloudLvls[k], 10) || 1);
                gwPlayerLevelsMap[k] = Math.max(parseInt(gwPlayerLevelsMap[k], 10) || 1, cv);
              });
              safeSetStorage("gw_player_levels_v1", JSON.stringify(gwPlayerLevelsMap));
            }
          }).catch(() => {});
          setDoc(doc(fsDb, "registered_players", userObj.uid), regPayload, { merge: true }).catch(() => {
            set(ref(db, `registered_players/${userObj.uid}`), regPayload).catch(() => {});
          });
        } else {
          set(ref(db, `registered_players/${userObj.uid}`), regPayload).catch(() => {});
        }
        return true;
      }

      // CHANNEL 2 & 3: Admin Panel ("admin") OR Developer Studio ("developer")
      registeredPlayerProfile = null;
      isOwnerVerified = (loginSource === "admin" || isAuthorizedOwnerUser(userObj)) && isAuthorizedOwnerUser(userObj);
      let resolvedDevName = (userObj.displayName || cleanEmail.split("@")[0]).trim();
      if (isOwnerVerified) {
        const localOwnerName = safeGetStorage("gw_owner_dev_name");
        if (localOwnerName && localOwnerName.trim()) {
          resolvedDevName = localOwnerName.trim().slice(0, 24);
        }
        try {
          const ownerProfSnap = await get(ref(db, "owner_profile/displayName"));
          if (ownerProfSnap && ownerProfSnap.exists() && String(ownerProfSnap.val() || "").trim()) {
            resolvedDevName = String(ownerProfSnap.val()).trim().slice(0, 24);
            safeSetStorage("gw_owner_dev_name", resolvedDevName);
          }
        } catch (e) {}
      }
      devGoogleProfile = {
        uid: userObj.uid,
        name: resolvedDevName,
        email: cleanEmail,
        photoURL: userObj.photoURL || ""
      };
      updateDeveloperAndOwnerUI();

      // Merge Gmail Developer Profile Name seamlessly with App Player Name Section
      if (!safeGetStorage("gw_guest_name_backup") && playerName) {
        safeSetStorage("gw_guest_name_backup", playerName);
      }
      playerName = (devGoogleProfile.name || userObj.displayName || cleanEmail.split("@")[0]).trim().slice(0, 20);
      safeSetStorage("gw_player_name", playerName);
      updateHeaderPlayerTagUI();
      if (currentUserUid && deviceId) {
        update(ref(db, `presence/${deviceId}`), {
          name: playerName,
          roleBadge: isOwnerVerified ? "admin" : "dev",
          isVerifiedBadge: isOwnerVerified || isEmailVerifiedDeveloper(cleanEmail),
          avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
          ts: Date.now()
        }).catch(() => {});
      }

      await syncActiveDeveloperSession(userObj);

      if (openProfileWindowAfter) {
        window.openDeveloperProfileWindow();
      }
      return true;
    }

    getRedirectResult(auth).then(async (res) => {
      if (res && res.user) {
        if (isVerifiedGmailAccount(res.user)) {
          const rSrc = getStoredLoginSource();
          await handleVerifiedGoogleUser(res.user, rSrc !== "player", rSrc);
          if (rSrc === "player") {
            showToast(`✅ Official Player Registered! Welcome, ${playerName}`);
          } else if (rSrc === "admin" && isAuthorizedOwnerUser(res.user)) {
            document.getElementById("adminFullScreenWindow").classList.remove("hidden");
            showToast("🛡️ Owner Admin Control Center Unlocked.");
          } else {
            showToast(`✅ Gmail Verified: ${res.user.email}`);
          }
        } else {
          await signOut(auth);
          devGoogleProfile = null;
          isOwnerVerified = false;
          updateDeveloperAndOwnerUI();
          await signInAnonymously(auth);
          showToast("❌ Only verified @gmail.com Google accounts are supported.");
        }
      }
    }).catch((err) => {
      if (err && err.code !== "auth/no-auth-event") {
        console.warn("Redirect Auth:", err.message);
      }
    });

    let gwAuthAttemptEpoch = 0;
    let gwAuthUnlockTimer = null;
    function resetGoogleAuthButtonsAndLock() {
      authInProgress = false;
      if (gwAuthUnlockTimer) { clearTimeout(gwAuthUnlockTimer); gwAuthUnlockTimer = null; }
      const pBtn = document.getElementById("playerGoogleLoginBtn");
      if (pBtn) pBtn.disabled = false;
      const dBtn = document.getElementById("devGoogleLoginBtn");
      if (dBtn) dBtn.disabled = false;
    }
    window.addEventListener("focus", () => {
      if (!authInProgress) return;
      setTimeout(() => {
        if (authInProgress && document.visibilityState === "visible") {
          resetGoogleAuthButtonsAndLock();
        }
      }, 1500);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && authInProgress) {
        setTimeout(() => {
          if (authInProgress && document.visibilityState === "visible") {
            resetGoogleAuthButtonsAndLock();
          }
        }, 1500);
      }
    });

    window.signInRegisteredPlayerWithGoogle = async function() {
      const myAuthEpoch = ++gwAuthAttemptEpoch;
      authInProgress = true;
      if (gwAuthUnlockTimer) clearTimeout(gwAuthUnlockTimer);
      gwAuthUnlockTimer = setTimeout(resetGoogleAuthButtonsAndLock, 12000);
      setStoredLoginSource("player");
      const btn = document.getElementById("playerGoogleLoginBtn");
      if (btn) btn.disabled = true;
      const prevUid = currentUserUid;
      try {
        const result = await signInWithPopup(auth, googleProvider);
        if (myAuthEpoch !== gwAuthAttemptEpoch) return;
        if (result && result.user) {
          currentUserUid = result.user.uid;
          if (prevUid && prevUid !== result.user.uid) {
            remove(ref(db, `presence/${prevUid}`)).catch(() => {});
          }
          if (isVerifiedGmailAccount(result.user)) {
            closeNameEditModal();
            showToast(`✅ Signed in! Welcome, ${result.user.displayName || playerName}`);
            handleVerifiedGoogleUser(result.user, false, "player").catch(() => {});
          } else {
            await signOut(auth);
            registeredPlayerProfile = null;
            await signInAnonymously(auth);
            showToast("❌ Only verified @gmail.com Google accounts are supported.");
          }
        }
      } catch (err) {
        if (err && ["auth/popup-blocked", "auth/operation-not-supported-in-this-environment"].includes(err.code)) {
          try { await signInWithRedirect(auth, googleProvider); } catch (e2) {}
        } else if (err && err.code !== "auth/popup-closed-by-user") {
          showToast("⚠️ Google sign-in cancelled or failed.");
        }
      } finally {
        if (myAuthEpoch === gwAuthAttemptEpoch) resetGoogleAuthButtonsAndLock();
      }
    };

    window.signOutRegisteredPlayer = function() {
      setStoredLoginSource("guest");
      registeredPlayerProfile = null;
      playerName = safeGetStorage("gw_guest_name_backup") || `Player_${Math.floor(100 + Math.random() * 899)}`;
      safeSetStorage("gw_player_name", playerName);
      updateHeaderPlayerTagUI();
      closeNameEditModal();
      showToast("👋 Signed out — switched back to Guest Player.");
      signOut(auth).then(() => signInAnonymously(auth)).catch(() => {});
    };

    window.signInDeveloperWithGoogle = async function(openAdminAfter = false) {
      const myAuthEpoch = ++gwAuthAttemptEpoch;
      authInProgress = true;
      if (gwAuthUnlockTimer) clearTimeout(gwAuthUnlockTimer);
      gwAuthUnlockTimer = setTimeout(resetGoogleAuthButtonsAndLock, 12000);
      setStoredLoginSource(openAdminAfter ? "admin" : "developer");
      const btn = document.getElementById("devGoogleLoginBtn");
      if (btn) btn.disabled = true;

      const prevUid = currentUserUid;

      try {
        const result = await signInWithPopup(auth, googleProvider);
        if (myAuthEpoch !== gwAuthAttemptEpoch) return;

        if (result && result.user) {
          currentUserUid = result.user.uid;
          if (prevUid && prevUid !== result.user.uid) {
            remove(ref(db, `presence/${prevUid}`)).catch(() => {});
            clearDeveloperSessionEntry(prevUid).catch(() => {});
          }
          remove(ref(db, `presence/${result.user.uid}`)).catch(() => {});

          if (isVerifiedGmailAccount(result.user)) {
            handleVerifiedGoogleUser(result.user, !openAdminAfter, openAdminAfter ? "admin" : "developer").catch(() => {});
            if (openAdminAfter) {
              if (isAuthorizedOwnerUser(result.user)) {
                closeOwnerAuthModal();
                document.getElementById("adminFullScreenWindow").classList.remove("hidden");
                showToast("🛡️ Owner Verified! Admin Control Center Unlocked.");
              } else {
                closeOwnerAuthModal();
                showToast("⛔ Access Denied: Owner Gmail account required.");
              }
            } else {
              showToast(`✅ Gmail Verified (${result.user.email})`);
            }
          } else {
            await signOut(auth);
            devGoogleProfile = null;
            isOwnerVerified = false;
            updateDeveloperAndOwnerUI();
            await signInAnonymously(auth);
            showToast("❌ Only verified @gmail.com Google accounts are supported.");
          }
        }
      } catch (err) {
        console.error("Google Sign-In Error:", err);
        const fallbackCodes = [
          "auth/popup-blocked",
          "auth/cancelled-popup-request",
          "auth/network-request-failed",
          "auth/web-storage-unsupported"
        ];
        if (fallbackCodes.includes(err.code) || (isIOSorMobile && err.code !== "auth/popup-closed-by-user")) {
          showToast("🔄 Redirecting to Google Sign-In...");
          try {
            await signInWithRedirect(auth, googleProvider);
            return;
          } catch (redirErr) {
            console.error("Redirect failed:", redirErr);
          }
        }

        if (err.code === "auth/operation-not-allowed") {
          showToast("⚠️ Google sign-in is temporarily unavailable.");
        } else if (err.code === "auth/unauthorized-domain") {
          showToast("⚠️ Sign-in could not be verified on this domain.");
        } else if (err.code !== "auth/popup-closed-by-user") {
          showToast(`⚠️ Sign-in error: ${err.message}`);
        }
      } finally {
        if (myAuthEpoch === gwAuthAttemptEpoch) resetGoogleAuthButtonsAndLock();
      }
    };

    window.verifyOwnerWithGoogle = function() {
      window.signInDeveloperWithGoogle(true);
    };

    window.signOutDeveloperGoogle = function() {
      const devUidToRemove = (devGoogleProfile && devGoogleProfile.uid) || (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      const oldUid = currentUserUid;
      devGoogleProfile = null;
      isOwnerVerified = false;
      setStoredLoginSource("guest");
      const restoredGuest = safeGetStorage("gw_guest_name_backup");
      playerName = (restoredGuest && restoredGuest.trim()) ? restoredGuest.trim().slice(0, 12) : ("Player_" + Math.floor(100 + Math.random() * 899));
      safeSetStorage("gw_player_name", playerName);
      document.getElementById("adminFullScreenWindow").classList.add("hidden");
      document.getElementById("developerProfileWindow").classList.add("hidden");
      updateDeveloperAndOwnerUI();
      showToast("🚪 Signed out cleanly.");
      Promise.all([
        devUidToRemove ? clearDeveloperSessionEntry(devUidToRemove).catch(() => {}) : Promise.resolve(),
        oldUid ? remove(ref(db, `presence/${oldUid}`)).catch(() => {}) : Promise.resolve(),
        deviceId ? remove(ref(db, `presence/${deviceId}`)).catch(() => {}) : Promise.resolve()
      ]).then(() => signOut(auth)).then(() => signInAnonymously(auth)).catch(() => {});
    };

    // ==================== MASTER AI ORCHESTRATOR & HIDDEN ENTITY IDENTITY REGISTRY ====================
    const GameWiseMasterAI = {
      activeAgent: null,
      activeRoster: [],
      humanCount: 1,
      aiCount: 0,
      isHybridMatch: false,
      _realEntityMap: {},
      _botEntityMap: {},
      personas: [
        { id: "aarav_ai", name: "Aarav_AI", badge: "🧠 Grandmaster Strategist", categories: ["board", "strategy", "chess", "ludo", "tic", "checkers", "connect", "snake", "ladder"], thinkMs: 1150, stepDelayMs: 1150 },
        { id: "zoya_iq", name: "Zoya_IQ", badge: "💡 Memory & Logic AI", categories: ["puzzle", "memory", "card", "clash", "match", "quiz", "word", "sudoku", "math"], thinkMs: 1200, stepDelayMs: 1150 },
        { id: "kabir_pro", name: "Kabir_Pro", badge: "⚡ Pro Reflex AI", categories: ["arcade", "action", "race", "target", "shooter", "runner", "tap", "reflex", "ball"], thinkMs: 1000, stepDelayMs: 950 },
        { id: "mia_bot", name: "Mia_Bot", badge: "🎯 Adaptive Omni-AI", categories: [], thinkMs: 1150, stepDelayMs: 1150 }
      ],
      _computeStableHash: function(str) {
        let h = 2166136261;
        const s = String(str || "");
        for (let i = 0; i < s.length; i++) {
          h ^= s.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36).toUpperCase().padStart(7, "0");
      },
      registerRealPlayer: function(uid, displayName) {
        if (!uid || uid === "bot_uid" || String(uid).startsWith("GW-BOT-")) return null;
        if (!this._realEntityMap[uid]) {
          const token = this._computeStableHash(uid + "_GW_HUMAN");
          this._realEntityMap[uid] = {
            hiddenEntityId: `GW-REAL-${token}`,
            entityType: "REAL_HUMAN",
            uid: uid,
            displayName: String(displayName || "Player").slice(0, 12),
            registeredAt: Date.now()
          };
        } else if (displayName) {
          this._realEntityMap[uid].displayName = String(displayName).slice(0, 12);
        }
        return this._realEntityMap[uid].hiddenEntityId;
      },
      pruneOfflineRealPlayers: function(activeUidsSet) {
        Object.keys(this._realEntityMap).forEach(uid => {
          if (!activeUidsSet.has(uid)) {
            delete this._realEntityMap[uid];
          }
        });
      },
      registerBotAgent: function(persona) {
        const p = persona || this.personas[0];
        const randTag = Math.floor(1000 + Math.random() * 9000);
        const hiddenBotId = `GW-BOT-${String(p.id || "AGENT").toUpperCase()}-${randTag}`;
        this._botEntityMap[hiddenBotId] = {
          hiddenEntityId: hiddenBotId,
          entityType: "AI_BOT",
          personaId: p.id,
          displayName: p.name,
          createdAt: Date.now()
        };
        return hiddenBotId;
      },
      identifyEntity: function(hiddenId) {
        const idStr = String(hiddenId || "");
        if (idStr.startsWith("GW-REAL-")) {
          const found = Object.values(this._realEntityMap).find(x => x.hiddenEntityId === idStr);
          return { isRealPlayer: true, isAI: false, entityType: "REAL_HUMAN", hiddenId: idStr, record: found || null };
        }
        if (idStr.startsWith("GW-BOT-")) {
          return { isRealPlayer: false, isAI: true, entityType: "AI_BOT", hiddenId: idStr, record: this._botEntityMap[idStr] || null };
        }
        return { isRealPlayer: false, isAI: false, entityType: "UNKNOWN", hiddenId: idStr, record: null };
      },
      getRegistrySnapshot: function() {
        return {
          realPlayers: Object.values(this._realEntityMap).map(x => ({ ...x })),
          aiBots: Object.values(this._botEntityMap).map(x => ({ ...x })),
          activeBotHiddenId: (this.activeAgent && this.activeAgent.hiddenBotId) || null
        };
      },
      selectAgentForGame: function(gameObj) {
        const hay = `${(gameObj && gameObj.title) || ""} ${(gameObj && gameObj.category) || ""} ${(gameObj && gameObj.id) || ""}`.toLowerCase();
        let chosen = null;
        for (const p of this.personas) {
          if (p.categories.some(kw => hay.includes(kw))) {
            chosen = { ...p };
            break;
          }
        }
        if (!chosen) {
          const idx = Math.floor(Math.random() * this.personas.length);
          chosen = { ...this.personas[idx] };
        }
        chosen.hiddenBotId = this.registerBotAgent(chosen);
        this.activeAgent = chosen;
        return this.activeAgent;
      },
      // Intelligent Exact Player Capacity Analyzer (Strictly 1P, 2P, 3P, or 4P — NEVER over-allocates extra players/bots!)
      classifyPlayerCapacity: function(gameObj) {
        if (!gameObj) return 2;
        // 1. Honor explicit developer-configured capacity first (1, 2, 3, or 4)
        const explicit = Number(gameObj.maxPlayers);
        if (explicit === 1 || explicit === 2 || explicit === 3 || explicit === 4) return explicit;

        const titleAndCat = `${gameObj.title || ""} ${gameObj.category || ""} ${gameObj.id || ""}`.toLowerCase();
        const codeText = String(gameObj.code || "").slice(0, 12000).toLowerCase();
        const combined = `${titleAndCat} ${codeText}`;

        // 2. Check explicit SDK or code declarations (e.g. maxPlayers: 1/2/3/4 or setRequiredPlayers(N))
        const codeCapMatch = combined.match(/(?:setrequiredplayers\s*\(\s*([1-4])\s*\)|maxplayers\s*[:=]\s*([1-4])|requiredplayers\s*[:=]\s*([1-4]))/i);
        if (codeCapMatch) {
          const detected = Number(codeCapMatch[1] || codeCapMatch[2] || codeCapMatch[3]);
          if (detected >= 1 && detected <= 4) return detected;
        }

        // 3. Exact 1-Player Solo games (0 extra players, 0 bots!)
        if (/\b(?:1[\s_-]*p(?:layer)?|single[\s_-]*player|solo|snake\s*bite|flappy|endless\s*runner|tetris|2048|sudoku|solitaire|minesweeper|brick\s*breaker|breakout|pac-?man|dino\s*run|clicker|platformer|tower\s*defense)\b/i.test(titleAndCat)) {
          return 1;
        }

        // 4. Exact 4-Player games (4R, 3R+1AI, 2R+2AI, or 1R+3AI)
        if (/\b(?:4[\s_-]*p(?:layer)?s?|four[\s_-]*player|ludo|uno|snakes?\s*(?:&|and)?\s*ladders?|carrom|rummy|monopoly|squad|free\s*for\s*all|4p)\b/i.test(titleAndCat)) {
          return 4;
        }

        // 5. Exact 3-Player games (3R, 2R+1AI, or 1R+2AI)
        if (/\b(?:3[\s_-]*p(?:layer)?s?|three[\s_-]*player|1v1v1|trio|triangle|3p)\b/i.test(titleAndCat)) {
          return 3;
        }

        // 6. Exact 2-Player 1v1 games (2R or 1R+1AI)
        if (/\b(?:2[\s_-]*p(?:layer)?s?|two[\s_-]*player|1v1|tic-?tac-?toe|chess|checkers|connect\s*4|connect4|reversi|othello|battleship|pong|air\s*hockey|pool|8\s*ball|duel|versus|target)\b/i.test(titleAndCat)) {
          return 2;
        }

        // 7. Secondary code scan for 4P/3P/1P hints if title was generic
        if (/(?:4[\s_-]*players?|four[\s_-]*players?|player\s*4|\bp4\b)/i.test(codeText) && /(?:\bp3\b|player\s*3)/i.test(codeText)) {
          return 4;
        }
        if (/(?:3[\s_-]*players?|three[\s_-]*players?|player\s*3|\bp3\b)/i.test(codeText) && !/(?:\bp4\b|player\s*4)/i.test(codeText)) {
          return 3;
        }
        if (/(?:single[\s_-]*player|solo[\s_-]*mode)/i.test(codeText) && !/(?:opponent|player\s*2|\bp2\b|multiplayer)/i.test(codeText)) {
          return 1;
        }

        // Default safe capacity: 2 players (never over-allocates 4 bots!)
        return 2;
      },
      // Natural Human-Like AI Turn Pacing Manager (applies to ALL current & future games!)
      computeIdealTurnPacing: function(gameObj) {
        const hay = `${(gameObj && gameObj.title) || ""} ${(gameObj && gameObj.category) || ""} ${(gameObj && gameObj.id) || ""}`.toLowerCase();
        // Deep strategy & tactical board games -> thoughtful human pace (~2.3s - 2.9s)
        if (/\b(chess|checkers|reversi|othello|connect\s*4|connect4|mancala|battleship|strategy|sudoku|go)\b/i.test(hay)) {
          return { turnStepDelayMs: 2450, aiThinkMs: 1350, aiSettleMs: 650, jitterMs: 650, label: "Human Strategic" };
        }
        // Classic 1v1 & grid games (Tic-Tac-Toe, Dots & Boxes, RPS) -> calm natural pace (~1.7s - 2.2s)
        if (/\b(tic-?tac-?toe|dots.*boxes|rock\s*paper)\b/i.test(hay)) {
          return { turnStepDelayMs: 1950, aiThinkMs: 1050, aiSettleMs: 520, jitterMs: 500, label: "Human Classic 1v1" };
        }
        // Card, dice, memory, puzzle & party board games -> smooth readable human pace (~2.0s - 2.6s)
        if (/\b(uno|ludo|snake.*ladder|card|rummy|poker|memory|clash|puzzle|quiz|word|monopoly|carrom|board)\b/i.test(hay)) {
          return { turnStepDelayMs: 2150, aiThinkMs: 1180, aiSettleMs: 560, jitterMs: 550, label: "Human Tabletop" };
        }
        // Reflex / arcade / paddle / action games -> fair responsive human pace (~1.25s - 1.6s)
        if (/\b(action|arcade|reflex|race|shooter|target|pong|hockey|tap)\b/i.test(hay)) {
          return { turnStepDelayMs: 1350, aiThinkMs: 680, aiSettleMs: 380, jitterMs: 350, label: "Human Arcade" };
        }
        // Default for any future uploaded game -> calm natural human pace (~2.0s)
        return { turnStepDelayMs: 2050, aiThinkMs: 1100, aiSettleMs: 550, jitterMs: 500, label: "Human Natural" };
      },
      // Universal Turn-Based Engine: applies to ALL games (built-in & custom) so 1P -> 2P -> (3P) -> (4P) -> 1P alternates smoothly
      isTurnBasedCategory: function(gameObj) {
        if (!gameObj) return true;
        // v62.1: single source of truth = GameWiseArbiter category registry
        // (turn / parallel / solo), so every game is treated by its own nature.
        if (window.GameWiseArbiter && typeof window.GameWiseArbiter.isTurnBased === "function") {
          try { return window.GameWiseArbiter.isTurnBased(gameObj); } catch (e) {}
        }
        if (gameObj.id === "target") return false;
        const cat = String(gameObj.category || "").trim().toLowerCase();
        if (cat.includes("action") || cat.includes("reflex") || cat.includes("race") || cat.includes("shooter")) {
          return false;
        }
        return true;
      },
      // Exact 1P / 2P / 3P / 4P Roster Builder (Zero extra players or bots!):
      // 1P -> 1R+0AI | 2P -> 2R / 1R+1AI | 3P -> 3R / 2R+1AI / 1R+2AI | 4P -> 4R / 3R+1AI / 2R+2AI / 1R+3AI
      buildHybridRoster: function(realPlayersList, maxPlayers = 2, allowAi = false) {
        const cap = Math.max(1, Math.min(4, Number(maxPlayers) || 2));
        const humans = (Array.isArray(realPlayersList) ? realPlayersList : [])
          .filter(p => p && p.uid && !p.isAI)
          .sort((a, b) => String(a.role || "p1").localeCompare(String(b.role || "p1")))
          .slice(0, cap);

        const roster = [];
        humans.forEach((h, idx) => {
          const slot = `p${idx + 1}`;
          this.registerRealPlayer(h.uid, h.name || `Player ${idx + 1}`);
          roster.push({
            slot,
            role: slot,
            uid: h.uid,
            deviceId: h.deviceId || "",
            name: String(h.name || `Player ${idx + 1}`).slice(0, 12),
            isAI: false,
            personaId: ""
          });
        });

        // v74: AI seats are opt-in only (default off) so no match can be filled with bots.
        const aiNeeded = allowAi ? Math.max(0, cap - roster.length) : 0;
        for (let a = 0; a < aiNeeded; a++) {
          const slot = `p${roster.length + 1}`;
          // v77: pehli AI seat game ke hisaab se persona leti hai (chess -> Grandmaster,
          // puzzle -> Memory AI, arcade -> Reflex AI), taaki fallback insaan jaisa lage.
          const persona = a === 0
            ? this.selectAgentForGame(typeof activeGameObj !== "undefined" ? activeGameObj : null)
            : this.personas[(a + 1) % this.personas.length];
          const hiddenBotId = persona.hiddenBotId || this.registerBotAgent(persona);
          if (!persona.hiddenBotId) persona.hiddenBotId = hiddenBotId;
          roster.push({
            slot,
            role: slot,
            uid: hiddenBotId,
            deviceId: "",
            name: persona.name,
            isAI: true,
            personaId: persona.id
          });
        }

        this.activeRoster = roster;
        this.humanCount = humans.length;
        this.aiCount = aiNeeded;
        this.isHybridMatch = (humans.length >= 2 && aiNeeded >= 1);
        return {
          roster,
          maxPlayers: cap,
          humanCount: humans.length,
          aiCount: aiNeeded,
          isHybridMatch: this.isHybridMatch
        };
      },
      setActiveRoster: function(rosterArr) {
        if (!Array.isArray(rosterArr) || !rosterArr.length) return;
        this.activeRoster = rosterArr.map((r, idx) => ({
          slot: r.slot || r.role || `p${idx + 1}`,
          role: r.role || r.slot || `p${idx + 1}`,
          uid: r.uid || "",
          deviceId: r.deviceId || "",
          name: String(r.name || `Player ${idx + 1}`).slice(0, 12),
          isAI: Boolean(r.isAI),
          personaId: r.personaId || ""
        }));
        this.humanCount = this.activeRoster.filter(x => !x.isAI).length;
        this.aiCount = this.activeRoster.filter(x => x.isAI).length;
        this.isHybridMatch = (this.humanCount >= 2 && this.aiCount >= 1);
      },
      getRosterSlot: function(slotName) {
        return (this.activeRoster || []).find(r => r.slot === slotName || r.role === slotName) || null;
      },
      getRosterSummaryLabel: function() {
        if (!this.activeRoster || !this.activeRoster.length) return "";
        if (this.aiCount === 0) return `${this.humanCount} Real Players`;
        return `${this.humanCount} Real + ${this.aiCount} AI`;
      },
      buildContextPayload: function(isBot = true, realOppUid = null, realOppName = null) {
        const myHiddenId = this.registerRealPlayer(currentUserUid || deviceId, playerName);
        const turnBasedFlag = this.isTurnBasedCategory(activeGameObj);
        const gameCat = String((activeGameObj && activeGameObj.category) || "");
        const capacity = this.classifyPlayerCapacity(activeGameObj);
        const slots = Array.from({ length: capacity }, (_, idx) => `p${idx + 1}`);
        if (!this.activeRoster || this.activeRoster.length !== capacity) {
          if (isBot) {
            this.buildHybridRoster([{ uid: currentUserUid || deviceId, deviceId, name: playerName, role: "p1" }], capacity);
          } else {
            this.buildHybridRoster([
              { uid: currentUserUid || deviceId, deviceId, name: playerName, role: myRole === "p1" ? "p1" : "p2" },
              { uid: realOppUid || "remote_human", deviceId: "", name: realOppName || currentOpponentName, role: myRole === "p1" ? "p2" : "p1" }
            ], capacity);
          }
        }
        const rosterCopy = this.activeRoster.map(r => ({ ...r }));
        const firstAi = rosterCopy.find(r => r.isAI);
        const isSolo = (capacity === 1);
        if (isSolo) {
          return {
            role: "p1",
            maxPlayers: 1,
            turnOrder: ["p1"],
            currentTurnSlot: "p1",
            roster: rosterCopy.slice(0, 1),
            humanCount: 1,
            aiCount: 0,
            isSoloGame: true,
            isHybridMatch: false,
            isHost: true,
            playerName: playerName,
            opponentName: "",
            isBotMatch: false,
            gameCategory: gameCat,
            isTurnBasedGame: false,
            activeTurn: "player",
            turnStepDelayMs: 0,
            aiPersona: null,
            _aiRegistry: {
              selfHiddenId: myHiddenId,
              selfType: "REAL_HUMAN",
              opponentHiddenId: null,
              opponentType: "SOLO_NONE",
              activeRealPlayers: [{ hiddenId: myHiddenId, name: playerName }],
              activeAiBots: []
            },
            blockInternalResultPopups: Boolean(blockInternalGameResultPopups),
            language: currentLang
          };
        }
        if (isBot) {
          const agent = this.activeAgent || this.selectAgentForGame(activeGameObj);
          return {
            role: myRole,
            maxPlayers: capacity,
            turnOrder: slots,
            currentTurnSlot: "p1",
            roster: rosterCopy,
            humanCount: this.humanCount,
            aiCount: this.aiCount,
            isHybridMatch: false,
            isHost: true,
            playerName: playerName,
            opponentName: (firstAi && firstAi.name) || agent.name,
            isBotMatch: true,
            gameCategory: gameCat,
            isTurnBasedGame: turnBasedFlag,
            activeTurn: "player",
            turnStepDelayMs: this.computeIdealTurnPacing(activeGameObj).turnStepDelayMs,
            aiThinkMs: this.computeIdealTurnPacing(activeGameObj).aiThinkMs,
            aiSettleMs: this.computeIdealTurnPacing(activeGameObj).aiSettleMs,
            aiJitterMs: this.computeIdealTurnPacing(activeGameObj).jitterMs,
            aiPersona: agent,
            _aiRegistry: {
              selfHiddenId: myHiddenId,
              selfType: "REAL_HUMAN",
              opponentHiddenId: (firstAi && firstAi.uid) || agent.hiddenBotId,
              opponentType: "AI_BOT",
              activeRealPlayers: Object.values(this._realEntityMap).map(r => ({ hiddenId: r.hiddenEntityId, name: r.displayName })),
              activeAiBots: rosterCopy.filter(r => r.isAI).map(b => ({ hiddenId: b.uid, name: b.name, slot: b.slot }))
            },
            blockInternalResultPopups: Boolean(blockInternalGameResultPopups),
            language: currentLang
          };
        }
        const oppHiddenId = this.registerRealPlayer(realOppUid || "remote_human", realOppName || currentOpponentName);
        const liveHolderSlot = (() => {
          try {
            const hs = (typeof gwTurnStateCache !== "undefined" && gwTurnStateCache)
              ? String(gwTurnStateCache.turnRole || gwTurnStateCache.turn || "")
              : "";
            return /^p[1-4]$/.test(hs) ? hs : "p1";
          } catch (e) { return "p1"; }
        })();
        return {
          role: myRole,
          deviceId: deviceId,
          uid: currentUserUid,
          maxPlayers: capacity,
          turnOrder: slots,
          currentTurnSlot: liveHolderSlot,
          roster: rosterCopy,
          humanCount: this.humanCount,
          aiCount: this.aiCount,
          isHybridMatch: Boolean(this.isHybridMatch),
          isHost: myRole === "p1",
          playerName: playerName,
          opponentName: realOppName || currentOpponentName,
          isBotMatch: false,
          gameCategory: gameCat,
          isTurnBasedGame: turnBasedFlag,
          activeTurn: !turnBasedFlag ? "player" : (liveHolderSlot === myRole ? "player" : "opponent"),
          turnStepDelayMs: this.computeIdealTurnPacing(activeGameObj).turnStepDelayMs,
          aiThinkMs: this.computeIdealTurnPacing(activeGameObj).aiThinkMs,
          aiSettleMs: this.computeIdealTurnPacing(activeGameObj).aiSettleMs,
            aiJitterMs: this.computeIdealTurnPacing(activeGameObj).jitterMs,
          aiPersona: firstAi ? this.personas.find(p => p.id === firstAi.personaId) || this.personas[0] : null,
          _aiRegistry: {
            selfHiddenId: myHiddenId,
            selfType: "REAL_HUMAN",
            opponentHiddenId: oppHiddenId,
            opponentType: this.isHybridMatch ? "HYBRID_REAL_AND_AI" : "REAL_HUMAN",
            activeRealPlayers: Object.values(this._realEntityMap).map(r => ({ hiddenId: r.hiddenEntityId, name: r.displayName })),
            activeAiBots: rosterCopy.filter(r => r.isAI).map(b => ({ hiddenId: b.uid, name: b.name, slot: b.slot }))
          },
          blockInternalResultPopups: Boolean(blockInternalGameResultPopups),
          language: currentLang
        };
      },
      getActiveOpponentEntityInfo: function() {
        if (isBotMatch) {
          const botId = (this.activeAgent && this.activeAgent.hiddenBotId) || "GW-BOT-AGENT-0000";
          return this.identifyEntity(botId);
        }
        const oppHiddenId = this.registerRealPlayer(currentOpponentUid || "remote_human", currentOpponentName);
        return this.identifyEntity(oppHiddenId);
      },
      updateTurnBanner: function(turnOwner, oppLabel) {
        const pill = document.getElementById("arenaTurnFlowPill");
        const myScoreWrap = document.getElementById("customMyScoreWrap");
        const oppScoreWrap = document.getElementById("customOppScoreWrap");
        if (!pill) return;

          // Show live mode pill for Action/Arcade matches, and strict Turn Pill for Turn-Based games
        if (!this.isTurnBasedCategory(activeGameObj)) {
          pill.classList.remove("hidden");
          pill.innerText = isBotMatch ? "⚡ Live vs AI" : "⚡ Live Match";
          pill.className = "text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/45 shrink-0 transition-all duration-200";
          if (myScoreWrap) myScoreWrap.classList.remove("ring-1", "ring-emerald-400/70", "bg-emerald-500/10", "px-2", "py-0.5", "rounded-lg");
          if (oppScoreWrap) oppScoreWrap.classList.remove("ring-1", "ring-rose-400/70", "bg-rose-500/10", "px-2", "py-0.5", "rounded-lg");
          return;
        }
        pill.classList.remove("hidden");

        const raw = String(turnOwner || "player").trim().toLowerCase();
        const oppInfo = this.getActiveOpponentEntityInfo();
        const isAiOpp = Boolean(isBotMatch || (oppInfo && oppInfo.isAI));

        let resolved = "player";
        if (raw === "ended" || raw === "gameover" || raw === "over") {
          resolved = "ended";
        } else if (raw === "ai" || raw === "bot" || raw === "cpu" || raw === "opponent" || raw === "opp" || raw === "remote") {
          resolved = isAiOpp ? "ai" : "opponent";
        } else if (/^p[1-4]$/.test(raw)) {
          resolved = (raw === myRole) ? "player" : (isAiOpp ? "ai" : "opponent");
        } else if (raw === "player" || raw === "self" || raw === "you" || raw === "human") {
          resolved = "player";
        }

        if (resolved === "ended") {
          pill.innerText = "🏁 Round Complete";
          pill.className = "text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/45 shrink-0 transition-all duration-200";
          if (myScoreWrap) myScoreWrap.classList.remove("ring-1", "ring-emerald-400/70", "bg-emerald-500/10", "px-2", "py-0.5", "rounded-lg");
          if (oppScoreWrap) oppScoreWrap.classList.remove("ring-1", "ring-rose-400/70", "bg-rose-500/10", "px-2", "py-0.5", "rounded-lg");
        } else if (resolved === "ai") {
          const aiTag = oppLabel && oppLabel.length <= 14 ? `🤖 ${oppLabel} Turn` : "🤖 AI Turn";
          pill.innerText = aiTag;
          pill.className = "text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-rose-500/25 text-rose-300 border border-rose-500/60 shadow-sm shadow-rose-500/25 shrink-0 transition-all duration-200";
          if (myScoreWrap) myScoreWrap.classList.remove("ring-1", "ring-emerald-400/70", "bg-emerald-500/10", "px-2", "py-0.5", "rounded-lg");
          if (oppScoreWrap) oppScoreWrap.classList.add("ring-1", "ring-rose-400/70", "bg-rose-500/10", "px-2", "py-0.5", "rounded-lg");
        } else if (resolved === "opponent") {
          const cleanOpp = oppLabel && oppLabel.length <= 12 ? oppLabel : "Opponent";
          pill.innerText = `🔴 ${cleanOpp} Turn`;
          pill.className = "text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-rose-500/25 text-rose-300 border border-rose-500/60 shadow-sm shadow-rose-500/25 shrink-0 transition-all duration-200";
          if (myScoreWrap) myScoreWrap.classList.remove("ring-1", "ring-emerald-400/70", "bg-emerald-500/10", "px-2", "py-0.5", "rounded-lg");
          if (oppScoreWrap) oppScoreWrap.classList.add("ring-1", "ring-rose-400/70", "bg-rose-500/10", "px-2", "py-0.5", "rounded-lg");
        } else {
          pill.innerText = "🟢 Your Turn";
          pill.className = "text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 shadow-sm shadow-emerald-500/20 shrink-0 transition-all duration-200";
          if (myScoreWrap) myScoreWrap.classList.add("ring-1", "ring-emerald-400/70", "bg-emerald-500/10", "px-2", "py-0.5", "rounded-lg");
          if (oppScoreWrap) oppScoreWrap.classList.remove("ring-1", "ring-rose-400/70", "bg-rose-500/10", "px-2", "py-0.5", "rounded-lg");
        }
      },
      reset: function() {
        this.activeAgent = null;
        this.activeRoster = [];
        this.humanCount = 1;
        this.aiCount = 0;
        this.isHybridMatch = false;
      }
    };
    window.GameWiseMasterAI = GameWiseMasterAI;

    // ==================== CROSS-DEVICE ZERO-LAG GAME AUTO-OPTIMIZER ====================
    function __gwIframeBootstrap(initCfg) {
      var SDK_VER = "3.5.0";
      var moveListeners = [];
      var scoreListeners = [];
      var turnListeners = [];
      var initListeners = [];
      var customBridge = null;
      var aiMemoryByIndex = {};
      var lastPickedIndex = -1;
      var aiStepBusy = false;
      var aiBusySince = 0;
      var lastAiMoveAt = 0;
      var gameBootTime = Date.now();
      var lastReportedTurn = "";
      var lastReportedResult = "";
      var lastScoreSent = null;
      var lastScoreAt = 0;
      var lastExplicitSdkActionAt = 0;
      var aiShieldEl = null;
      var aiShieldTimer = null;
      var rtAiScore = 0;
      var rtAiTicker = null;

      var sdkObj = {
        version: SDK_VER,
        isIntegrated: true,
        _initialized: true,
        role: initCfg.role || "p1",
        maxPlayers: Number(initCfg.maxPlayers) || 2,
        turnOrder: Array.isArray(initCfg.turnOrder) ? initCfg.turnOrder : ["p1", "p2"],
        currentTurnSlot: initCfg.currentTurnSlot || "p1",
        playerName: initCfg.playerName || "Player",
        opponentName: initCfg.opponentName || "Opponent",
        isBotMatch: Boolean(initCfg.isBotMatch),
        gameCategory: initCfg.gameCategory || "",
        isTurnBasedGame: initCfg.isTurnBasedGame !== false,
        activeTurn: initCfg.activeTurn || "player",
        turnStepDelayMs: Number(initCfg.turnStepDelayMs) || 1550,
        aiThinkMs: Number(initCfg.aiThinkMs) || 750,
        aiSettleMs: Number(initCfg.aiSettleMs) || 480,
        aiPersona: initCfg.aiPersona || null,
        language: initCfg.language || "en",
        _aiRegistry: initCfg._aiRegistry || null,
        init: function(cb) {
          if (typeof cb === "function") {
            initListeners.push(cb);
            try { cb(sdkObj.getContext()); } catch(e){}
          }
          window.parent.postMessage({ gwType: "GW_SDK_READY", version: SDK_VER, ts: Date.now() }, "*");
          return sdkObj.getContext();
        },
        registerBridge: function(b) { if (b && typeof b === "object") customBridge = b; },
        getContext: function() {
          var safeCopy = Object.assign({}, sdkObj);
          delete safeCopy._aiRegistry;
          return safeCopy;
        },
        isMyTurn: function() { return sdkObj.activeTurn === "player"; },
        isBotMatchMode: function() { return isOppBotHidden(); },
        getRole: function() { return sdkObj.role || "p1"; },
        getTurnOrder: function() { return Array.isArray(sdkObj.turnOrder) ? sdkObj.turnOrder.slice() : ["p1", "p2"]; },
        _getManagerEntityRegistry: function() {
          return sdkObj._aiRegistry ? JSON.parse(JSON.stringify(sdkObj._aiRegistry)) : null;
        },
        setTurn: function(who) {
          lastExplicitSdkActionAt = Date.now();
          var cleanT = String(who || "player").toLowerCase();
          if (cleanT === "bot" || cleanT === "cpu") cleanT = "ai";
          sdkObj.activeTurn = cleanT;
          lastReportedTurn = cleanT;
          var activeEntId = null;
          if (sdkObj._aiRegistry) {
            activeEntId = (cleanT === "player") ? sdkObj._aiRegistry.selfHiddenId : sdkObj._aiRegistry.opponentHiddenId;
          }
          window.parent.postMessage({ gwType: "GW_TURN_CHANGE", turn: cleanT, activeEntityId: activeEntId, ts: Date.now() }, "*");
          turnListeners.forEach(function(fn) { try { fn(cleanT, sdkObj.getContext()); } catch(e){} });
          if (isOppBotHidden() && cleanT === "ai") {
            setTimeout(performSingleCalmAiStep, 750);
          } else if (cleanT === "player") {
            setAiShield(false);
          }
        },
        onTurn: function(cb) {
          if (typeof cb === "function") {
            turnListeners.push(cb);
            try { cb(sdkObj.activeTurn, sdkObj.getContext()); } catch(e){}
          }
        },
        requestAIMove: function(boardState) {
          lastExplicitSdkActionAt = Date.now();
          sdkObj.activeTurn = "ai";
          lastReportedTurn = "ai";
          window.parent.postMessage({ gwType: "GW_REQUEST_AI_MOVE", state: boardState || null, ts: Date.now() }, "*");
          if (isOppBotHidden()) setTimeout(performSingleCalmAiStep, 750);
        },
        setScore: function(val) {
          var num = Number(val) || 0;
          var now = Date.now();
          if (lastScoreSent === num && now - lastScoreAt < 200) return;
          lastScoreSent = num;
          lastScoreAt = now;
          window.parent.postMessage({ gwType: "GW_SCORE", score: num, ts: now }, "*");
        },
        sendMove: function(payload) {
          lastExplicitSdkActionAt = Date.now();
          // v101: out-of-turn ya remote replay ke waqt koi move emit mat karo.
          if (gwReplayingRemoteMove) return false;
          if (sdkObj.isTurnBasedGame && !isOppBotHidden() && sdkObj.activeTurn !== "player") return false;
          gwLastNativeMoveSentAt = Date.now();
          window.parent.postMessage({ gwType: "GW_MOVE", payload: payload, ts: Date.now() }, "*");
          if (sdkObj.isTurnBasedGame && !isOppBotHidden() && sdkObj.activeTurn === "player") {
            sdkObj.activeTurn = "opponent";
            lastReportedTurn = "opponent";
            window.parent.postMessage({ gwType: "GW_TURN_CHANGE", turn: "opponent", ts: Date.now() }, "*");
          }
        },
        onMove: function(cb) { if (typeof cb === "function") moveListeners.push(cb); },
        onOpponentScore: function(cb) { if (typeof cb === "function") scoreListeners.push(cb); },
        blockInternalResultPopups: initCfg.blockInternalResultPopups !== false,
        reportWin: function() { lastReportedResult = "win"; markMatchEndedAndSuppressPopups(); setAiShield(false); window.parent.postMessage({ gwType: "GW_MATCH_RESULT", outcome: "win" }, "*"); },
        reportLose: function() { lastReportedResult = "lose"; markMatchEndedAndSuppressPopups(); setAiShield(false); window.parent.postMessage({ gwType: "GW_MATCH_RESULT", outcome: "lose" }, "*"); },
        reportDraw: function() { lastReportedResult = "draw"; markMatchEndedAndSuppressPopups(); setAiShield(false); window.parent.postMessage({ gwType: "GW_MATCH_RESULT", outcome: "draw" }, "*"); },
        reportResult: function(outcome) { sdkObj.matchOver(outcome); },
        matchOver: function(outcome) {
          var c = String(outcome || "win").toLowerCase();
          if (c !== "win" && c !== "lose" && c !== "draw") c = "win";
          lastReportedResult = c;
          markMatchEndedAndSuppressPopups();
          setAiShield(false);
          window.parent.postMessage({ gwType: "GW_MATCH_RESULT", outcome: c }, "*");
        }
      };

      window.GameWiseSDK = sdkObj;
      window.GameWiseSync = sdkObj;
      window.parent.postMessage({ gwType: "GW_SDK_READY", version: SDK_VER, ts: Date.now() }, "*");

      var __gwResultTextRe = /\b(you\s*won|you\s*win|you\s*lost|you\s*lose|match\s*draw|draw\s*match|it'?s\s*a\s*draw|tie\s*game|game\s*over|victory!?|defeat!?|winner\s*[:!]|wins!|won\s+the\s+(game|match|round)|match\s*ended|round\s*over|tap\s+new\s+round)\b/i;
      var __gwResultAttrRe = /(result|gameover|game-over|win|lose|draw|victory|defeat|end-screen|endscreen|finish|modal|popup|overlay|banner|toast|dialog)/i;
      var __gwMatchEndedFlag = false;

      function suppressInternalResultPopups(forceMode) {
        try {
          if (sdkObj.blockInternalResultPopups === false) return;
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
            if (!__gwResultTextRe.test(txt)) continue;
            var st = window.getComputedStyle ? window.getComputedStyle(el) : null;
            var isFloating = st && (st.position === "fixed" || st.position === "absolute");
            var meta = String(el.id || "") + " " + String(el.className || "");
            var looksLikeResultBox = isFloating || __gwResultAttrRe.test(meta) || el.getAttribute("role") === "dialog";
            if (looksLikeResultBox || forceMode || __gwMatchEndedFlag) {
              // If it's a bottom status bar (not a floating modal), clear only its result text instead of breaking layout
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
        __gwMatchEndedFlag = true;
        try {
          if (document && document.body) document.body.classList.add("__gw_match_ended");
        } catch (e) {}
        suppressInternalResultPopups(true);
        setTimeout(function() { suppressInternalResultPopups(true); }, 40);
        setTimeout(function() { suppressInternalResultPopups(true); }, 140);
        setTimeout(function() { suppressInternalResultPopups(true); }, 320);
      }

      function isOppBotHidden() {
        if (sdkObj._aiRegistry && String(sdkObj._aiRegistry.opponentHiddenId || "").indexOf("GW-BOT-") === 0) return true;
        return Boolean(sdkObj.isBotMatch);
      }

      function setAiShield(active) {
        try {
          if (!document || !document.body) return;
          if (aiShieldTimer) { clearTimeout(aiShieldTimer); aiShieldTimer = null; }
          if (!active) {
            if (aiShieldEl) aiShieldEl.style.display = "none";
            return;
          }
          if (!aiShieldEl) {
            aiShieldEl = document.createElement("div");
            aiShieldEl.id = "__gw_ai_shield";
            aiShieldEl.style.cssText = "position:fixed;inset:0;z-index:99990;background:transparent;cursor:wait;display:none;";
            document.body.appendChild(aiShieldEl);
          }
          aiShieldEl.style.display = "block";
          aiShieldTimer = setTimeout(function() {
            if (aiShieldEl) aiShieldEl.style.display = "none";
            aiStepBusy = false;
          }, 3200);
        } catch(e) {}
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
          ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function(evtName) {
            var EvCtor = evtName.indexOf("pointer") === 0 && window.PointerEvent ? window.PointerEvent : MouseEvent;
            el.dispatchEvent(new EvCtor(evtName, { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy }));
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
          ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function(evtName) {
            var EvCtor = evtName.indexOf("pointer") === 0 && window.PointerEvent ? window.PointerEvent : MouseEvent;
            canvasEl.dispatchEvent(new EvCtor(evtName, { bubbles: true, cancelable: true, view: window, clientX: tx, clientY: ty }));
          });
        } catch (e) {}
      }

      function getAllBoardElements() {
        try {
          var allEls = Array.prototype.slice.call(document.querySelectorAll("button, [role='button'], [data-cell], [data-card], [data-index], td, .cell, .card, .tile, .piece, .token, canvas"));
          if (allEls.length < 4) {
            allEls = Array.prototype.slice.call(document.querySelectorAll("button, [role='button'], div, span, td, canvas"));
          }
          return allEls.filter(function(el) {
            if (!el || el.disabled || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") return false;
            var style = window.getComputedStyle ? window.getComputedStyle(el) : null;
            if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0" || style.pointerEvents === "none")) return false;
            var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (!rect || rect.width < 20 || rect.height < 20) return false;
            if (el.tagName === "CANVAS") return rect.width >= 80 && rect.height >= 80;
            if (rect.width > 260 || rect.height > 290) return false;
            var txt = (el.innerText || "").trim();
            if (isUtilityOrHudElement(el, txt)) return false;
            var hasPointer = style && style.cursor === "pointer";
            var isInteractiveClass = /card|cell|tile|slot|square|box|target|orb|btn|piece|token|playable|hand/i.test(String(el.className || ""));
            return (hasPointer || isInteractiveClass || el.tagName === "BUTTON") && txt.length <= 12;
          });
        } catch (e) { return []; }
      }

      function observeBoardMemory(boardEls) {
        boardEls.forEach(function(el, idx) {
          if (!el || el.tagName === "CANVAS") return;
          var tx = (el.innerText || "").trim();
          if (tx && tx !== "✦" && tx !== "?" && tx.length <= 4) aiMemoryByIndex[idx] = tx;
        });
      }

      function escapeRegexStr(s) {
        return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }

      function classifyTurnText(txt) {
        if (!txt) return null;
        var clean = String(txt).replace(/\s+/g, " ").trim();
        if (!clean || clean.length > 90) return null;
        if (/\b(game\s*over|you\s*won|you\s*win|you\s*lost|you\s*lose|match\s*draw|it'?s\s*a\s*draw|winner\s*:|victory!?|defeat!?)\b/i.test(clean)) return "ended";
        var oppRole = isOppBotHidden() ? "ai" : "opponent";
        var oppName = String(sdkObj.opponentName || "").trim();
        if (oppName && oppName.length >= 2) {
          var oppTurnRe = new RegExp(escapeRegexStr(oppName) + "(?:'s)?\\s*(turn|thinking|playing|move)", "i");
          if (oppTurnRe.test(clean)) return oppRole;
        }
        if (/\b(opponent|opp|gamewise\s*ai|ai|bot|cpu|computer|player\s*[2-4]|p[2-4]|rival)(?:'s)?\s*(turn|move|playing|thinking)\b/i.test(clean)) {
          if (!/\b(player\s*1|p1|your|you)\b/i.test(clean)) return oppRole;
        }
        if (/\bturn\s*[:\-]\s*(opponent|opp|ai|bot|cpu|computer|player\s*[2-4]|p[2-4])\b/i.test(clean)) return oppRole;
        if (/\b(waiting\s+for\s+(opponent|ai|bot|player\s*[2-4])|(ai|bot|opponent|cpu)\s+is\s+(thinking|playing|rolling|moving))\b/i.test(clean)) return oppRole;
        var myName = String(sdkObj.playerName || "").trim();
        if (myName && myName.length >= 2) {
          var myTurnRe = new RegExp(escapeRegexStr(myName) + "(?:'s)?\\s*(turn|move|playing)", "i");
          if (myTurnRe.test(clean)) return "player";
        }
        if (/\b(your|my|you|player\s*1|p1|human)(?:'s)?\s*(turn|move)\b/i.test(clean)) return "player";
        if (/\bturn\s*[:\-]\s*(you|your|player\s*1|p1)\b/i.test(clean)) return "player";
        return null;
      }

      function isElTrulyVisible(el) {
        try {
          if (!el || el.nodeType !== 1) return false;
          var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (rect && (rect.width < 2 || rect.height < 2)) return false;
          var cur = el;
          var depth = 0;
          while (cur && cur.nodeType === 1 && depth < 12) {
            var st = window.getComputedStyle ? window.getComputedStyle(cur) : null;
            if (st) {
              if (st.display === "none" || st.visibility === "hidden") return false;
              if (parseFloat(st.opacity) <= 0.05) return false;
            }
            if (cur.hasAttribute && cur.hasAttribute("hidden")) return false;
            cur = cur.parentElement;
            depth++;
          }
          return true;
        } catch (e) { return false; }
      }

      function detectCurrentTurnOwner() {
        try {
          if (!document || !document.body) return null;
          var candidates = document.querySelectorAll("[data-turn], [id*='turn' i], [class*='turn' i], [id*='status' i], [class*='status' i], [id*='banner' i], [class*='badge' i], [id*='msg' i], [class*='msg' i], h1, h2, h3, h4, p, span");
          for (var i = 0; i < candidates.length; i++) {
            var el = candidates[i];
            if (!el || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") continue;
            if (!isElTrulyVisible(el)) continue;
            var dt = el.getAttribute && el.getAttribute("data-turn");
            if (dt) {
              var dtl = String(dt).toLowerCase();
              if (dtl === "ai" || dtl === "bot" || dtl === "opponent" || dtl === "p2") return isOppBotHidden() ? "ai" : "opponent";
              if (dtl === "player" || dtl === "human" || dtl === "p1" || dtl === sdkObj.role) return "player";
            }
            var t = (el.innerText || el.textContent || "").trim();
            if (!t || t.length > 85) continue;
            var res = classifyTurnText(t);
            if (res) return res;
          }
        } catch (e) {}
        return null;
      }

      function detectDomOutcome() {
        try {
          var els = document.querySelectorAll("[id*='result' i], [class*='result' i], [id*='win' i], [class*='win' i], [id*='over' i], [class*='over' i], h1, h2, h3");
          for (var i = 0; i < els.length; i++) {
            var el = els[i];
            if (!el || el.id === "__gw_err_box" || el.id === "__gw_ai_shield") continue;
            var st = window.getComputedStyle ? window.getComputedStyle(el) : null;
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

      function findActionOrDiceButton() {
        var btns = Array.prototype.slice.call(document.querySelectorAll("button, [role='button']"));
        return btns.find(function(b) {
          if (!b || b.disabled) return false;
          var st = window.getComputedStyle ? window.getComputedStyle(b) : null;
          if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0" || st.pointerEvents === "none")) return false;
          var tx = (b.innerText || "").replace(/\s+/g, " ").trim();
          return /^(roll|roll\s*dice|spin|draw|draw\s*card|pass|deal|hit|stand|play\s*card|next\s*turn|end\s*turn|move|go)$/i.test(tx);
        }) || null;
      }

      function findAutoBridge() {
        if (customBridge) return customBridge;
        if (window.GameWiseBridge && typeof window.GameWiseBridge === "object") return window.GameWiseBridge;
        try {
          var ks = Object.keys(window);
          for (var i = 0; i < ks.length; i++) {
            if (/Bridge$/i.test(ks[i]) && window[ks[i]] && typeof window[ks[i]] === "object") {
              var c = window[ks[i]];
              if (typeof c.playAIMove === "function" || typeof c.makeAIMove === "function" || typeof c.aiStep === "function" || typeof c.performAIMove === "function") return c;
            }
          }
        } catch(e) {}
        return null;
      }

      function chooseStrategicGridCell(boardEls) {
        if (boardEls.length !== 9) return null;
        var vals = boardEls.map(function(el) { return (el.innerText || "").trim(); });
        var emptyIdx = [];
        var symCounts = {};
        for (var i = 0; i < 9; i++) {
          var v = vals[i];
          if (v === "" || v === "✦" || v === "?") emptyIdx.push(i);
          else symCounts[v] = (symCounts[v] || 0) + 1;
        }
        if (!emptyIdx.length) return null;
        var lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
        function chk(b, sym) {
          for (var l = 0; l < lines.length; l++) {
            var w = lines[l];
            if (b[w[0]] === sym && b[w[1]] === sym && b[w[2]] === sym) return true;
          }
          return false;
        }
        var seen = Object.keys(symCounts);
        var hSym = seen[0] || "X";
        var aSym = seen[1] || (hSym === "❌" ? "⭕" : (hSym === "X" ? "O" : "⭕"));
        if (seen.length === 2 && symCounts[seen[0]] < symCounts[seen[1]]) { aSym = seen[0]; hSym = seen[1]; }
        function mm(b, d, isMax) {
          if (chk(b, aSym)) return 10 - d;
          if (chk(b, hSym)) return d - 10;
          var anyE = false;
          for (var k = 0; k < 9; k++) if (b[k] === "" || b[k] === "✦" || b[k] === "?") { anyE = true; break; }
          if (!anyE) return 0;
          var best = isMax ? -100 : 100;
          for (var m = 0; m < 9; m++) {
            if (b[m] === "" || b[m] === "✦" || b[m] === "?") {
              var pr = b[m]; b[m] = isMax ? aSym : hSym;
              var sc = mm(b, d + 1, !isMax);
              b[m] = pr;
              best = isMax ? Math.max(best, sc) : Math.min(best, sc);
            }
          }
          return best;
        }
        var bestS = -100, bestM = [];
        for (var e = 0; e < emptyIdx.length; e++) {
          var idx = emptyIdx[e];
          var cp = vals.slice(); cp[idx] = aSym;
          var sc = mm(cp, 0, false);
          if (sc > bestS) { bestS = sc; bestM = [idx]; }
          else if (sc === bestS) bestM.push(idx);
        }
        var pick = bestM[Math.floor(Math.random() * bestM.length)];
        return { el: boardEls[pick], idx: pick };
      }

      function chooseSmartTacticalElement(candidates, allBoardEls) {
        if (!candidates || !candidates.length) return null;
        var total = allBoardEls ? allBoardEls.length : candidates.length;
        var side = Math.round(Math.sqrt(total));
        var isSq = (side >= 4 && side <= 10 && side * side === total);
        var bestS = -9999, topP = [];
        for (var i = 0; i < candidates.length; i++) {
          var el = candidates[i];
          var cls = String(el.className || "").toLowerCase();
          var txt = (el.innerText || "").toLowerCase();
          var s = 0;
          if (/capture|jump|kill|attack|take|king|crown|win/i.test(cls + " " + txt)) s += 120;
          if (/\+4|wild|\+2|skip|reverse|draw\s*2|draw\s*4/i.test(txt)) s += 65;
          if (/valid|legal|possible|hint|playable|highlight|can-move|target/i.test(cls)) s += 45;
          if (isSq) {
            var bIdx = allBoardEls.indexOf(el);
            if (bIdx >= 0) {
              var r = Math.floor(bIdx / side), c = bIdx % side;
              var isCorner = (r === 0 || r === side - 1) && (c === 0 || c === side - 1);
              var isEdge = (r === 0 || r === side - 1 || c === 0 || c === side - 1);
              var isNearCorner = (r <= 1 || r >= side - 2) && (c <= 1 || c >= side - 2) && !isCorner;
              var distC = Math.abs(r - (side - 1) / 2) + Math.abs(c - (side - 1) / 2);
              if (isCorner) s += 90;
              else if (isNearCorner) s -= 22;
              else if (isEdge) s += 18;
              else s += Math.round((side - distC) * 4);
            }
          }
          if (s > bestS) { bestS = s; topP = [el]; }
          else if (s === bestS) topP.push(el);
        }
        var ch = topP[Math.floor(Math.random() * topP.length)];
        return { el: ch, idx: allBoardEls ? allBoardEls.indexOf(ch) : 0 };
      }

      function performSingleCalmAiStep() {
        try {
          if (!isOppBotHidden()) return;
          var nowT = Date.now();
          if (aiStepBusy && (nowT - aiBusySince > 3500)) {
            aiStepBusy = false;
            setAiShield(false);
          }
          if (aiStepBusy) return;
          if (nowT - gameBootTime < 900) return;
          var minGap = Math.max(1250, Number(sdkObj.turnStepDelayMs) || 2050);
          if (nowT - lastAiMoveAt < minGap) return;
          if (window.__gwLastHumanTapAt && (nowT - window.__gwLastHumanTapAt < 650)) return;

          var curOwner = detectCurrentTurnOwner() || sdkObj.activeTurn;
          if (curOwner !== "ai") return;

          aiStepBusy = true;
          aiBusySince = nowT;
          lastAiMoveAt = nowT;
          setAiShield(true);

          var naturalThink = Math.max(680, Number(sdkObj.aiThinkMs) || Math.round(minGap * 0.54));
          var naturalSettle = Math.max(380, Number(sdkObj.aiSettleMs) || 540);
          var naturalJitter = Math.floor(Math.random() * (Number(sdkObj.aiJitterMs) || 480));

          var bridge = findAutoBridge();
          if (bridge) {
            var bFn = bridge.playAIMove || bridge.makeAIMove || bridge.aiStep || bridge.performAIMove;
            if (typeof bFn === "function") {
              setTimeout(function() {
                try { bFn.call(bridge, sdkObj.getContext()); } catch(e){}
                setTimeout(function() { aiStepBusy = false; setAiShield(false); }, naturalSettle);
              }, naturalThink + naturalJitter);
              return;
            }
          }

          var boardEls = getAllBoardElements();
          observeBoardMemory(boardEls);
          var chosenEntry = null;
          var actionBtn = findActionOrDiceButton();

          if (actionBtn) chosenEntry = { el: actionBtn, idx: -2 };
          if (!chosenEntry && boardEls.length === 9) chosenEntry = chooseStrategicGridCell(boardEls);

          if (!chosenEntry && boardEls.length > 0) {
            var canvases = boardEls.filter(function(el) { return el.tagName === "CANVAS"; });
            var playableTokens = boardEls.filter(function(el) {
              return el.tagName !== "CANVAS" && /capture|jump|playable|highlight|valid|legal|possible|hint|active|selectable|glow/i.test(String(el.className || ""));
            });
            if (playableTokens.length > 0) {
              chosenEntry = chooseSmartTacticalElement(playableTokens, boardEls);
            }
            if (!chosenEntry) {
              var hiddenEntries = [];
              var openUnmatchedEntries = [];
              boardEls.forEach(function(el, idx) {
                if (el.tagName === "CANVAS") return;
                var tx = (el.innerText || "").trim();
                var cls = String(el.className || "").toLowerCase();
                if (tx === "" || tx === "✦" || tx === "?") {
                  hiddenEntries.push({ el: el, idx: idx });
                } else if (!/matched|solved|done|disabled/.test(cls)) {
                  openUnmatchedEntries.push({ el: el, idx: idx, sym: tx });
                }
              });

              if (hiddenEntries.length > 0) {
                if (openUnmatchedEntries.length === 1) {
                  var targetSym = openUnmatchedEntries[0].sym;
                  var twinMatch = hiddenEntries.find(function(h) {
                    return aiMemoryByIndex[h.idx] === targetSym && h.idx !== openUnmatchedEntries[0].idx;
                  });
                  if (twinMatch) chosenEntry = twinMatch;
                }
                if (!chosenEntry && openUnmatchedEntries.length === 0) {
                  var seenSymMap = {};
                  for (var i = 0; i < hiddenEntries.length; i++) {
                    var h = hiddenEntries[i];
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
                  var unseenFirst = hiddenEntries.filter(function(h) { return !aiMemoryByIndex[h.idx] && h.idx !== lastPickedIndex; });
                  var fallbackPool = hiddenEntries.filter(function(h) { return h.idx !== lastPickedIndex; });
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
            setAiShield(false);
            return;
          }

          lastPickedIndex = chosenEntry.idx;
          var thinkDelay = naturalThink + naturalJitter;
          var postSettle = naturalSettle;
          setTimeout(function() {
            try {
              var checkTurn = detectCurrentTurnOwner() || sdkObj.activeTurn;
              if (!isOppBotHidden() || checkTurn !== "ai") {
                aiStepBusy = false;
                setAiShield(false);
                return;
              }
              if (chosenEntry.el.tagName === "CANVAS") {
                tapCanvasPlayfield(chosenEntry.el);
              } else {
                triggerRealElementTap(chosenEntry.el);
              }
            } catch (e) {}
            setTimeout(function() {
              observeBoardMemory(getAllBoardElements());
              aiStepBusy = false;
              setAiShield(false);
            }, postSettle);
          }, thinkDelay);
        } catch (e) {
          aiStepBusy = false;
          setAiShield(false);
        }
      }

      function startRealTimeAiPacing() {
        if (rtAiTicker) { clearInterval(rtAiTicker); rtAiTicker = null; }
        if (!isOppBotHidden() || sdkObj.isTurnBasedGame) return;
        rtAiScore = 0;
        rtAiTicker = setInterval(function() {
          if (!isOppBotHidden() || sdkObj.isTurnBasedGame) { clearInterval(rtAiTicker); rtAiTicker = null; return; }
          var pSc = Number(lastScoreSent) || 0;
          var target = Math.max(rtAiScore + 1, pSc + (Math.random() < 0.35 ? 1 : 0));
          if (rtAiScore < target && Math.random() < 0.78) {
            rtAiScore += 1;
            window.parent.postMessage({ gwType: "GW_AI_SCORE_TICK", score: rtAiScore, ts: Date.now() }, "*");
            scoreListeners.forEach(function(fn) { try { fn(rtAiScore); } catch(e){} });
          }
        }, 1150);
      }

      window.__GW_UNIVERSAL_AI__ = {
        step: performSingleCalmAiStep,
        isActive: function() { return isOppBotHidden(); },
        getMemory: function() { return Object.assign({}, aiMemoryByIndex); },
        getEntityRegistry: function() { return sdkObj._aiRegistry ? JSON.parse(JSON.stringify(sdkObj._aiRegistry)) : null; },
        isOpponentBot: function() { return isOppBotHidden(); },
        isOpponentRealHuman: function() { return !isOppBotHidden(); }
      };

      function syncTurnStatusAndAct() {
        // Never trigger false Win/Lose from hidden DOM modals on boot; rely on explicit SDK result calls
        if (!sdkObj.isTurnBasedGame || !isOppBotHidden()) return;
        var currentOwner = detectCurrentTurnOwner();
        if (currentOwner && currentOwner !== lastReportedTurn) {
          lastReportedTurn = currentOwner;
          sdkObj.activeTurn = currentOwner;
          var activeEntId = null;
          if (sdkObj._aiRegistry) {
            activeEntId = (currentOwner === "player") ? sdkObj._aiRegistry.selfHiddenId : sdkObj._aiRegistry.opponentHiddenId;
          }
          window.parent.postMessage({ gwType: "GW_TURN_CHANGE", turn: currentOwner, activeEntityId: activeEntId, ts: Date.now() }, "*");
        }
        if (isOppBotHidden() && (currentOwner === "ai" || sdkObj.activeTurn === "ai")) {
          performSingleCalmAiStep();
        } else if (currentOwner === "player") {
          setAiShield(false);
        }
      }

      var moTimer = null;
      function attachTurnObserver() {
        if (!document.body || typeof MutationObserver === "undefined") return;
        try {
          var obs = new MutationObserver(function() {
            if (moTimer) return;
            suppressInternalResultPopups(false); moTimer = setTimeout(function() { moTimer = null; syncTurnStatusAndAct(); suppressInternalResultPopups(false); }, 50);
          });
          obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "data-turn"] });
        } catch (e) {}
      }
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", attachTurnObserver);
      } else {
        attachTurnObserver();
      }
      setInterval(syncTurnStatusAndAct, 380);
      startRealTimeAiPacing();

      var actionNotifyTimer = null;
      document.addEventListener("pointerup", function(ev) {
        if (ev && ev.isTrusted) window.__gwLastHumanTapAt = Date.now();
        if (!sdkObj.isTurnBasedGame || isOppBotHidden()) return;
        if (sdkObj.activeTurn !== "player") return;
        var tgt = ev && ev.target;
        if (!tgt || tgt === document.body || tgt === document.documentElement) return;
        if (isUtilityOrHudElement(tgt, (tgt.innerText || "").trim())) return;
        var isInteractive = (
          tgt.tagName === "BUTTON" || tgt.tagName === "CANVAS" || tgt.tagName === "TD" ||
          (tgt.closest && tgt.closest("button, [role='button'], [data-cell], [data-card], .cell, .card, .tile, .piece, .token"))
        );
        if (!isInteractive) return;
        if (actionNotifyTimer) clearTimeout(actionNotifyTimer);
        var tapTs = Date.now();
        actionNotifyTimer = setTimeout(function() {
          actionNotifyTimer = null;
          if (lastExplicitSdkActionAt >= tapTs - 100) return;
          if (sdkObj.isTurnBasedGame && !isOppBotHidden() && sdkObj.activeTurn === "player") {
            window.parent.postMessage({ gwType: "GW_PLAYER_TURN_COMPLETED", role: sdkObj.role, ts: Date.now() }, "*");
          }
        }, 320);
      }, true);

      window.addEventListener("message", function(ev) {
        if (!ev.data || !ev.data.gwType) return;
        if (ev.data.gwType === "GW_SDK_PING") {
          window.parent.postMessage({ gwType: "GW_SDK_READY", version: SDK_VER, ts: Date.now() }, "*");
        } else if (ev.data.gwType === "GW_SDK_CONTEXT" && ev.data.context) {
          Object.assign(sdkObj, ev.data.context);
          lastReportedResult = "";
          initListeners.forEach(function(fn) { try { fn(sdkObj.getContext()); } catch(e){} });
          startRealTimeAiPacing();
          if (sdkObj.isTurnBasedGame) {
            setTimeout(syncTurnStatusAndAct, 120);
            if (isOppBotHidden() && (detectCurrentTurnOwner() === "ai" || sdkObj.activeTurn === "ai")) {
              setTimeout(performSingleCalmAiStep, 950);
            }
          }
        } else if (ev.data.gwType === "GW_TURN_CHANGE" && ev.data.turn) {
          var nextT = String(ev.data.turn).toLowerCase();
          sdkObj.activeTurn = nextT;
          lastReportedTurn = nextT;
          if (ev.data.roleTurn) sdkObj.currentTurnSlot = ev.data.roleTurn;
          turnListeners.forEach(function(fn) { try { fn(nextT, sdkObj.getContext()); } catch(e){} });
          if (isOppBotHidden() && nextT === "ai") {
            setTimeout(performSingleCalmAiStep, 850);
          } else if (nextT === "player") {
            setAiShield(false);
          }
        } else if (ev.data.gwType === "GW_REMOTE_MOVE") {
          var p = ev.data.payload || {};
          if (p.__gwMirrorTap) {
            replayMirroredOpponentTap(p);
            return;
          }
          if (sdkObj.isTurnBasedGame && p.type === "AI_TURN" && isOppBotHidden()) {
            var curO = detectCurrentTurnOwner() || sdkObj.activeTurn;
            if (curO === "ai") performSingleCalmAiStep();
          }
          moveListeners.forEach(function(fn) { try { fn(p); } catch(e){} });
        } else if (ev.data.gwType === "GW_REMOTE_SCORE") {
          scoreListeners.forEach(function(fn) { try { fn(Number(ev.data.score) || 0); } catch(e){} });
        }
      });

      // ==================== REAL-TIME LIVE MOVE MIRRORING (CANVAS + BOARD SYNC) ====================
      var gwReplayingRemoteMove = false;
      var gwLastNativeMoveSentAt = 0;
      var gwLastMirrorEmitAt = 0;
      var origSendMoveFn = sdkObj.sendMove;
      sdkObj.sendMove = function(payload) {
        if (!payload || !payload.__gwMirrorTap) gwLastNativeMoveSentAt = Date.now();
        return origSendMoveFn.call(sdkObj, payload);
      };

      function isIgnoredUiControl(el) {
        if (!el) return true;
        var btn = el.closest ? el.closest("button, a, input, select, textarea, [role='button']") : null;
        if (!btn) return false;
        var txt = String(btn.innerText || btn.textContent || btn.getAttribute("aria-label") || btn.id || "").toLowerCase();
        return /(hint|sfx|sound|mute|audio|new|reset|restart|rematch|home|exit|menu|close|setting|help|info|rules|undo|pause)/.test(txt);
      }

      function replayMirroredOpponentTap(p) {
        if (!p || !p.__gwMirrorTap) return;
        gwReplayingRemoteMove = true;
        var shield = document.getElementById("__gw_turn_shield");
        var prevShieldPtr = shield ? shield.style.pointerEvents : "";
        if (shield) shield.style.pointerEvents = "none";
        try {
          var target = null;
          var cx = 0, cy = 0;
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
        } catch (err) {}
        setTimeout(function() {
          if (shield && prevShieldPtr) shield.style.pointerEvents = prevShieldPtr;
          gwReplayingRemoteMove = false;
        }, 120);
      }

      function captureAndMirrorPlayerTap(ev) {
        if (sdkObj.isBotMatch || gwReplayingRemoteMove) return;
        if (!ev || !ev.isTrusted) return;
        if (sdkObj.activeTurn === "ai") return;
        // v101: sirf turn holder hi tap mirror kar sakta hai (warna opponent ke board par
        // ghalat symbol draw hota tha aur turn advance ho jata tha).
        if (sdkObj.isTurnBasedGame && !isOppBotHidden() && sdkObj.activeTurn !== "player") return;
        var now = Date.now();
        if (now - gwLastMirrorEmitAt < 140) return;
        var target = ev.target;
        if (!target || isIgnoredUiControl(target)) return;

        var isCanvas = target.tagName && target.tagName.toLowerCase() === "canvas";
        var clientX = (ev.touches && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX;
        var clientY = (ev.touches && ev.touches[0]) ? ev.touches[0].clientY : ev.clientY;
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

        var payload = null;
        if (isCanvas) {
          var canvases = Array.prototype.slice.call(document.querySelectorAll("canvas"));
          var cIdx = Math.max(0, canvases.indexOf(target));
          var rect = target.getBoundingClientRect();
          if (rect.width < 20 || rect.height < 20) return;
          var nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          var ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
          payload = { __gwMirrorTap: true, isCanvas: true, canvasIdx: cIdx, nx: Number(nx.toFixed(4)), ny: Number(ny.toFixed(4)), ts: now };
        } else {
          var nx2 = Math.max(0, Math.min(1, clientX / Math.max(1, window.innerWidth)));
          var ny2 = Math.max(0, Math.min(1, clientY / Math.max(1, window.innerHeight)));
          payload = { __gwMirrorTap: true, isCanvas: false, elemId: target.id || "", nx: Number(nx2.toFixed(4)), ny: Number(ny2.toFixed(4)), ts: now };
        }

        gwLastMirrorEmitAt = now;
        setTimeout(function() {
          // Only mirror if the game did not already emit a native GameWiseSDK.sendMove()
          if (Date.now() - gwLastNativeMoveSentAt < 140) return;
          try {
            window.parent.postMessage({ gwType: "GW_MOVE", payload: payload }, "*");
          } catch (e) {}
        }, 55);
      }

      // v101: TURN INPUT LOCK — jab mera turn nahi hai to taps game tak pahunchne hi nahi chahiye.
      // Pehle iframe har click le leta tha, is liye out-of-turn click par bhi move ban jata tha.
      function gwWaitingSafeControl(el) {
        if (!el) return false;
        var tag = String(el.tagName || "").toUpperCase();
        if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
        try { if (el.closest && el.closest("button, [role='button'], a, input, select, textarea")) return true; } catch (e) {}
        var meta = (String(el.id || "") + " " + String(el.className || "")).toLowerCase();
        return /(menu|settings|help|rules|sound|mute|audio|restart|rematch|new.?round|play.?again|exit|home|back|close)/.test(meta);
      }

      function gwBlockOutOfTurnInput(ev) {
        if (!sdkObj.isTurnBasedGame) return;
        if (isOppBotHidden()) return;      // bot matches: AI shield handles it
        if (gwReplayingRemoteMove) return; // remote move replay ko block mat karo
        if (sdkObj.activeTurn === "player") return;
        var tgt = ev && ev.target;
        if (!tgt || tgt.nodeType !== 1) return;
        var tag = String(tgt.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (gwWaitingSafeControl(tgt)) return;
        if (ev.cancelable) ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        try { window.parent.postMessage({ gwType: "GW_TURN_BLOCKED", ts: Date.now() }, "*"); } catch (e) {}
      }
      ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "click"].forEach(function (evtName) {
        document.addEventListener(evtName, gwBlockOutOfTurnInput, true);
      });

      document.addEventListener("pointerdown", captureAndMirrorPlayerTap, true);

    }

    function __gwIframeErrorCatcher() {
      function showFriendlyGameOops() {
        try {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ gwType: "GW_GAME_FATAL_ERROR" }, "*");
          }
        } catch (e) {}
      }
      window.addEventListener("error", function(err) {
        if (err && err.message && /ResizeObserver|Script error/i.test(String(err.message))) return;
        showFriendlyGameOops();
      });
      window.addEventListener("unhandledrejection", function() {
        showFriendlyGameOops();
      });
    }

    function buildOptimizedGameSrcdoc(rawHtml, overrideGameObj = null) {
      const openScr = "<" + "script>";
      const closeScr = "<" + "/script>";
      const prevGame = activeGameObj;
      if (overrideGameObj) activeGameObj = overrideGameObj;
      const initCfg = GameWiseMasterAI.buildContextPayload(Boolean(isBotMatch), currentOpponentUid, currentOpponentName || "Opponent");
      if (overrideGameObj) activeGameObj = prevGame;
      const bootstrapCode = "(" + __gwIframeBootstrap.toString() + ")(" + JSON.stringify(initCfg) + ");";
      const errCode = "(" + __gwIframeErrorCatcher.toString() + ")();";
      const optimizerHeader = [
        '<meta name="viewport" content="width=device-width,initial-scale=1.0,maximum-scale=1.0,user-scalable=no,viewport-fit=cover">',
        "<style>",
        "* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; -webkit-touch-callout: none; }",
        "html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow-x: hidden; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; transform: translateZ(0); -webkit-transform: translateZ(0); }",
        "canvas { display: block; max-width: 100%; touch-action: none; will-change: transform; }",
        "button, a, input, select { touch-action: manipulation; }",
        "</style>",
        openScr + bootstrapCode + closeScr
      ].join("\n");
      const errorCatcher = openScr + errCode + closeScr;
      const safeHtml = String(rawHtml || "");
      if (/<head[^>]*>/i.test(safeHtml)) {
        return safeHtml.replace(/<head[^>]*>/i, function(m) { return m + optimizerHeader; })
          .replace(/<\/body>/i, errorCatcher + "</body>");
      }
      return "<!DOCTYPE html><html><head>" + optimizerHeader + "</head><body>" + safeHtml + errorCatcher + "</body></html>";
    }

    // ==================== DEDICATED FULL-SCREEN PREVIEW WINDOW LOGIC (AUTO / PORTRAIT / LANDSCAPE) ====================
    let previewOrientationMode = "auto";
    let previewHeaderCollapsed = false;

    function updatePreviewOrientationButtons() {
      const btn = document.getElementById("previewOrientationToggleBtn");
      const fBtn = document.getElementById("previewFloatingOrientBtn");
      const subEl = document.getElementById("previewModalSub");
      let label = "✨ Auto";
      let sub = "Auto Fit • Tap Landscape for Horizontal Games";
      if (previewOrientationMode === "landscape") {
        label = "📺 Landscape";
        sub = "Landscape (Horizontal) Full-Screen Active";
      } else if (previewOrientationMode === "portrait") {
        label = "📱 Portrait";
        sub = "Portrait (Vertical) Full-Screen Active";
      }
      if (btn) btn.innerText = label;
      if (fBtn) fBtn.innerText = label;
      if (subEl) subEl.innerText = sub;
    }

    function applyPreviewOrientationLayout() {
      const modal = document.getElementById("dedicatedFullscreenPreviewModal");
      const vp = document.getElementById("fullscreenPreviewViewport");
      const frame = document.getElementById("fullscreenPreviewFrame");
      if (!modal || modal.classList.contains("hidden") || !vp || !frame) return;

      const rect = vp.getBoundingClientRect();
      const vw = Math.max(1, Math.floor(rect.width || window.innerWidth));
      const vh = Math.max(1, Math.floor(rect.height || window.innerHeight));

      // Reset inline transforms first
      frame.style.position = "";
      frame.style.top = "";
      frame.style.left = "";
      frame.style.transform = "";
      frame.style.transformOrigin = "";
      frame.style.maxWidth = "";
      frame.style.maxHeight = "";

      if (previewOrientationMode === "landscape") {
        if (vh > vw) {
          // Device is held vertically: rotate the game stage 90deg so horizontal/landscape games render full widescreen!
          frame.style.position = "absolute";
          frame.style.top = "50%";
          frame.style.left = "50%";
          frame.style.width = `${vh}px`;
          frame.style.height = `${vw}px`;
          frame.style.transformOrigin = "center center";
          frame.style.transform = "translate(-50%, -50%) rotate(90deg)";
        } else {
          // Device is already horizontal: true 100% x 100% landscape
          frame.style.width = "100%";
          frame.style.height = "100%";
        }
      } else if (previewOrientationMode === "portrait") {
        if (vw > vh * 1.15) {
          // On wide desktop/landscape screen, show crisp portrait mobile frame
          const targetW = Math.min(vw, Math.max(360, Math.round(vh * 0.5625)));
          frame.style.width = `${targetW}px`;
          frame.style.height = "100%";
        } else {
          frame.style.width = "100%";
          frame.style.height = "100%";
        }
      } else {
        frame.style.width = "100%";
        frame.style.height = "100%";
      }
      updatePreviewOrientationButtons();
    }

    function tryLockDeviceOrientation(mode) {
      try {
        if (!screen || !screen.orientation) return;
        if (mode === "landscape" && typeof screen.orientation.lock === "function") {
          screen.orientation.lock("landscape").catch(() => {});
        } else if (mode === "portrait" && typeof screen.orientation.lock === "function") {
          screen.orientation.lock("portrait").catch(() => {});
        } else if (typeof screen.orientation.unlock === "function") {
          screen.orientation.unlock();
        }
      } catch (e) {}
    }

    window.cyclePreviewOrientation = function() {
      const order = ["auto", "landscape", "portrait"];
      const nextIdx = (order.indexOf(previewOrientationMode) + 1) % order.length;
      previewOrientationMode = order[nextIdx];
      tryLockDeviceOrientation(previewOrientationMode);
      applyPreviewOrientationLayout();
      showToast(
        previewOrientationMode === "landscape"
          ? "📺 Landscape (Horizontal) Preview Mode Active!"
          : previewOrientationMode === "portrait"
            ? "📱 Portrait (Vertical) Preview Mode Active!"
            : "✨ Auto Responsive Preview Mode Active!"
      );
    };

    window.togglePreviewHeaderCollapse = function(shouldHide) {
      previewHeaderCollapsed = Boolean(shouldHide);
      const bar = document.getElementById("previewModalHeaderBar");
      const restore = document.getElementById("previewFloatingRestoreControls");
      if (bar) bar.classList.toggle("hidden", previewHeaderCollapsed);
      if (restore) restore.classList.toggle("hidden", !previewHeaderCollapsed);
      requestAnimationFrame(applyPreviewOrientationLayout);
    };

    window.togglePreviewNativeFullscreen = async function() {
      const modal = document.getElementById("dedicatedFullscreenPreviewModal");
      if (!modal) return;
      try {
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
          if (modal.requestFullscreen) {
            await modal.requestFullscreen();
          } else if (modal.webkitRequestFullscreen) {
            modal.webkitRequestFullscreen();
          }
          if (previewOrientationMode === "landscape") {
            tryLockDeviceOrientation("landscape");
          }
        } else {
          if (document.exitFullscreen) {
            await document.exitFullscreen();
          } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen();
          }
        }
      } catch (e) {
        // Fallback for browsers that disallow Fullscreen API: collapse header bar for max viewport
        window.togglePreviewHeaderCollapse(!previewHeaderCollapsed);
      }
      setTimeout(applyPreviewOrientationLayout, 150);
    };

    window.addEventListener("resize", () => {
      applyPreviewOrientationLayout();
      applyArenaOrientationLayout();
    });
    window.addEventListener("orientationchange", () => {
      setTimeout(() => {
        applyPreviewOrientationLayout();
        applyArenaOrientationLayout();
      }, 180);
    });

    function launchFullscreenPreview({ title, type, code, url, pendingKey = null, orientation = "auto", category = "Arcade" }) {
      activePreviewPayload = { title, type, code, url, pendingKey, orientation, category };
      previewOrientationMode = ["auto", "portrait", "landscape"].includes(orientation) ? orientation : "auto";
      previewHeaderCollapsed = false;

      const modal = document.getElementById("dedicatedFullscreenPreviewModal");
      const frame = document.getElementById("fullscreenPreviewFrame");
      const titleEl = document.getElementById("previewModalGameTitle");
      const adminBtns = document.getElementById("adminPreviewActionGroup");

      titleEl.innerText = title || "Game Full-Screen Preview";
      if (pendingKey && isOwnerVerified) {
        adminBtns.classList.remove("hidden");
      } else {
        adminBtns.classList.add("hidden");
      }

      window.togglePreviewHeaderCollapse(false);
      frame.src = "about:blank";
      frame.removeAttribute("srcdoc");
      frame.setAttribute(
        "sandbox",
        type === "url"
          ? "allow-scripts allow-same-origin allow-pointer-lock allow-forms"
          : "allow-scripts allow-pointer-lock allow-forms"
      );

      modal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
      tryLockDeviceOrientation(previewOrientationMode);

      frame.onload = () => {
        try {
          if (frame.contentWindow) {
            frame.contentWindow.postMessage({ gwType: "GW_SDK_PING", ts: Date.now() }, "*");
          }
        } catch (e) {}
      };
      requestAnimationFrame(() => {
        applyPreviewOrientationLayout();
        if (type === "url") {
          frame.src = url;
        } else {
          frame.srcdoc = buildOptimizedGameSrcdoc(code, { title, category, orientation });
        }
      });
    }

    window.reloadDedicatedPreview = function() {
      launchFullscreenPreview(activePreviewPayload);
    };

    window.closeDedicatedPreviewModal = function() {
      const modal = document.getElementById("dedicatedFullscreenPreviewModal");
      const frame = document.getElementById("fullscreenPreviewFrame");
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
        tryLockDeviceOrientation("auto");
      } catch (e) {}
      modal.classList.add("hidden");
      document.body.style.overflow = "";
      frame.removeAttribute("srcdoc");
      frame.src = "about:blank";
    };

    window.openDeveloperFullscreenPreview = function() {
      if (!devGoogleProfile || !devGoogleProfile.email) {
        showToast("🔒 Please verify your Gmail account first!");
        return;
      }
      const titleInput = document.getElementById("devGameTitle");
      const title = (titleInput && titleInput.value.trim()) || "";
      if (!title) {
        showToast("Enter a game title first.");
        if (titleInput) titleInput.focus();
        return;
      }
      const orientEl = document.getElementById("devGameOrientation");
      const orientation = (orientEl && orientEl.value) || "auto";
      const catEl = document.getElementById("devGameCategory");
      const category = (catEl && catEl.value) || "Arcade";
      const type = document.getElementById("devSubmitType").value;
      if (type === "url") {
        const url = document.getElementById("devGameUrl").value.trim();
        if (!url.startsWith("https://")) {
          showToast("⚠️ Please enter a valid HTTPS URL first!");
          return;
        }
        launchFullscreenPreview({ title, type: "url", url, code: "", pendingKey: null, orientation, category });
      } else {
        const code = document.getElementById("devGameCode").value.trim();
        if (!code) {
          showToast("⚠️ Please paste your HTML game code first!");
          return;
        }
        launchFullscreenPreview({ title, type: "code", code, url: "", pendingKey: null, orientation, category });
      }
    };

    window.openAdminGamePreview = function(key, isPending) {
      const list = isPending ? pendingGamesList : communityGamesList;
      const item = list.find(g => (isPending ? g.key : g.id) === key);
      if (!item) return;
      launchFullscreenPreview({
        title: `${item.title} (${item.authorEmail || item.author})`,
        type: item.url ? "url" : "code",
        code: item.code || "",
        url: item.url || "",
        pendingKey: isPending ? key : null,
        orientation: item.orientation || "auto",
        category: item.category || "Arcade"
      });
    };

    window.approveFromAdminPreview = async function() {
      if (!isOwnerVerified || !activePreviewPayload.pendingKey) return;
      const key = activePreviewPayload.pendingKey;
      closeDedicatedPreviewModal();
      await window.approvePendingGame(key);
      showToast("✅ Game Approved & Published Live!");
    };

    window.rejectFromAdminPreview = async function() {
      if (!isOwnerVerified || !activePreviewPayload.pendingKey) return;
      const key = activePreviewPayload.pendingKey;
      closeDedicatedPreviewModal();
      await window.rejectPendingGame(key);
      showToast("🗑️ Game Rejected & Removed.");
    };

    // ==================== STUDIO CODE SIZE COUNTER & FILE UPLOAD ====================
    function updateCodeSizeCounter() {
      const codeEl = document.getElementById("devGameCode");
      const badge = document.getElementById("codeSizeCounter");
      if (!codeEl || !badge) return;
      const bytes = new Blob([codeEl.value]).size;
      const kb = (bytes / 1024).toFixed(1);
      badge.innerText = `${kb} KB / 600 KB`;
      badge.className = bytes > 600 * 1024 ? "font-mono text-rose-400 font-bold" : (bytes > 480 * 1024 ? "font-mono text-amber-300 font-bold" : "font-mono text-emerald-400");
    }
    document.getElementById("devGameCode").addEventListener("input", updateCodeSizeCounter);
    updateCodeSizeCounter();

    window.loadHtmlFileIntoStudio = function(event) {
      if (!devGoogleProfile || !devGoogleProfile.email) {
        showToast("🔒 Gmail login required first!");
        return;
      }
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function(e) {
        document.getElementById("devGameCode").value = e.target.result || "";
        if (!document.getElementById("devGameTitle").value.trim()) {
          document.getElementById("devGameTitle").value = file.name.replace(/\.html?$/i, "").slice(0, 35);
        }
        updateCodeSizeCounter();
        showToast("📂 HTML file loaded! Tap Full-Screen Preview to test.");
      };
      reader.readAsText(file);
    };

    window.clearDevCode = function() {
      document.getElementById("devGameCode").value = "";
      updateCodeSizeCounter();
    };

    function isTrustedGameMessageSource(ev) {
      if (!ev || !ev.source) return false;
      if (ev.source === window) return true;
      const cf = document.getElementById("customPlayFrame");
      if (cf && cf.contentWindow && ev.source === cf.contentWindow) return true;
      const pf = document.getElementById("fullscreenPreviewFrame");
      if (pf && pf.contentWindow && ev.source === pf.contentWindow) return true;
      return false;
    }

    window.addEventListener("message", (event) => {
      if (!event.data || !event.data.gwType) return;
      if (!isTrustedGameMessageSource(event)) return;
      if (event.data.gwType === "GW_TURN_CHANGE") {
        if (!GameWiseMasterAI.isTurnBasedCategory(activeGameObj)) return;
        const rawT = String(event.data.turn || "player").toLowerCase();
        if (!isBotMatch && currentGameStateRef) {
          // v101: source of truth = room state. Iframe ka apna "player" guess (jo boot par
          // dono clients bhejte the) pill ko green kar deta tha — ab ignore.
          const liveHolder = gwSlotOfState(gwTurnStateCache) || "p1";
          const iHold = gwTurnStateCache ? gwIsMyTurn(gwTurnStateCache, liveHolder) : (liveHolder === myRole);
          const seat = GameWiseMasterAI.getRosterSlot(liveHolder);
          GameWiseMasterAI.updateTurnBanner(iHold ? "player" : "opponent", (seat && seat.name) || currentOpponentName);
          if (rawT === "opponent" || rawT === "ai" || (/^p[1-4]$/.test(rawT) && rawT !== myRole)) {
            if (iHold && typeof window.advanceDeviceTurnToNextPlayer === "function") {
              window.advanceDeviceTurnToNextPlayer();
            }
          }
          return;
        }
        GameWiseMasterAI.updateTurnBanner(rawT, currentOpponentName);
        return;
      }
      if (event.data.gwType === "GW_REQUEST_AI_MOVE") {
        if (GameWiseMasterAI.isTurnBasedCategory(activeGameObj)) {
          GameWiseMasterAI.updateTurnBanner("ai", currentOpponentName);
        }
        const cf = document.getElementById("customPlayFrame");
        if (cf && cf.contentWindow) {
          cf.contentWindow.postMessage({
            gwType: "GW_REMOTE_MOVE",
            payload: { type: "AI_TURN", aiName: currentOpponentName, ts: Date.now() }
          }, "*");
        }
        return;
      }
      if (event.data.gwType === "GW_SDK_READY") {
        lastVerifiedHostedSdkUrl = (activePreviewPayload && activePreviewPayload.url) || document.getElementById("devGameUrl").value.trim() || lastVerifiedHostedSdkUrl;
        updateStudioSdkBadge();
        const cf = document.getElementById("customPlayFrame");
        if (cf && cf.contentWindow && event.source === cf.contentWindow) {
          const ctxPayload = GameWiseMasterAI.buildContextPayload(Boolean(isBotMatch), currentOpponentUid, currentOpponentName || "Opponent");
          const curGid = (activeGameObj && activeGameObj.id) ? String(activeGameObj.id) : "";
          if (curGid) {
            ctxPayload.gameId = curGid;
            ctxPayload.savedLevel = Math.max(1, parseInt(gwPlayerLevelsMap[curGid], 10) || 1);
          }
          cf.contentWindow.postMessage({
            gwType: "GW_SDK_CONTEXT",
            context: ctxPayload
          }, "*");
        }
        return;
      }
      if (event.data.gwType === "GW_LEVEL_SAVE") {
        const gid = String(event.data.gameId || (activeGameObj && activeGameObj.id) || "").trim();
        const lvl = Math.max(1, Math.min(9999, Math.round(Number(event.data.level) || 1)));
        if (!gid) return;
        const prev = Math.max(1, parseInt(gwPlayerLevelsMap[gid], 10) || 1);
        if (lvl > prev || !gwPlayerLevelsMap[gid]) {
          gwPlayerLevelsMap[gid] = Math.max(prev, lvl);
          safeSetStorage("gw_player_levels_v1", JSON.stringify(gwPlayerLevelsMap));
          if (lvl > prev && auth.currentUser && isVerifiedGmailAccount(auth.currentUser) && fsDb && gwCloudConfig.firestoreEnabled) {
            setDoc(doc(fsDb, "registered_players", auth.currentUser.uid), {
              levels: { [gid]: gwPlayerLevelsMap[gid] },
              updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
          }
        }
        return;
      }
      if (event.data.gwType === "GW_SET_REQUIRED_PLAYERS") {
        const reqN = Math.max(1, Math.min(4, Math.round(Number(event.data.maxPlayers) || 2)));
        if (activeGameObj) {
          activeGameObj.maxPlayers = reqN;
          if (GameWiseMasterAI.activeRoster && GameWiseMasterAI.activeRoster.length > reqN) {
            GameWiseMasterAI.setActiveRoster(GameWiseMasterAI.activeRoster.slice(0, reqN));
          }
        }
        return;
      }
      if (event.data.gwType === "GW_AI_SCORE_TICK") {
        if (isBotMatch) {
          const oppEl = document.getElementById("customOppScore");
          if (oppEl) oppEl.innerText = Number(event.data.score) || 0;
        }
        return;
      }
      if (event.data.gwType === "GW_SCORE") {
        const sc = Number(event.data.score) || 0;
        const myScEl = document.getElementById("customMyScore");
        if (myScEl) myScEl.innerText = sc;
        if (!isBotMatch && currentGameStateRef) {
          const slotKey = /^p[1-4]$/.test(myRole) ? myRole : "p1";
          update(currentGameStateRef, { [`${slotKey}Score`]: sc }).catch(() => {});
        } else if (isBotMatch) {
          const oppEl = document.getElementById("customOppScore");
          if (oppEl) oppEl.innerText = Math.max(0, sc - Math.floor(Math.random() * 2));
        }
      } else if (event.data.gwType === "GW_PLAYER_TURN_COMPLETED") {
        // Explicit GW_TURN_CHANGE or native sendMove() handles turn shifts; do not blindly flip on single taps!
      } else if (event.data.gwType === "GW_TURN_BLOCKED") {
        // v101: iframe ne out-of-turn tap roka — player ko chhota visual hint do.
        if (!GameWiseMasterAI.isTurnBasedCategory(activeGameObj)) return;
        const guard = document.getElementById("customRemoteTurnGuard");
        const txt = document.getElementById("customRemoteTurnGuardText");
        if (txt && gwTurnStateCache) {
          const h = gwSlotOfState(gwTurnStateCache);
          const seat = GameWiseMasterAI.getRosterSlot(h);
          txt.innerText = `🔴 ${(seat && seat.name) || currentOpponentName || "Opponent"}'s Turn`;
        }
        if (guard) {
          guard.classList.remove("hidden");
          clearTimeout(window.__gwTurnBlockedHide);
          window.__gwTurnBlockedHide = setTimeout(() => guard.classList.add("hidden"), 1400);
        }
        return;
      } else if (event.data.gwType === "GW_MOVE") {
        if (!isBotMatch && currentRoomId) {
          // v101: sirf current turn holder ka move accept karo. Out-of-turn move na DB me
          // jaye, na turn advance kare (warna dono taraf turn/bad symbol ho jata tha).
          if (GameWiseMasterAI.isTurnBasedCategory(activeGameObj) && gwTurnStateCache) {
            const liveHolder = gwSlotOfState(gwTurnStateCache);
            if (liveHolder && !gwIsMyTurn(gwTurnStateCache, liveHolder)) {
              if (Date.now() - gwLastTurnBlockedToastAt > 1800) {
                gwLastTurnBlockedToastAt = Date.now();
                try { showToast("⏳ It's your opponent's turn."); } catch (e) {}
              }
              return;
            }
          }
          push(ref(db, `game_rooms/${currentRoomId}/moves`), {
            senderUid: currentUserUid,
            senderRole: myRole,
            payload: event.data.payload,
            ts: Date.now()
          }).catch(() => {});
          const isMirrorTap = Boolean(event.data.payload && event.data.payload.__gwMirrorTap);
          if (!isMirrorTap && GameWiseMasterAI.isTurnBasedCategory(activeGameObj) && typeof window.advanceDeviceTurnToNextPlayer === "function") {
            window.advanceDeviceTurnToNextPlayer(true);
          }
        }
      } else if (event.data.gwType === "GW_MATCH_RESULT") {
        // Guard: ignore accidental early events or duplicate/late results once a match result is already locked
        if (Date.now() - (window.__gwMatchEnteredAt || 0) < 2500) return;
        if (currentResultShownKey) return;
        const out = String(event.data.outcome || "").toLowerCase();
        if (out === "win") {
          handleMatchOutcomeTriggered(currentUserUid, playerName, false);
        } else if (out === "lose") {
          handleMatchOutcomeTriggered(currentOpponentUid || "opponent", currentOpponentName, false);
        } else if (out === "draw") {
          handleMatchOutcomeTriggered("", "", true);
        }
      } else if (event.data.gwType === "GW_GAME_FATAL_ERROR") {
        if (typeof window.gwShowOopsNotice === "function") {
          window.gwShowOopsNotice("This game could not be opened. Try again or go back home.", true);
        }
      }
    });

    // Friendly "Oops! Something went wrong 😥😓" Notice Controller
    let gwOopsWasGameError = false;
    window.gwShowOopsNotice = function(detailMsg, isGameError = false) {
      gwOopsWasGameError = Boolean(isGameError);
      const ov = document.getElementById("gwOopsErrorOverlay");
      const dt = document.getElementById("gwOopsErrorDetail");
      if (dt && detailMsg) dt.innerText = detailMsg;
      if (ov) ov.classList.remove("hidden");
    };
    window.gwDismissOopsAndHome = function() {
      const ov = document.getElementById("gwOopsErrorOverlay");
      if (ov) ov.classList.add("hidden");
      if (gwOopsWasGameError && typeof window.closeGameModal === "function") {
        window.closeGameModal();
      }
      if (typeof window.switchTab === "function") window.switchTab("arcade");
    };
    window.gwRetryFromOops = function() {
      const ov = document.getElementById("gwOopsErrorOverlay");
      if (ov) ov.classList.add("hidden");
      if (gwOopsWasGameError && activeGameObj && typeof loadSyncedPlayableGame === "function") {
        loadSyncedPlayableGame(activeGameObj, currentRoomId, currentOpponentName, isBotMatch);
      } else {
        window.location.reload();
      }
    };
    window.addEventListener("error", function(ev) {
      if (ev && ev.message && /ResizeObserver|Script error|Non-Error/i.test(String(ev.message))) return;
      if (!document.body.classList.contains("gw-app-ready")) {
        window.gwShowOopsNotice("GameWise could not finish loading. Check your connection and try again.", false);
      }
    });

    function clearAdSlot(containerId, fallbackLabel = "") {
      const el = document.getElementById(containerId);
      if (!el) return;
      el.innerHTML = fallbackLabel;
    }

    // Strict Sandboxed Iframe Ad Renderer: locks every banner strictly inside its 320x50 / 160x600 frame
    // so NO third-party ad script can EVER create a forced full-screen popup, overlay, or page redirect!
    function injectAdHTML(containerId, htmlStr) {
      const el = document.getElementById(containerId);
      if (!el) return;
      const cleanStr = (htmlStr || "").trim();
      if (!cleanStr) {
        el.innerHTML = "";
        return;
      }
      const isMobileSlot = containerId === "mobileAdSlot";
      const w = isMobileSlot ? 320 : 160;
      const h = isMobileSlot ? 50 : 600;
      el.innerHTML = "";
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
      frame.setAttribute("scrolling", "no");
      frame.setAttribute("frameborder", "0");
      frame.setAttribute("title", "Sponsored Banner");
      frame.style.width = w + "px";
      frame.style.maxWidth = "100%";
      frame.style.height = h + "px";
      frame.style.border = "0";
      frame.style.overflow = "hidden";
      frame.style.display = "block";
      frame.style.background = "transparent";
      frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${w}px;height:${h}px;overflow:hidden;background:transparent;display:flex;align-items:center;justify-content:center;}</style></head><body>${cleanStr}</body></html>`;
      el.appendChild(frame);
    }

    // Official built-in games removed per Owner request; only uploaded/approved games are shown
    const builtInGames = [];
    let approvedGamesLoaded = false;
    let allLiveGames = [];

    // Instant 0ms lightweight game-card cache (no heavy HTML code stored; live Firebase refreshes silently in background)
    function loadCachedGameCards() {
      try {
        const raw = safeGetStorage("gw_cached_game_cards_v1");
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    }
    function saveCachedGameCards(list) {
      try {
        const slim = (list || []).map(g => ({
          id: g.id,
          title: g.title || "Game",
          category: g.category || "Arcade",
          orientation: g.orientation || "auto",
          maxPlayers: g.maxPlayers || 2,
          author: g.author || "Developer",
          authorEmail: g.authorEmail || "",
          iconData: g.iconData || "",
          url: g.url || "",
          type: g.type || "custom",
          color: g.color || "from-fuchsia-600 to-purple-700",
          icon: g.icon || "🕹️",
          _fromCache: true
        }));
        safeSetStorage("gw_cached_game_cards_v1", JSON.stringify(slim));
      } catch (e) {}
    }

    function rebuildAllLiveGames() {
      const activeBuiltIns = builtInGames.filter(g => !disabledBuiltinMap[g.id]);
      allLiveGames = [...activeBuiltIns, ...communityGamesList];
      document.getElementById("adminStatLive").innerText = allLiveGames.length;
      renderGames();
      renderAdminAllGamesList();
      renderAdminPopularityAndBadges();
      updateDeveloperAndOwnerUI();
    }

    // ==================== HIGH-SCALE 1,000+ PLAYER PRESENCE ENGINE (ZERO-LAG DEBOUNCED) ====================
    const DEVICE_KEY_RE = /^GW-DEV-[A-Z0-9]{6,}$/;
    // v62: background tabs and mobile screens throttle timers to 60s+, so a 35s
    // window declared very-much-online players "stale" and removed them.
    const PRESENCE_STALE_MS = 75000;
    let presenceRenderTimer = null;
    let connectedListenerAttached = false;
    let anonSignInAttempted = false;

    function evaluatePresenceSnapshot(snap) {
      const now = Date.now();
      const activeRealUsers = [];
      const seenDevices = new Set();
      const seenUids = new Set();

      if (snap && snap.exists()) {
        snap.forEach(child => {
          const p = child.val();
          const key = child.key;

          // Strict Zero-Ghost Validation: ONLY valid per-device keys (GW-DEV-*) with matching deviceId & fresh heartbeat
          const isValidDeviceKey = DEVICE_KEY_RE.test(key);
          const isValidPayload = Boolean(p && typeof p === "object" && p.online === true && p.uid && p.deviceId === key);
          const lastPing = Number(p && p.ts) || 0;
          // v62.1: referee ke liye last-seen map (dead turn holder detect hota hai).
          if (p && p.uid) {
            const k = String(p.uid);
            gwPresenceSeen[k] = Math.max(Number(gwPresenceSeen[k]) || 0, lastPing);
          }
          const isFresh = (now - lastPing) <= PRESENCE_STALE_MS;

          // v62: a stale timestamp is NOT proof that a player left. Browsers throttle
          // timers in background tabs (60s+) and a VPN can delay a write by seconds,
          // so deleting these nodes kicked live players out of the online list and
          // out of matchmaking. Hide locally; only genuinely corrupt nodes are purged.
          if (!isFresh) return;
          if (!isValidDeviceKey || !isValidPayload) {
            if (key !== deviceId) {
              remove(ref(db, `presence/${key}`)).catch(() => {});
            }
            return;
          }

          if (seenDevices.has(key) || seenUids.has(p.uid)) return;
          seenDevices.add(key);
          seenUids.add(p.uid);

          const isSelfDevice = (key === deviceId || p.uid === currentUserUid);
          const cleanDispName = String(isSelfDevice ? playerName : (p.name || "Player")).slice(0, 20);
          GameWiseMasterAI.registerRealPlayer(p.uid, cleanDispName);
          activeRealUsers.push({
            uid: p.uid,
            deviceId: key,
            name: cleanDispName,
            roleBadge: p.roleBadge || "player",
            isVerifiedBadge: Boolean(p.isVerifiedBadge),
            avatarUrl: sanitizeSafeAvatarUrl(p.avatarUrl || ""),
            hideProfileFromStrangers: p.hideProfileFromStrangers === true,
            activeGameId: (!p.isAI && p.activeGameId) ? String(p.activeGameId) : "",
            lang: isSelfDevice ? currentLang : (p.lang || "en")
          });
        });
      }

      // Add current device ONLY if not already counted by deviceId OR uid (never double-count!)
      if (currentUserUid && !seenDevices.has(deviceId) && !seenUids.has(currentUserUid)) {
        seenDevices.add(deviceId);
        seenUids.add(currentUserUid);
        GameWiseMasterAI.registerRealPlayer(currentUserUid, playerName);
        activeRealUsers.unshift({
          uid: currentUserUid,
          deviceId: deviceId,
          name: playerName,
          activeGameId: gwMyActiveGameId || "",
          lang: currentLang
        });
      }
      GameWiseMasterAI.pruneOfflineRealPlayers(seenUids);

      latestOnlineList = activeRealUsers;
      const count = Math.max(1, activeRealUsers.length);
      if (typeof syncLiveGamePlayerCountsFromPresence === "function") {
        syncLiveGamePlayerCountsFromPresence(activeRealUsers);
      }
      const onlineCountEl = document.getElementById("onlineCountText");
      if (onlineCountEl) onlineCountEl.innerText = count;
      const adminOnlineEl = document.getElementById("adminStatOnline");
      if (adminOnlineEl) adminOnlineEl.innerText = count;

      // Debounce DOM rendering so 1,000+ concurrent devices never cause frame drops
      if (!presenceRenderTimer) {
                presenceRenderTimer = setTimeout(() => {
            presenceRenderTimer = null;
            // v68 FIX: this hard cap was 60. Once 60+ real devices were online the
            // list silently dropped the rest, so those players could never be found
            // or invited. Render everyone (presence is already debounced).
            renderOnlinePlayers(latestOnlineList.slice(0, 300));
          }, 300);
      }
    }

    onAuthStateChanged(auth, (user) => {
      // v62: session setup runs through one retrying wrapper. Previously a single
      // failed network call anywhere in this callback (Google profile read, a
      // missing DOM node, a VPN drop) aborted everything below it: no presence
      // write, no listeners, no matchmaking — the player stayed invisible forever.
      handleAuthSession(user).catch((err) => {
        console.warn("GameWise session setup failed, retrying:", err && (err.code || err.message));
        if (window.GameWiseNet && typeof window.GameWiseNet.forceReconnect === "function") {
          window.GameWiseNet.forceReconnect("auth-setup-failed");
        }
        const st = document.getElementById("dbConnectionStatus");
        if (st) {
          st.innerText = "● Reconnecting...";
          st.className = "text-[10px] text-amber-300 font-semibold";
        }
        setTimeout(() => {
          const u = auth.currentUser;
          if (u) handleAuthSession(u).catch(() => {});
        }, 4000);
      });
    });

    async function handleAuthSession(user) {
      // Wait for persisted session (e.g., Owner/Developer Gmail) before creating an anonymous session!
      if (!user) {
        if (!anonSignInAttempted) {
          anonSignInAttempted = true;
          const startAnonSession = () => signInAnonymously(auth).catch(err => {
            // v62: allow a retry. Before, one failed attempt disabled anon login
            // for the whole session, which is why a player stayed on "Connecting...".
            anonSignInAttempted = false;
            const statusEl = document.getElementById("dbConnectionStatus");
            if (statusEl) {
              statusEl.innerText = "● Reconnecting...";
              statusEl.className = "text-[10px] text-rose-400 font-semibold";
            }
            console.error(err);
          });
          // v69 FIX: multi-tab / slow-IndexedDB race. A second tab could see `null`
          // here and mint a brand-new anonymous UID, orphaning the player's friends,
          // chats and wallet. Wait for the persisted session to settle first.
          const hasSavedIdentity = Boolean(safeGetStorage("gw_last_uid"));
          const settled = (auth && typeof auth.authStateReady === "function")
            ? auth.authStateReady().catch(() => {})
            : Promise.resolve();
          Promise.resolve(settled)
            .then(() => new Promise(resolve => setTimeout(resolve, hasSavedIdentity ? 1200 : 0)))
            .then(() => {
              if (auth.currentUser) { anonSignInAttempted = false; return; }
              startAnonSession();
            })
            .catch(() => startAnonSession());
        }
        return;
      }

      anonSignInAttempted = false;
      const previousUid = currentUserUid;
      currentUserUid = user.uid;
      try { safeSetStorage("gw_last_uid", user.uid); } catch (e) {}

      // Immediately purge any legacy UID-keyed ghost presence nodes from older versions
      remove(ref(db, `presence/${user.uid}`)).catch(() => {});
      if (previousUid && previousUid !== currentUserUid) {
        remove(ref(db, `presence/${previousUid}`)).catch(() => {});
        clearDeveloperSessionEntry(previousUid).catch(() => {});
      }

      const statusEl = document.getElementById("dbConnectionStatus");
      if (statusEl) {
        // v62: never claim "Live Synced" before the socket is actually connected.
        statusEl.innerText = "● Connecting...";
        statusEl.className = "text-[10px] text-amber-300 font-semibold";
      }
      attachPendingGamesListener();
      bindUserFriendListeners(user.uid);
      if (typeof initPlayerCoinWallet === "function") initPlayerCoinWallet(user.uid);

      if (isVerifiedGmailAccount(user)) {
        await handleVerifiedGoogleUser(user, false);
      } else {
        if (previousUid) {
          clearDeveloperSessionEntry(previousUid).catch(() => {});
        }
        devGoogleProfile = null;
        isOwnerVerified = false;
        updateDeveloperAndOwnerUI();
        // v68 FIX: a guest's name was never persisted, so every reload minted a new
        // random "Player_xxx" while keeping the same uid — friends/chat/leaderboard
        // saw a renamed person. Remember it once, like the profile-rename path does.
        if (playerName) {
          safeSetStorage("gw_player_name", playerName);
          safeSetStorage("gw_guest_name_backup", playerName);
        }
        updateHeaderPlayerTagUI();
      }

      // STRICT 1-DEVICE = 1-ONLINE-PLAYER: Presence is keyed solely by persistent deviceId!
      const devicePresenceRef = ref(db, `presence/${deviceId}`);
      const writeMyPresence = () => {
        if (!currentUserUid || !deviceId) return;
        const myRoleBadge = isOwnerVerified ? "admin" : ((devGoogleProfile && devGoogleProfile.email) ? "dev" : "player");
        const myIsVerBadge = isOwnerVerified || Boolean(devGoogleProfile && devGoogleProfile.email && isEmailVerifiedDeveloper(devGoogleProfile.email));
        set(devicePresenceRef, {
          uid: currentUserUid,
          deviceId: deviceId,
          sessionId: tabSessionId,
          name: playerName,
          roleBadge: myRoleBadge,
          isVerifiedBadge: myIsVerBadge,
          avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
          hideProfileFromStrangers: Boolean(gwPrivacyHideProfileFromStrangers),
          lang: currentLang,
          activeGameId: gwMyActiveGameId || "",
          online: (typeof gwShowOnlineStatus !== "undefined" ? Boolean(gwShowOnlineStatus) : true),
          ts: Date.now()
        }).catch(() => {});
        if (auth.currentUser && isVerifiedGmailAccount(auth.currentUser)) {
          update(ref(db, `developers/${auth.currentUser.uid}`), { ts: Date.now(), activeSession: true }).catch(() => {});
        }
      };

      // Re-arm onDisconnect automatically on every Firebase reconnect so dropped connections never leave ghosts
      if (!connectedListenerAttached) {
        connectedListenerAttached = true;
        onValue(ref(db, ".info/connected"), (connSnap) => {
          const isUp = Boolean(connSnap && connSnap.val() === true);
          // v62: the header dot now tells the truth (Live / Reconnecting), and
          // presence is re-armed on EVERY reconnect, including VPN drops.
          const dot = document.getElementById("dbConnectionStatus");
          if (dot) {
            dot.innerText = isUp ? "● Live Synced" : "● Reconnecting...";
            dot.className = isUp
              ? "text-[10px] text-emerald-400 font-semibold"
              : "text-[10px] text-amber-300 font-semibold";
          }
          if (isUp && currentUserUid && deviceId) {
            onDisconnect(ref(db, `presence/${deviceId}`)).remove().catch(() => {});
            writeMyPresence();
          }
        }, () => {});
      }

      onDisconnect(devicePresenceRef).remove().catch(() => {});
      writeMyPresence();

      clearInterval(heartbeatInterval);
      heartbeatInterval = setInterval(writeMyPresence, 15000);

      clearInterval(ghostSweepInterval);
      ghostSweepInterval = setInterval(() => {
        const now = Date.now();
        // Sweep any stale or legacy ghost presence nodes proactively
        get(ref(db, "presence")).then((pSnap) => {
          if (!pSnap || !pSnap.exists()) return;
          pSnap.forEach(child => {
            const k = child.key;
            const v = child.val();
            if (k === deviceId) return;
            const invalidKey = !DEVICE_KEY_RE.test(k);
            const invalidData = !v || typeof v !== "object" || v.online !== true || v.deviceId !== k;
            // v62: staleness alone is not proof of a dead device (throttled timers),
            // so this sweep only removes corrupt/legacy nodes.
            if (invalidKey || invalidData) {
              remove(ref(db, `presence/${k}`)).catch(() => {});
            }
          });
        }).catch(() => {});

        if (!isOwnerVerified) return;
        get(ref(db, "developers")).then((dSnap) => {
          if (!dSnap || !dSnap.exists()) return;
          dSnap.forEach(child => {
            const val = child.val();
            const k = child.key;
            if (!val || !val.activeSession || (now - (Number(val.ts) || 0) > 70000)) {
              if (k !== currentUserUid || !devGoogleProfile) {
                remove(ref(db, `developers/${k}`)).catch(() => {});
              }
            }
          });
        }).catch(() => {});
      }, 20000);

      if (!listenersInitialized) {
        listenersInitialized = true;
        const cleanupOwnSession = () => {
          if (deviceId) {
            remove(ref(db, `presence/${deviceId}`)).catch(() => {});
          }
          if (currentUserUid) {
            remove(ref(db, `presence/${currentUserUid}`)).catch(() => {});
          }
          if (devGoogleProfile && devGoogleProfile.uid) {
            remove(ref(db, `developers/${devGoogleProfile.uid}`)).catch(() => {});
          }
        };
        window.addEventListener("pagehide", cleanupOwnSession);
        window.addEventListener("beforeunload", cleanupOwnSession);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible" && currentUserUid) {
            onDisconnect(ref(db, `presence/${deviceId}`)).remove().catch(() => {});
            writeMyPresence();
          } else if (document.visibilityState === "hidden" && currentUserUid && isIOSorMobile) {
            update(ref(db, `presence/${deviceId}`), { ts: Date.now() }).catch(() => {});
          }
        });
        initRealtimeListeners();
      }
    }

    let boundFriendsUid = null;
    let friendsListRef = null;
    let friendRequestsRef = null;
    function bindUserFriendListeners(uid) {
      if (!uid || boundFriendsUid === uid) return;
      boundFriendsUid = uid;
      if (friendsListRef) off(friendsListRef);
      if (friendRequestsRef) off(friendRequestsRef);

      const watchedFriendChatIds = new Set();
      friendsListRef = ref(db, `friends/${uid}`);
      onValue(friendsListRef, (snap) => {
        myFriendsMap = snap.exists() ? snap.val() : {};
        renderMyFriends();
        renderOnlinePlayers(latestOnlineList);
        // Watch each friend's private chat channel for incoming 60s game challenges (works even if game_challenges rule is restricted!)
        Object.values(myFriendsMap).forEach(fr => {
          if (!fr || !fr.uid) return;
          const cid = fr.chatId || [uid, fr.uid].sort().join("_");
          if (watchedFriendChatIds.has(cid)) return;
          watchedFriendChatIds.add(cid);
          onValue(query(ref(db, `private_chats/${cid}`), limitToLast(3)), (cSnap) => {
            if (!cSnap || !cSnap.exists()) return;
            const now = Date.now();
            cSnap.forEach(msgNode => {
              const msgVal = msgNode.val();
              const ch = msgVal && msgVal.challenge;
              // Real-time Private Message Notification (0 extra DB reads!)
              if (msgVal && !ch && msgVal.senderUid && msgVal.senderUid !== uid && Number(msgVal.ts || 0) > gwNotifBootTs) {
                const nKey = `msg_${cid}_${msgNode.key}`;
                if (!gwNotifiedEventKeys.has(nKey)) {
                  gwNotifiedEventKeys.add(nKey);
                  const threadEl = document.getElementById("chatsThreadScreen");
                  const isViewingThisChat = Boolean(threadEl && !threadEl.classList.contains("hidden") && activePrivateFriend && activePrivateFriend.uid === fr.uid && !document.hidden);
                  if (!isViewingThisChat) {
                    const senderNm = msgVal.senderName || fr.name || "Friend";
                    gwDispatchNotification({
                      type: "message",
                      title: `Message from ${senderNm}`,
                      body: String(msgVal.text || "Sent a message").slice(0, 80),
                      tag: `gw-msg-${fr.uid}`,
                      onTap: () => window.openPrivateChat(fr.uid, senderNm, cid)
                    });
                  }
                }
              }
              if (ch && ch.gwChallenge && ch.toUid === uid && ch.fromUid !== uid && Number(ch.expiresAt || 0) > now) {
                const already = incomingChallengesList.some(x => x.roomId === ch.roomId && x.fromUid === ch.fromUid);
                if (!already) {
                  incomingChallengesList = [...incomingChallengesList.filter(x => x.fromUid !== ch.fromUid), { ...ch, _viaChatKey: `${cid}/${msgNode.key}` }];
                  renderIncomingGameChallenges();
                  showToast(`⚔️ ${ch.fromName || "Friend"} challenged you to ${ch.gameTitle || "a game"}!`);
                  clearInterval(challengeTickTimer);
                  challengeTickTimer = setInterval(renderIncomingGameChallenges, 1000);
                }
              }
            });
          }, () => {});
        });
      }, (err) => console.warn("friends read:", err && err.code));

      friendRequestsRef = ref(db, `friend_requests/${uid}`);
      onValue(friendRequestsRef, (snap) => {
        const reqs = [];
        if (snap.exists()) {
          snap.forEach(child => {
            const val = child.val();
            if (val && typeof val === "object") {
              reqs.push({ fromUid: child.key, fromName: val.fromName || "Player", ts: val.ts || 0 });
            }
          });
        }
        const prevCount = Number(document.getElementById("friendReqBadge").innerText || "0");
        renderFriendRequests(reqs);
        if (reqs.length > prevCount && reqs.length > 0) {
          const latestReq = reqs[reqs.length - 1];
          const rKey = `freq_${latestReq.fromUid}_${latestReq.ts || reqs.length}`;
          if (!gwNotifiedEventKeys.has(rKey)) {
            gwNotifiedEventKeys.add(rKey);
            gwDispatchNotification({
              type: "request",
              title: "New Friend Request",
              body: `${latestReq.fromName || "A player"} sent you a friend request!`,
              tag: `gw-freq-${latestReq.fromUid}`,
              onTap: () => { window.switchTab("chats"); if (typeof window.openChatsRequestsScreen === "function") window.openChatsRequestsScreen(); }
            });
          }
        }
      }, (err) => console.warn("friend_requests read:", err && err.code));

      onValue(ref(db, `blocked_users/${uid}`), (snap) => {
        blockedUsersMap = snap.exists() ? snap.val() : {};
        renderMyFriends();
      }, () => {});

      onValue(ref(db, `game_challenges/${uid}`), (snap) => {
        const list = [];
        if (snap && snap.exists()) {
          snap.forEach(c => {
            const val = c.val();
            if (val && typeof val === "object") {
              list.push({ fromUid: c.key, ...val });
            }
          });
        }
        const prevLen = incomingChallengesList.length;
        incomingChallengesList = list;
        renderIncomingGameChallenges();
        if (list.length > prevLen && list.length > 0) {
          const newest = list[list.length - 1];
          const cKey = `ch_${newest.roomId || newest.fromUid}`;
          if (!gwNotifiedEventKeys.has(cKey)) {
            gwNotifiedEventKeys.add(cKey);
            const bidTxt = Number(newest.bidCoins || 0) > 0 ? ` • Bid ${Number(newest.bidCoins)} Coins` : "";
            gwDispatchNotification({
              type: "challenge",
              title: `${newest.fromName || "Player"} Challenged You!`,
              body: `${newest.gameTitle || "1v1 Game"}${bidTxt} (60s to Accept)`,
              tag: `gw-ch-${newest.fromUid}`,
              onTap: () => { if (typeof window.acceptGameChallenge === "function") window.acceptGameChallenge(newest.fromUid); }
            });
          }
        }
        clearInterval(challengeTickTimer);
        if (list.length) {
          challengeTickTimer = setInterval(renderIncomingGameChallenges, 1000);
        }
      }, (err) => {
        console.warn("game_challenges read error:", err && err.code);
      });

      onValue(ref(db, `banned_users/${uid}`), (snap) => {
        enforceLocalBanState(snap && snap.exists() ? snap.val() : null);
      }, () => {});
    }

    function initRealtimeListeners() {
      attachPendingGamesListener();
      onValue(ref(db, "presence"), (snap) => {
        evaluatePresenceSnapshot(snap);
      });

      bindUserFriendListeners(currentUserUid);

      onValue(ref(db, "disabled_builtin_games"), (snap) => {
        disabledBuiltinMap = snap.exists() ? snap.val() : {};
        rebuildAllLiveGames();
      }, () => {});

      onValue(ref(db, "approved_games"), (snap) => {
        approvedGamesLoaded = true;
        const community = [];
        if (snap.exists()) {
          snap.forEach(child => {
            community.push({ id: child.key, ...child.val(), type: "custom", color: "from-fuchsia-600 to-purple-700", icon: "🕹️" });
          });
        }
        communityGamesList = community;
        saveCachedGameCards(community);
        rebuildAllLiveGames();
        if (typeof window.__gwNotifyGamesReady === 'function') window.__gwNotifyGamesReady();
      }, () => {});

      // Active Logged-In Developers listener: strictly shows currently logged-in Gmail devs and removes on logout
      onValue(ref(db, "developers"), (snap) => {
        const devs = [];
        const now = Date.now();
        if (snap.exists()) {
          snap.forEach(child => {
            const val = child.val();
            const isActive = val && val.activeSession === true && val.email &&
              String(val.email).toLowerCase().endsWith("@gmail.com") &&
              (now - (Number(val.ts) || 0) <= 65000);
            if (isActive) {
              devs.push({ key: child.key, ...val });
            } else if (child.key !== currentUserUid) {
              remove(ref(db, `developers/${child.key}`)).catch(() => {});
            }
          });
        }
        registeredDevelopersList = devs;
        document.getElementById("adminStatDevs").innerText = devs.length;
        renderAdminDevelopersList();
      }, () => {});

      onValue(query(ref(db, "statuses"), limitToLast(20)), (snap) => {
        const items = [];
        const now = Date.now();
        if (snap.exists()) {
          snap.forEach(child => {
            const val = child.val();
            if (!val || !val.ts || (now - Number(val.ts) >= 86400000)) {
              remove(ref(db, `statuses/${child.key}`)).catch(() => {});
              return;
            }
            items.unshift(val);
          });
        }
        latestStatusList = items;
        renderStatuses(items);
      }, () => {});

      onValue(ref(db, "admin_settings/blockInternalResultPopups"), (snap) => {
        if (snap && snap.exists()) {
          blockInternalGameResultPopups = snap.val() !== false;
        } else {
          blockInternalGameResultPopups = true;
        }
        updateAdminPopupBlockerUI();
      }, () => {});

      window.gwOfflineAdUrl = "";
      window.gwOfflineAdDuration = 15;
      window.gwOfflineAdsEnabled = true;
      let gwOfflineAdTimer = null;

      function updateOfflineAdsToggleBtnUI() {
        const btn = document.getElementById("ownerOfflineAdsToggleBtn");
        if (!btn) return;
        btn.innerText = window.gwOfflineAdsEnabled ? "Offline Ads: ON" : "Offline Ads: OFF";
        btn.className = window.gwOfflineAdsEnabled
          ? "w-full bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-extrabold py-2 px-2 rounded-xl cursor-pointer"
          : "w-full bg-slate-800 border border-slate-700 text-slate-400 text-[11px] font-extrabold py-2 px-2 rounded-xl cursor-pointer";
      }

      window.toggleOwnerOfflineAdsFlag = function() {
        if (!isOwnerVerified) return;
        window.gwOfflineAdsEnabled = !window.gwOfflineAdsEnabled;
        updateOfflineAdsToggleBtnUI();
      };

      window.closeOfflineGameAdOverlay = function() {
        const btn = document.getElementById("gwOfflineAdCloseBtn");
        if (btn && btn.disabled) return;
        if (gwOfflineAdTimer) { clearInterval(gwOfflineAdTimer); gwOfflineAdTimer = null; }
        const wrap = document.getElementById("gwOfflineAdFrameWrap");
        if (wrap) wrap.innerHTML = "";
        const ov = document.getElementById("gwOfflineGameAdOverlay");
        if (ov) ov.classList.add("hidden");
      };

      window.showOfflineGameAdIfConfigured = function() {
        const rawAd = String(window.gwOfflineAdUrl || "").trim();
        if (!window.gwOfflineAdsEnabled || !rawAd) return;
        const ov = document.getElementById("gwOfflineGameAdOverlay");
        const wrap = document.getElementById("gwOfflineAdFrameWrap");
        const btn = document.getElementById("gwOfflineAdCloseBtn");
        if (!ov || !wrap || !btn) return;

        let secs = Math.min(30, Math.max(5, parseInt(window.gwOfflineAdDuration, 10) || 15));
        wrap.innerHTML = "";
        if (/^https?:\/\//i.test(rawAd) && rawAd.indexOf("<") === -1) {
          const fr = document.createElement("iframe");
          fr.src = rawAd;
          fr.sandbox = "allow-scripts allow-forms allow-popups";
          fr.className = "w-full h-full border-0 bg-black";
          wrap.appendChild(fr);
        } else {
          const fr = document.createElement("iframe");
          fr.sandbox = "allow-scripts allow-forms allow-popups";
          fr.className = "w-full h-full border-0 bg-black";
          fr.srcdoc = `<!DOCTYPE html><html><body style="margin:0;background:#000;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;">${rawAd}</body></html>`;
          wrap.appendChild(fr);
        }

        btn.disabled = true;
        btn.className = "px-3 py-1 rounded-full text-[11px] font-extrabold bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed";
        btn.innerText = `${secs}s...`;
        ov.classList.remove("hidden");

        if (gwOfflineAdTimer) clearInterval(gwOfflineAdTimer);
        gwOfflineAdTimer = setInterval(() => {
          secs--;
          if (secs > 0) {
            btn.innerText = `${secs}s...`;
          } else {
            clearInterval(gwOfflineAdTimer);
            gwOfflineAdTimer = null;
            btn.disabled = false;
            btn.className = "px-3 py-1 rounded-full text-[11px] font-extrabold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer";
            btn.innerText = "▶ Play Game";
          }
        }, 1000);
      };

      function applyOwnerAdsState(ads) {
        const safeAds = (ads && typeof ads === "object") ? ads : {};
        const dAd = (safeAds.desktopAd || "").trim();
        const mAd = (safeAds.mobileAd || "").trim();
        const rUrl = (safeAds.rewardedAdUrl || "").trim();
        const offAd = (safeAds.offlineAdUrl || "").trim();
        const offDur = Math.min(30, Math.max(5, parseInt(safeAds.offlineAdDuration, 10) || 15));
        const offOn = safeAds.offlineAdsEnabled !== false;

        window.gwOfflineAdUrl = offAd;
        window.gwOfflineAdDuration = offDur;
        window.gwOfflineAdsEnabled = offOn;

        const dIn = document.getElementById("ownerDesktopAdInput");
        const mIn = document.getElementById("ownerMobileAdInput");
        const rIn = document.getElementById("ownerRewardedAdUrlInput");
        const offIn = document.getElementById("ownerOfflineAdUrlInput");
        const offDurIn = document.getElementById("ownerOfflineAdDurationInput");
        if (dIn) dIn.value = dAd;
        if (mIn) mIn.value = mAd;
        if (rIn) rIn.value = rUrl;
        if (offIn) offIn.value = offAd;
        if (offDurIn) offDurIn.value = offDur;
        updateOfflineAdsToggleBtnUI();

        const leftAside = document.getElementById("leftEdgeAd");
        const rightAside = document.getElementById("rightEdgeAd");
        if (dAd) {
          injectAdHTML("leftAdSlot", dAd);
          injectAdHTML("rightAdSlot", dAd);
          if (leftAside) { leftAside.classList.remove("hidden"); leftAside.classList.add("hidden", "xl:flex"); }
          if (rightAside) { rightAside.classList.remove("hidden"); rightAside.classList.add("hidden", "xl:flex"); }
        } else {
          clearAdSlot("leftAdSlot", "");
          clearAdSlot("rightAdSlot", "");
          if (leftAside) { leftAside.classList.remove("xl:flex"); leftAside.classList.add("hidden"); }
          if (rightAside) { rightAside.classList.remove("xl:flex"); rightAside.classList.add("hidden"); }
        }

        // Bottom mobile banner ad removed (replaced by Fixed Bottom Floating Notch Nav Bar)

        gwOwnerRewardedAdUrl = rUrl;
        if (safeAds.dailyAdLimit && Number(safeAds.dailyAdLimit) >= 1) {
          gwDailyAdLimit = Math.min(50, Math.max(1, Number(safeAds.dailyAdLimit)));
          const dLimEl = document.getElementById("ownerDailyAdLimitInput");
          if (dLimEl) dLimEl.value = String(gwDailyAdLimit);
        }
        if (typeof updateCoinWalletUI === "function") updateCoinWalletUI();
        if (typeof updateRewardedAdAvailabilityUI === "function") updateRewardedAdAvailabilityUI();
      }

      onValue(ref(db, "owner_ads"), (snap) => {
        applyOwnerAdsState(snap.exists() ? snap.val() : {});
      }, () => {});

      onValue(query(ref(db, "reports"), limitToLast(100)), (snap) => {
        const repList = [];
        if (snap && snap.exists()) {
          snap.forEach(c => {
            const v = c.val();
            if (v && typeof v === "object") repList.unshift({ key: c.key, ...v });
          });
        }
        latestAdminReports = repList;
        renderAdminReportsAndBans();
      }, () => {});

      onValue(ref(db, "banned_users"), (snap) => {
        latestBannedUsersMap = (snap && snap.exists()) ? snap.val() : {};
        renderAdminReportsAndBans();
      }, () => {});

      onValue(ref(db, "verified_developers"), (snap) => {
        verifiedDevelopersMap = (snap && snap.exists()) ? snap.val() : {};
        updateDeveloperAndOwnerUI();
        renderGames();
        renderAdminPopularityAndBadges();
      }, () => {});

      onValue(ref(db, "game_plays"), (snap) => {
        gamePlaysMap = (snap && snap.exists()) ? snap.val() : {};
        renderAdminPopularityAndBadges();
      }, () => {});

      listenToLoungeChat();
    }

    // ==================== CORNER MENU & PASSWORDLESS OWNER ADMIN WINDOW ====================
    
    window.forceAppHardUpdate = async function() {
      const pill = document.getElementById("gwAppVersionPill");
      showToast("🔄 Updating GameWise to the latest version...");
      try {
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map(k => caches.delete(k)));
        }
        if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map(r => (r.update ? r.update().catch(() => {}) : null)));
          // Let a freshly installed worker take over right away instead of waiting
          // for every tab to close. Unregistering here is not used on purpose:
          // it leaves the page half-controlled and blocks the next install.
          const waiting = regs.map(r => r.waiting).filter(Boolean);
          waiting.forEach(w => w.postMessage({ type: "GW_SKIP_WAITING" }));
          if (navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: "GW_SKIP_WAITING" });
          }
        }
        if (pill) pill.textContent = "...";
      } catch (e) {}
      window.location.reload();
    };

    window.toggleCornerMenu = function() {
      const stage = document.getElementById("gwGooeyStage");
      const ico = document.getElementById("cornerMenuMainIcon");
      const panel = document.getElementById("cornerMenuDropdown");
      if (!stage) return;
      const opening = !stage.classList.contains("is-open");
      stage.classList.toggle("is-open", opening);
      if (ico) ico.innerText = opening ? "close" : "menu";
      if (panel) panel.classList.toggle("hidden", !opening);
    };
    window.toggleGooeySettingsPanel = function(ev) {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
      const panel = document.getElementById("cornerMenuDropdown");
      if (panel) panel.classList.toggle("hidden");
    };
    window.closeCornerMenu = function() {
      const stage = document.getElementById("gwGooeyStage");
      const ico = document.getElementById("cornerMenuMainIcon");
      const panel = document.getElementById("cornerMenuDropdown");
      if (stage) stage.classList.remove("is-open");
      if (ico) ico.innerText = "menu";
      if (panel) panel.classList.add("hidden");
    };
    document.addEventListener("click", (e) => {
      const root = document.getElementById("gwGooeyMenuRoot");
      const panel = document.getElementById("cornerMenuDropdown");
      if (root && !root.contains(e.target) && (!panel || !panel.contains(e.target))) {
        window.closeCornerMenu();
      }
    });

    window.openAdminWindowModal = function() {
      if (isOwnerVerified) {
        document.getElementById("adminFullScreenWindow").classList.remove("hidden");
        return;
      }
      if (devGoogleProfile && devGoogleProfile.email && devGoogleProfile.email !== OWNER_EMAIL) {
        showToast("⛔ Access Denied: Owner Gmail account required.");
        return;
      }
      document.getElementById("ownerAuthModal").classList.remove("hidden");
    };

    window.closeOwnerAuthModal = function() {
      document.getElementById("ownerAuthModal").classList.add("hidden");
    };

    let blockInternalGameResultPopups = true;

    function updateAdminPopupBlockerUI() {
      const btn = document.getElementById("adminPopupBlockerToggleBtn");
      if (!btn) return;
      if (blockInternalGameResultPopups) {
        btn.innerText = "✅ Blocker Active (ON)";
        btn.className = "shrink-0 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold px-4 py-2.5 rounded-xl shadow transition cursor-pointer";
      } else {
        btn.innerText = "⏸️ Blocker Paused (OFF)";
        btn.className = "shrink-0 bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs font-extrabold px-4 py-2.5 rounded-xl shadow transition cursor-pointer";
      }
    }

    window.toggleAdminPopupBlocker = async function() {
      if (!isOwnerVerified) return;
      blockInternalGameResultPopups = !blockInternalGameResultPopups;
      updateAdminPopupBlockerUI();
      await set(ref(db, "admin_settings/blockInternalResultPopups"), blockInternalGameResultPopups).catch(() => {});
      showToast(blockInternalGameResultPopups ? "🚫 Game internal Win/Lose/Draw popups BLOCKED!" : "⏸️ Game internal popup blocker paused.");
    };

    window.switchAdminSection = function(secKey) {
      const sections = ["pending", "games", "devs", "reports", "blocker", "ads"];
      const activeKey = sections.includes(secKey) ? secKey : "pending";
      sections.forEach(k => {
        const panel = document.getElementById(`admin-sec-${k}`);
        const tab = document.getElementById(`admin-tab-${k}`);
        if (panel) panel.classList.toggle("hidden", k !== activeKey);
        if (tab) {
          tab.className = k === activeKey
            ? "px-3 py-2 rounded-xl text-xs font-extrabold bg-indigo-600 text-white shrink-0 transition cursor-pointer"
            : "px-3 py-2 rounded-xl text-xs font-bold bg-slate-800/90 text-slate-300 hover:text-white shrink-0 transition cursor-pointer";
        }
      });
    };

    window.closeAdminWindow = function() {
      document.getElementById("adminFullScreenWindow").classList.add("hidden");
    };

    window.saveOwnerAdsToFirebase = function() {
      if (!isOwnerVerified) return;
      const desktopAd = document.getElementById("ownerDesktopAdInput").value.trim();
      const mobileAd = document.getElementById("ownerMobileAdInput").value.trim();
      const rUrlEl = document.getElementById("ownerRewardedAdUrlInput");
      const dLimEl = document.getElementById("ownerDailyAdLimitInput");
      const offUrlEl = document.getElementById("ownerOfflineAdUrlInput");
      const offDurEl = document.getElementById("ownerOfflineAdDurationInput");
      const rewardedAdUrl = rUrlEl ? rUrlEl.value.trim() : "";
      const dailyAdLimit = dLimEl ? Math.min(50, Math.max(1, parseInt(dLimEl.value, 10) || 10)) : 10;
      const offlineAdUrl = offUrlEl ? offUrlEl.value.trim() : "";
      const offlineAdDuration = offDurEl ? Math.min(30, Math.max(5, parseInt(offDurEl.value, 10) || 15)) : 15;
      const offlineAdsEnabled = Boolean(window.gwOfflineAdsEnabled);
      const payload = {
        desktopAd, mobileAd, rewardedAdUrl, dailyAdLimit,
        offlineAdUrl, offlineAdDuration, offlineAdsEnabled,
        updatedAt: Date.now()
      };
      set(ref(db, "owner_ads"), payload).catch(() => {});
      applyOwnerAdsState(payload);
      showToast("✅ Ads saved & published safely!");
    };

    window.revokeAllOwnerAds = async function() {
      if (!isOwnerVerified) return;
      const payload = {
        desktopAd: "",
        mobileAd: "",
        rewardedAdUrl: "",
        offlineAdUrl: "",
        offlineAdDuration: 15,
        offlineAdsEnabled: false,
        dailyAdLimit: gwDailyAdLimit || 10,
        revokedAt: Date.now(),
        updatedAt: Date.now()
      };
      try {
        await set(ref(db, "owner_ads"), payload);
      } catch (e) {}
      applyOwnerAdsState(payload);
      showToast("🗑️ Saare ads turant revoke & remove kar diye gaye hain!");
    };

    function renderApprovalQueue(list) {
      const box = document.getElementById("approvalQueueList");
      document.getElementById("pendingCount").innerText = `${list.length} Pending`;
      if (!list.length) {
        box.innerHTML = `<p class="text-xs text-slate-500">No pending games right now.</p>`;
        return;
      }
      box.innerHTML = list.map(g => {
        const iconThumb = g.iconData
          ? `<img src="${escapeHTML(g.iconData)}" alt="Icon" class="w-11 h-11 rounded-xl object-contain bg-slate-950 p-0.5 border border-slate-700 shrink-0" />`
          : `<div class="w-11 h-11 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-xl shrink-0"><span class="gw-ico text-lg text-slate-400" aria-hidden="true">sports_esports</span></div>`;
        return `
        <div class="bg-slate-900/85 border border-slate-800 rounded-xl p-3.5 flex flex-col gap-3">
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              ${iconThumb}
              <div class="space-y-0.5 min-w-0">
                <h4 class="text-xs sm:text-sm font-extrabold text-white truncate">${escapeHTML(g.title)} <span class="text-slate-400 font-semibold">(${escapeHTML(g.category)})</span></h4>
                <p class="text-[11px] text-slate-300 truncate">Gmail Name: <strong class="text-amber-300">${escapeHTML(g.author)}</strong></p>
                <p class="text-[11px] text-sky-300 truncate">Gmail ID: <span>${escapeHTML(g.authorEmail || "Verified Gmail")}</span> • <span class="text-emerald-400 font-bold">🔌 SDK v3.5 Auto-AI Ready</span></p>
              </div>
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5 no-select">
            <button type="button" onclick="openAdminGamePreview('${escapeHTML(g.key)}', true)" class="bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">🎮 Preview</button>
            <button type="button" onclick="approvePendingGame('${escapeHTML(g.key)}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">✅ Approve</button>
            <button type="button" onclick="rejectPendingPart('${escapeHTML(g.key)}', 'icon')" class="bg-amber-600/90 hover:bg-amber-500 text-slate-950 text-xs font-extrabold px-2.5 py-1.5 rounded-lg cursor-pointer">🖼️ Reject Icon</button>
            <button type="button" onclick="rejectPendingPart('${escapeHTML(g.key)}', 'game')" class="bg-rose-600/90 hover:bg-rose-600 text-white text-xs font-extrabold px-2.5 py-1.5 rounded-lg cursor-pointer">Reject game</button>
            <button type="button" onclick="rejectPendingPart('${escapeHTML(g.key)}', 'both')" class="bg-rose-900/90 hover:bg-rose-800 text-rose-200 border border-rose-500/30 text-xs font-bold px-2.5 py-1.5 rounded-lg cursor-pointer">⛔ Reject Both</button>
          </div>
        </div>
      `;
      }).join("");
    }

    function renderAdminAllGamesList() {
      const box = document.getElementById("adminAllGamesList");
      const badge = document.getElementById("allGamesAdminBadge");
      if (!box) return;

      const activeBuiltInsCount = builtInGames.filter(g => !disabledBuiltinMap[g.id]).length;
      const totalActive = activeBuiltInsCount + communityGamesList.length;
      if (badge) badge.innerText = `${totalActive} Active`;

      const builtInRows = builtInGames.map(g => {
        const isDisabled = Boolean(disabledBuiltinMap[g.id]);
        return `
          <div class="bg-slate-900/80 border ${isDisabled ? 'border-rose-500/30 opacity-65' : 'border-slate-800'} rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-base">${g.icon}</span>
                <h4 class="text-xs font-bold text-white">${escapeHTML(g.title)}</h4>
                <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${isDisabled ? 'bg-rose-500/20 text-rose-300' : 'bg-indigo-500/20 text-indigo-300'}">
                  ${isDisabled ? 'Hidden from App' : 'Official Built-In'}
                </span>
              </div>
              <p class="text-[11px] text-slate-400 mt-0.5">${escapeHTML(g.category)} • By ${escapeHTML(g.author)}</p>
            </div>
            <div class="flex gap-1.5 no-select">
              ${isDisabled
                ? `<button type="button" onclick="toggleBuiltinGameState('${escapeHTML(g.id)}', false)" class="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">♻️ Restore Game</button>`
                : `<button type="button" onclick="toggleBuiltinGameState('${escapeHTML(g.id)}', true)" class="bg-rose-600/80 hover:bg-rose-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">🗑️ Remove from App</button>`
              }
            </div>
          </div>
        `;
      }).join("");

      const communityRows = communityGamesList.map(g => `
        <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            ${g.iconData
              ? `<img src="${escapeHTML(g.iconData)}" alt="${escapeHTML(g.title)}" class="w-10 h-10 rounded-lg object-contain bg-slate-950 p-0.5 border border-slate-700 shrink-0" />`
              : `<div class="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-lg shrink-0"><span class="gw-ico text-lg text-slate-400" aria-hidden="true">sports_esports</span></div>`
            }
            <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h4 class="text-xs font-bold text-white truncate">${escapeHTML(g.title)}</h4>
              <span class="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-500/20 text-emerald-300">Live Community</span>
            </div>
            <p class="text-[11px] text-slate-400 mt-0.5 truncate">${escapeHTML(g.category)} • By ${isAdminGameRecord(g) ? '<strong class="text-amber-300">Admin Verified</strong>' : `@${escapeHTML(g.author)}`} (${escapeHTML(g.authorEmail || "Verified")})</p>
            </div>
          </div>
          <div class="flex gap-1.5 no-select">
            <button type="button" onclick="openAdminGamePreview('${escapeHTML(g.id)}', false)" class="bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">🎮 Preview</button>
            <button type="button" onclick="removePublishedGame('${escapeHTML(g.id)}')" class="bg-rose-600/80 hover:bg-rose-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">🗑️ Remove</button>
          </div>
        </div>
      `).join("");

      box.innerHTML = (builtInRows + communityRows) || `<p class="text-xs text-slate-500">No active games live yet.</p>`;
    }

    function renderAdminDevelopersList() {
      const box = document.getElementById("adminDevelopersList");
      const badge = document.getElementById("devDirectoryBadge");
      if (!box) return;
      if (badge) badge.innerText = `${registeredDevelopersList.length} Active`;

      if (!registeredDevelopersList.length) {
        box.innerHTML = `<p class="text-xs text-slate-500">No active Gmail developer sessions right now.</p>`;
        return;
      }

      box.innerHTML = registeredDevelopersList.map(d => {
        const gameCount = communityGamesList.filter(g => g.authorEmail === d.email).length
                        + pendingGamesList.filter(g => g.authorEmail === d.email).length;
        return `
          <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <h4 class="text-xs font-bold text-white truncate">👨‍💻 ${escapeHTML(d.name || "Developer")}</h4>
              <p class="text-[11px] text-sky-300 truncate">${escapeHTML(d.email)}</p>
            </div>
            <span class="text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-2.5 py-1 rounded-lg shrink-0">
              ${gameCount} Games
            </span>
          </div>
        `;
      }).join("");
    }

    function renderAdminPopularityAndBadges() {
      const listEl = document.getElementById("adminDeveloperPopularityList");
      const sugEl = document.getElementById("adminPopularitySuggestionBox");
      const cntEl = document.getElementById("adminVerifiedDevsCount");
      if (!listEl) return;

      // Aggregate plays per developer across all live community games
      const devMap = {};
      communityGamesList.forEach(g => {
        const email = String(g.authorEmail || "").trim().toLowerCase();
        if (!email || email === OWNER_EMAIL || !email.endsWith("@gmail.com")) return;
        if (!devMap[email]) {
          devMap[email] = { email, name: g.author || email.split("@")[0], games: 0, plays: 0, topGame: g.title, topGamePlays: -1 };
        }
        const gPlays = Number(gamePlaysMap[g.id]) || 0;
        devMap[email].games += 1;
        devMap[email].plays += gPlays;
        if (gPlays > devMap[email].topGamePlays) {
          devMap[email].topGamePlays = gPlays;
          devMap[email].topGame = g.title;
        }
      });

      // Also include any currently logged-in non-owner Gmail devs
      registeredDevelopersList.forEach(d => {
        const email = String(d.email || "").trim().toLowerCase();
        if (!email || email === OWNER_EMAIL || !email.endsWith("@gmail.com")) return;
        if (!devMap[email]) {
          devMap[email] = { email, name: d.name || email.split("@")[0], games: 0, plays: 0, topGame: "-", topGamePlays: 0 };
        }
      });

      const ranked = Object.values(devMap).sort((a, b) => (b.plays - a.plays) || (b.games - a.games));
      const verifiedCount = ranked.filter(d => isEmailVerifiedDeveloper(d.email)).length;
      if (cntEl) cntEl.innerText = `${verifiedCount} Verified`;

      // Show automatic Popularity Suggestion for the most-played unverified developer!
      const topSuggestion = ranked.find(d => !isEmailVerifiedDeveloper(d.email) && (d.plays >= 1 || d.games >= 1));
      if (sugEl) {
        if (topSuggestion) {
          sugEl.classList.remove("hidden");
          sugEl.innerHTML = `
            <div class="min-w-0">
              <p class="text-xs font-extrabold text-amber-300">⭐ Popularity Suggestion: Verify ${escapeHTML(topSuggestion.name)}</p>
              <p class="text-[11px] text-slate-200 truncate">Most Played: <strong>${escapeHTML(topSuggestion.topGame)}</strong> • ${topSuggestion.plays} total plays (${topSuggestion.games} live games)</p>
            </div>
            <button type="button" onclick="adminToggleDeveloperVerifiedBadge('${escapeHTML(topSuggestion.email)}', '${escapeHTML(topSuggestion.name)}', true)" class="shrink-0 bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-extrabold px-3.5 py-2 rounded-xl shadow transition cursor-pointer">
              ✓ Grant Verified Badge
            </button>
          `;
        } else {
          sugEl.classList.add("hidden");
        }
      }

      if (!ranked.length) {
        listEl.innerHTML = `<p class="text-xs text-slate-500">No external developers with live games yet.</p>`;
        return;
      }

      listEl.innerHTML = ranked.map((d, idx) => {
        const isVer = isEmailVerifiedDeveloper(d.email);
        return `
          <div class="bg-slate-900/85 border ${isVer ? 'border-sky-500/40' : 'border-slate-800'} rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-[10px] font-extrabold text-amber-300">#${idx + 1}</span>
                <h4 class="text-xs font-extrabold text-white truncate">${escapeHTML(d.name)}</h4>
                ${getPublicRoleBadgeHtml(d.email, "dev", isVer, false)}
              </div>
              <p class="text-[11px] text-slate-400 truncate mt-0.5">${escapeHTML(d.email)} • <strong class="text-emerald-400">${d.plays} plays</strong> • ${d.games} games</p>
            </div>
            <div class="shrink-0 no-select">
              ${isVer
                ? `<button type="button" onclick="adminToggleDeveloperVerifiedBadge('${escapeHTML(d.email)}', '${escapeHTML(d.name)}', false)" class="bg-rose-600/80 hover:bg-rose-600 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">✕ Revoke Badge</button>`
                : `<button type="button" onclick="adminToggleDeveloperVerifiedBadge('${escapeHTML(d.email)}', '${escapeHTML(d.name)}', true)" class="bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer">✓ Grant Verified</button>`
              }
            </div>
          </div>
        `;
      }).join("");
    }

    window.adminToggleDeveloperVerifiedBadge = async function(emailStr, devName, shouldVerify) {
      if (!isOwnerVerified || !emailStr) return;
      const key = emailToFirebaseKey(emailStr);
      if (shouldVerify) {
        await set(ref(db, `verified_developers/${key}`), {
          email: String(emailStr).trim().toLowerCase(),
          name: devName || "Developer",
          verified: true,
          grantedAt: Date.now()
        }).catch(() => {});
        showToast(`✅ Verified Badge granted to ${devName || emailStr}!`);
      } else {
        await remove(ref(db, `verified_developers/${key}`)).catch(() => {});
        showToast(`✕ Verified Badge revoked from ${devName || emailStr}.`);
      }
    };

    window.toggleBuiltinGameState = async function(gameId, shouldDisable) {
      if (!isOwnerVerified) return;
      if (shouldDisable) {
        await set(ref(db, `disabled_builtin_games/${gameId}`), true);
        showToast("🗑️ Game hidden from Arcade.");
      } else {
        await remove(ref(db, `disabled_builtin_games/${gameId}`));
        showToast("♻️ Game restored to Arcade!");
      }
    };

    const processedPendingKeys = new Set();

    function removePendingItemInstantlyUI(key) {
      processedPendingKeys.add(key);
      pendingGamesList = pendingGamesList.filter(item => item.key !== key);
      const pendingStatEl = document.getElementById("adminStatPending");
      if (pendingStatEl) pendingStatEl.innerText = pendingGamesList.length;
      renderApprovalQueue(pendingGamesList);
      refreshDeveloperProfileWindow();
      updateDeveloperAndOwnerUI();
    }

    window.approvePendingGame = async function(key) {
      if (!isOwnerVerified || !key) return;
      const cached = pendingGamesList.find(item => item.key === key);
      // 1. Remove from Pending UI INSTANTLY (0ms) so it never stays stuck!
      removePendingItemInstantlyUI(key);

      try {
        let val = cached ? { ...cached } : null;
        if (val) delete val.key;
        if (!val) {
          const snap = await get(ref(db, `pending_games/${key}`));
          if (snap.exists()) val = snap.val();
        }
        if (!val) return;
        if (!val.authorEmail || !String(val.authorEmail).toLowerCase().endsWith("@gmail.com")) {
          showToast("⚠️ Unverified submission blocked from publishing.");
          return;
        }
        const finalAuthor = String(val.authorEmail).trim().toLowerCase() === OWNER_EMAIL ? "Admin Verified" : val.author;
        await Promise.all([
          push(ref(db, "approved_games"), { ...val, author: finalAuthor, autoOptimized: true }),
          remove(ref(db, `pending_games/${key}`))
        ]);
        showToast("✅ Game Approved & Published Live!");
      } catch (err) {
        console.error("approvePendingGame error:", err);
        processedPendingKeys.delete(key);
        showToast("⚠️ Could not approve right now. Please try again.");
      }
    };

    window.rejectPendingPart = async function(key, rejectType = "both") {
      if (!isOwnerVerified || !key) return;
      const cached = pendingGamesList.find(item => item.key === key);
      // 1. Remove from Pending UI INSTANTLY (0ms) so it never stays stuck!
      removePendingItemInstantlyUI(key);

      try {
        let val = cached ? { ...cached } : null;
        if (val) delete val.key;
        if (!val) {
          const snap = await get(ref(db, `pending_games/${key}`));
          if (snap.exists()) val = snap.val();
        }
        if (!val) return;

        const iconRejected = rejectType === "icon" || rejectType === "both";
        const gameRejected = rejectType === "game" || rejectType === "both";

        let feedbackMsg = "Both the icon and the game need work. Fix both and submit again.";
        if (rejectType === "icon") {
          feedbackMsg = "The icon was not accepted. Open your profile and replace only the icon.";
        } else if (rejectType === "game") {
          feedbackMsg = "The game needs work (check the code, URL or gameplay). Fix it and submit again.";
        }

        await Promise.all([
          set(ref(db, `rejected_games/${key}`), {
            ...val,
            rejectType,
            iconRejected,
            gameRejected,
            adminFeedback: feedbackMsg,
            rejectedAt: Date.now()
          }),
          remove(ref(db, `pending_games/${key}`))
        ]);

        if (rejectType === "icon") {
          showToast("Icon rejected and removed from pending.");
        } else if (rejectType === "game") {
          showToast("Game rejected and removed from pending.");
        } else {
          showToast("Icon and game rejected and removed from pending.");
        }
      } catch (err) {
        console.error("rejectPendingPart error:", err);
        processedPendingKeys.delete(key);
        showToast("⚠️ Could not reject right now. Please try again.");
      }
    };

    window.rejectPendingGame = async function(key) {
      await window.rejectPendingPart(key, "both");
    };

    window.removePublishedGame = async function(id) {
      if (!isOwnerVerified) return;
      await remove(ref(db, `approved_games/${id}`));
      showToast("🗑️ Game removed from App.");
    };

    // ==================== NAVIGATION & PROFILE ====================
    window.switchTab = function(tab) {
      ["arcade", "friends", "chats", "lounge", "studio"].forEach(t => {
        const viewEl = document.getElementById(`view-${t}`);
        if (viewEl) viewEl.classList.add("hidden");
        const btn = document.getElementById(`tab-${t}`);
        if (btn) {
          btn.classList.remove("gw-float-active", "bg-indigo-600", "text-white", "shadow");
        }
      });
      const targetView = document.getElementById(`view-${tab}`);
      if (targetView) targetView.classList.remove("hidden");
      const activeBtn = document.getElementById(`tab-${tab}`);
      if (activeBtn) {
        activeBtn.classList.add("gw-float-active");
      }
      if (tab !== "chats" && typeof setChatViewportLock === "function") {
        setChatViewportLock(false);
        const th = document.getElementById("chatsThreadScreen");
        if (th) th.classList.add("hidden");
      }
      if (tab === "chats" && typeof renderChatsInbox === "function") {
        renderChatsInbox();
      }
    };

    window.openNameEditModal = function() {
      document.getElementById("playerNameInput").value = playerName;
      const badgeEl = document.getElementById("playerModalRoleBadge");
      const guestBox = document.getElementById("playerGuestLoginBox");
      const regBox = document.getElementById("playerRegisteredInfoBox");
      const emailEl = document.getElementById("playerRegisteredEmailText");
      if (registeredPlayerProfile && registeredPlayerProfile.email) {
        if (badgeEl) { badgeEl.innerText = "✅ Official Registered Player"; badgeEl.className = "text-[10px] font-extrabold text-emerald-400"; }
        if (guestBox) guestBox.classList.add("hidden");
        if (regBox) regBox.classList.remove("hidden");
        if (emailEl) emailEl.innerText = registeredPlayerProfile.email;
      } else {
        if (badgeEl) { badgeEl.innerText = "Guest Player (Random)"; badgeEl.className = "text-[10px] font-bold text-slate-400"; }
        if (guestBox) guestBox.classList.remove("hidden");
        if (regBox) regBox.classList.add("hidden");
      }
      const bioIn = document.getElementById("playerBioInput");
      if (bioIn) bioIn.value = gwPlayerBio || "";
      const cEl = document.getElementById("profileModalCoins");
      if (cEl) cEl.innerText = String(gwPlayerCoins || 0);
      const sEl = document.getElementById("profileModalStreak");
      if (sEl && typeof loadDailyPlayStreak === "function") sEl.innerText = String(Math.max(1, loadDailyPlayStreak().streak || 1));
      renderProfileAvatarIntoEl(document.getElementById("playerProfileAvatarPreview"), gwPlayerAvatarUrl, playerName);
      updatePrivacyControlsUI();
      document.getElementById("playerNameModal").classList.remove("hidden");
    };

    window.closeNameEditModal = function() {
      document.getElementById("playerNameModal").classList.add("hidden");
    };

    window.submitPlayerNameForm = function(e) {
      e.preventDefault();
      const name = document.getElementById("playerNameInput").value.trim();
      const rawBio = (document.getElementById("playerBioInput")?.value || "").trim().slice(0, 60);
      if (rawBio) {
        const bioMod = (window.GameWiseModeration && typeof window.GameWiseModeration.checkAndCensor === "function")
          ? window.GameWiseModeration.checkAndCensor(rawBio)
          : { censoredText: rawBio };
        gwPlayerBio = bioMod.censoredText;
      } else {
        gwPlayerBio = "";
      }
      safeSetStorage("gw_player_bio_v1", gwPlayerBio);
      if (currentUserUid && fsDb && gwCloudConfig.firestoreEnabled) {
        setDoc(doc(fsDb, "registered_players", currentUserUid), {
          uid: currentUserUid,
          name: name ? name.slice(0, 16) : playerName,
          bio: gwPlayerBio,
          avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
          updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
      }
      if (name) {
        playerName = name.slice(0, 16);
        if (registeredPlayerProfile && registeredPlayerProfile.uid) {
          registeredPlayerProfile.name = playerName;
          safeSetStorage(`gw_reg_player_name_${registeredPlayerProfile.uid}`, playerName);
          update(ref(db, `registered_players/${registeredPlayerProfile.uid}`), { name: playerName, updatedAt: Date.now() }).catch(() => {});
        }
        safeSetStorage("gw_player_name", playerName);
        safeSetStorage("gw_guest_name_backup", playerName);
        updateHeaderPlayerTagUI();
        if (currentUserUid && deviceId) {
          update(ref(db, `presence/${deviceId}`), { name: playerName, ts: Date.now() }).catch(() => {});
        }
        showToast(`Name updated to ${playerName}`);
      }
      closeNameEditModal();
    };

    // ==================== FRIEND REQUEST & 1-ON-1 PRIVATE CHAT SYSTEM ====================
    window.sendFriendRequest = async function(targetUid, targetName) {
      const myUid = (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      if (!myUid) {
        showToast("⏳ Connecting... Please try again in a second.");
        return false;
      }
      if (!targetUid || targetUid === myUid || targetUid === "bot_uid") {
        showToast("⚠️ Cannot send friend request to this player.");
        return false;
      }
      if (myFriendsMap[targetUid]) {
        showToast(`${targetName} is already in your friends list!`);
        return false;
      }
      try {
        await set(ref(db, `friend_requests/${targetUid}/${myUid}`), {
          fromUid: myUid,
          fromName: playerName,
          ts: Date.now()
        });
        showToast(`✅ Friend request sent to ${targetName}!`);
        return true;
      } catch (err) {
        console.error("Friend request write failed:", err);
        showToast("⚠️ Could not send friend request right now.");
        return false;
      }
    };

    window.sendFriendReqFromMatch = async function() {
      if (isBotMatch) return;
      let targetUid = currentOpponentUid;
      let targetName = currentOpponentName;
      if ((!targetUid || targetUid === currentUserUid) && currentRoomId) {
        const snap = await get(ref(db, `game_rooms/${currentRoomId}`)).catch(() => null);
        if (snap && snap.exists()) {
          const rd = snap.val();
          targetUid = rd.player1Uid === currentUserUid ? rd.player2Uid : rd.player1Uid;
          targetName = (rd.player1Uid === currentUserUid ? rd.player2 : rd.player1) || targetName;
          currentOpponentUid = targetUid;
          currentOpponentName = targetName;
        }
      }
      if (!targetUid) {
        showToast("⚠️ Opponent still connecting...");
        return;
      }
      const ok = await sendFriendRequest(targetUid, targetName);
      if (ok) {
        const btn = document.getElementById("roomAddFriendBtn");
        btn.innerText = "✓ Sent";
        btn.disabled = true;
      }
    };

    window.acceptFriendRequest = async function(fromUid, fromName) {
      if (!currentUserUid) return;
      const chatId = [currentUserUid, fromUid].sort().join("_");
      const nowTs = Date.now();
      // v67 FIX: do not let one denied write (old rules / offline peer) abort the whole accept
      try {
        await set(ref(db, `friends/${currentUserUid}/${fromUid}`), {
          uid: fromUid,
          name: fromName,
          chatId,
          since: nowTs
        });
      } catch (e) { console.warn("friends self write:", e && e.code); }
      try {
        await set(ref(db, `friends/${fromUid}/${currentUserUid}`), {
          uid: currentUserUid,
          name: playerName,
          chatId,
          since: nowTs
        });
      } catch (e) { console.warn("friends peer write:", e && e.code); }
      try { await remove(ref(db, `friend_requests/${currentUserUid}/${fromUid}`)); } catch (e) { console.warn("friend request remove:", e && e.code); }
      openPrivateChat(fromUid, fromName, chatId);
      showToast(`🤝 You and ${fromName} are now friends!`);
    };

    window.rejectFriendRequest = async function(fromUid) {
      if (!currentUserUid) return;
      await remove(ref(db, `friend_requests/${currentUserUid}/${fromUid}`));
    };

    let latestIncomingFriendRequests = [];
    function renderFriendRequests(reqs) {
      latestIncomingFriendRequests = Array.isArray(reqs) ? reqs : [];
      const count = latestIncomingFriendRequests.length;
      const badge = document.getElementById("friendReqBadge");
      const chatTabBadge = document.getElementById("chatsTabReqBadge");
      const reqBtnPill = document.getElementById("chatsRequestsCountPill");
      const reqScreenBadge = document.getElementById("chatsReqScreenBadge");
      const box = document.getElementById("incomingRequestsBox");
      const list = document.getElementById("incomingRequestsList");
      const chatReqList = document.getElementById("chatsRequestsList");

      // Persistent red counter stays visible on Chats tab + Requests button until Accepted or Ignored!
      if (badge) { badge.innerText = String(count); badge.classList.toggle("hidden", count <= 0); }
      if (chatTabBadge) { chatTabBadge.innerText = String(count); chatTabBadge.classList.toggle("hidden", count <= 0); }
      if (reqBtnPill) { reqBtnPill.innerText = String(count); reqBtnPill.classList.toggle("hidden", count <= 0); }
      if (reqScreenBadge) reqScreenBadge.innerText = `${count} Pending`;

      if (!count) {
        if (box) box.classList.add("hidden");
        if (chatReqList) {
          chatReqList.innerHTML = `<div class="py-12 text-center space-y-2 text-slate-400">
            <div class="text-3xl">✅</div>
            <p class="text-xs font-bold text-slate-200">No pending requests</p>
            <p class="text-[11px] text-slate-500">Requests arrive here with Accept and Ignore.</p>
          </div>`;
        }
        return;
      }

      if (box) box.classList.remove("hidden");
      const rowsHtml = latestIncomingFriendRequests.map(r => {
        const init = String(r.fromName || "P").trim().charAt(0).toUpperCase() || "P";
        return `
        <div class="bg-slate-900/90 border border-slate-800 rounded-2xl p-3 flex items-center justify-between gap-2.5">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-10 h-10 rounded-full bg-slate-800 border border-slate-700 text-sky-300 font-extrabold text-sm flex items-center justify-center shrink-0">${escapeHTML(init)}</div>
            <div class="min-w-0">
              <p class="text-xs sm:text-sm font-bold text-white truncate">${escapeHTML(r.fromName)}</p>
              <p class="text-[10px] text-slate-400">Wants to connect &amp; chat</p>
            </div>
          </div>
          <div class="flex gap-1.5 no-select shrink-0">
            <button type="button" onclick="acceptFriendRequest('${escapeHTML(r.fromUid)}', '${escapeHTML(r.fromName)}')" class="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold px-3 py-1.5 rounded-xl cursor-pointer">Accept</button>
            <button type="button" onclick="rejectFriendRequest('${escapeHTML(r.fromUid)}')" class="bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold px-2.5 py-1.5 rounded-xl cursor-pointer">Ignore</button>
          </div>
        </div>`;
      }).join("");

      if (list) list.innerHTML = rowsHtml;
      if (chatReqList) chatReqList.innerHTML = rowsHtml;
    }

    // ==================== FRIEND BLOCK/UNBLOCK, REPORT, UNFRIEND & 60S GAME CHALLENGE ====================
    let blockedUsersMap = {};
    let incomingChallengesList = [];
    let challengeTickTimer = null;
    let pendingChallengeFriend = null;
    let reportingFriendTarget = null;

    window.toggleBlockFriend = async function(friendUid, friendName) {
      if (!currentUserUid || !friendUid) return;
      const isCurrentlyBlocked = Boolean(blockedUsersMap[friendUid] || (myFriendsMap[friendUid] && myFriendsMap[friendUid].blocked));
      const nextBlocked = !isCurrentlyBlocked;
      if (nextBlocked) {
        blockedUsersMap[friendUid] = true;
        await set(ref(db, `blocked_users/${currentUserUid}/${friendUid}`), { name: friendName, ts: Date.now() }).catch(() => {});
      } else {
        delete blockedUsersMap[friendUid];
        await remove(ref(db, `blocked_users/${currentUserUid}/${friendUid}`)).catch(() => {});
      }
      if (myFriendsMap[friendUid]) {
        await update(ref(db, `friends/${currentUserUid}/${friendUid}`), { blocked: nextBlocked }).catch(() => {});
      }
      renderMyFriends();
      if (activePrivateFriend && activePrivateFriend.uid === friendUid) {
        const inp = document.getElementById("privateChatInput");
        const btn = document.getElementById("privateChatSendBtn");
        if (nextBlocked) {
          inp.disabled = true;
          btn.disabled = true;
          inp.placeholder = `${friendName} is blocked. Unblock to chat.`;
        } else {
          inp.disabled = false;
          btn.disabled = false;
          inp.placeholder = `Message ${friendName}...`;
        }
      }
      showToast(nextBlocked ? `Blocked ${friendName}` : `Unblocked ${friendName}`);
    };

    window.unfriendPlayer = async function(friendUid, friendName) {
      if (!currentUserUid || !friendUid) return;
      await remove(ref(db, `friends/${currentUserUid}/${friendUid}`)).catch(() => {});
      await remove(ref(db, `friends/${friendUid}/${currentUserUid}`)).catch(() => {});
      if (activePrivateFriend && activePrivateFriend.uid === friendUid) {
        activePrivateFriend = null;
        document.getElementById("privateChatHeader").innerText = "🔒 Private Chat";
        document.getElementById("privateChatSub").innerText = "Select a friend from the left list";
        document.getElementById("privateChatInput").disabled = true;
        document.getElementById("privateChatSendBtn").disabled = true;
        document.getElementById("inviteFriendGameBtn").classList.add("hidden");
      }
      renderMyFriends();
      showToast(`👋 Unfriended ${friendName}`);
    };

    window.openReportFriendModal = function(friendUid, friendName) {
      reportingFriendTarget = { uid: friendUid, name: friendName };
      document.getElementById("reportTargetFriendLabel").innerText = `Reporting: ${friendName}`;
      document.getElementById("reportFriendModal").classList.remove("hidden");
    };

    window.closeReportFriendModal = function() {
      reportingFriendTarget = null;
      document.getElementById("reportFriendModal").classList.add("hidden");
    };

    let latestAdminReports = [];
    let latestBannedUsersMap = {};

    function formatRemainingBan(ms) {
      if (ms <= 0) return "Expired";
      const totalMins = Math.ceil(ms / 60000);
      const days = Math.floor(totalMins / (60 * 24));
      const hrs = Math.floor((totalMins % (60 * 24)) / 60);
      const mins = totalMins % 60;
      if (days > 0) return `${days}d ${hrs}h remaining`;
      if (hrs > 0) return `${hrs}h ${mins}m remaining`;
      return `${mins}m remaining`;
    }

    function enforceLocalBanState(banRecord) {
      const overlay = document.getElementById("userBanOverlay");
      const reasonEl = document.getElementById("userBanReasonText");
      const cdEl = document.getElementById("userBanCountdownText");
      if (!overlay) return;
      if (!banRecord || !banRecord.banUntil || Number(banRecord.banUntil) <= Date.now()) {
        overlay.classList.add("hidden");
        return;
      }
      if (reasonEl) {
        reasonEl.innerText = banRecord.reason || "This account received more than 10 player reports and is suspended for 7 days.";
      }
      if (cdEl) {
        cdEl.innerText = formatRemainingBan(Number(banRecord.banUntil) - Date.now());
      }
      overlay.style.opacity = "";
      overlay.classList.remove("hidden");
      window.closeGameModal();
    }

    window.adminBanPlayerSevenDays = async function(uid, name, totalReports = 11) {
      if (!isOwnerVerified || !uid) return;
      const now = Date.now();
      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
      await set(ref(db, `banned_users/${uid}`), {
        uid,
        name: name || "Player",
        bannedAt: now,
        banUntil: now + sevenDaysMs,
        totalReports: Number(totalReports) || 11,
        reason: "Banned for 7 days by Admin / Violation Reports"
      }).catch(() => {});
      showToast(`🚫 ${name || uid} banned for 7 days.`);
    };

    window.adminUnbanPlayer = async function(uid, name) {
      if (!isOwnerVerified || !uid) return;
      await remove(ref(db, `banned_users/${uid}`)).catch(() => {});
      showToast(`🔓 ${name || uid} unbanned!`);
    };

    function renderAdminReportsAndBans() {
      const repBox = document.getElementById("adminReportsList");
      const repBadge = document.getElementById("adminReportsCountBadge");
      const banBox = document.getElementById("adminBannedPlayersList");
      const banBadge = document.getElementById("adminBannedCountBadge");
      if (!repBox || !banBox) return;

      const reports = latestAdminReports || [];
      if (repBadge) repBadge.innerText = `${reports.length} Reports`;

      if (!reports.length) {
        repBox.innerHTML = `<p class="text-xs text-slate-500">No player reports yet.</p>`;
      } else {
        // Group reports by reportedUid so Admin clearly sees count + all violation reasons
        const grouped = {};
        reports.forEach(r => {
          const id = r.reportedUid || r.reportedName || "unknown";
          if (!grouped[id]) {
            grouped[id] = {
              uid: r.reportedUid || "",
              name: r.reportedName || "Player",
              count: 0,
              reasons: []
            };
          }
          grouped[id].count++;
          grouped[id].reasons.push({
            reason: r.reason || "Violation",
            by: r.reporterName || "Player",
            ts: r.ts || 0
          });
        });

        const sortedGroups = Object.values(grouped).sort((a, b) => b.count - a.count);
        repBox.innerHTML = sortedGroups.map(g => {
          const isBanned = Boolean(g.uid && latestBannedUsersMap[g.uid] && Number(latestBannedUsersMap[g.uid].banUntil) > Date.now());
          const recentReasons = g.reasons.slice(0, 4).map(x => `<span class="inline-block text-[10px] bg-slate-800 text-slate-200 px-2 py-0.5 rounded-md mr-1 mb-1">• ${escapeHTML(x.reason)} <span class="text-slate-400">(by ${escapeHTML(x.by)})</span></span>`).join("");
          return `
            <div class="bg-slate-900/90 border ${g.count > 10 ? 'border-rose-500/60' : 'border-slate-800'} rounded-xl p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 class="text-xs font-extrabold text-white">${escapeHTML(g.name)} <span class="text-rose-400">(${g.count} Reports)</span></h4>
                  <p class="text-[10px] text-slate-400">UID: ${escapeHTML(g.uid || "N/A")} ${g.count > 10 ? '• <strong class="text-rose-300">Auto-Ban Threshold Crossed (>10)</strong>' : ''}</p>
                </div>
                <div class="flex gap-1.5 no-select">
                  ${isBanned
                    ? `<button type="button" onclick="adminUnbanPlayer('${escapeHTML(g.uid)}', '${escapeHTML(g.name)}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg cursor-pointer">🔓 Unban</button>`
                    : `<button type="button" onclick="adminBanPlayerSevenDays('${escapeHTML(g.uid)}', '${escapeHTML(g.name)}', ${g.count})" class="bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg cursor-pointer">🚫 Ban 7d</button>`
                  }
                </div>
              </div>
              <div class="flex flex-wrap">${recentReasons}</div>
            </div>
          `;
        }).join("");
      }

      const now = Date.now();
      const activeBans = Object.values(latestBannedUsersMap || {}).filter(b => b && Number(b.banUntil) > now);
      if (banBadge) banBadge.innerText = `${activeBans.length} Banned`;
      if (!activeBans.length) {
        banBox.innerHTML = `<p class="text-xs text-slate-500">No active banned players right now.</p>`;
      } else {
        banBox.innerHTML = activeBans.map(b => `
          <div class="bg-rose-950/40 border border-rose-500/35 rounded-xl p-2.5 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="text-xs font-extrabold text-rose-300 truncate">🚫 ${escapeHTML(b.name || "Player")} (${Number(b.totalReports || 11)} Reports)</p>
              <p class="text-[10px] text-amber-300">${escapeHTML(formatRemainingBan(Number(b.banUntil) - now))} • ${escapeHTML(b.reason || "Auto-Ban 7 Days")}</p>
            </div>
            <button type="button" onclick="adminUnbanPlayer('${escapeHTML(b.uid)}', '${escapeHTML(b.name || "Player")}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg shrink-0 cursor-pointer">🔓 Unban</button>
          </div>
        `).join("");
      }
    }

    window.submitFriendReportForm = async function(e) {
      e.preventDefault();
      const reporterId = (auth.currentUser && auth.currentUser.uid) || currentUserUid || deviceId;
      if (!reportingFriendTarget) {
        showToast("⚠️ Select a player to report.");
        return;
      }
      const targetUid = reportingFriendTarget.uid;
      const targetName = reportingFriendTarget.name;
      const reasonEl = document.getElementById("reportReasonSelect");
      const reason = (reasonEl && reasonEl.value) || "Other violation";
      try {
        const now = Date.now();
        await push(ref(db, "reports"), {
          reportedUid: targetUid,
          reportedName: targetName,
          reporterUid: reporterId,
          reporterName: playerName,
          reason,
          ts: now
        });

        // Track per-player report count & automatically ban for 7 days if reports > 10
        const playerRepRef = ref(db, `player_reports/${targetUid}/${reporterId}`);
        await set(playerRepRef, { reporterUid: reporterId, reporterName: playerName, reason, ts: now }).catch(() => {});

        const allRepSnap = await get(ref(db, `player_reports/${targetUid}`)).catch(() => null);
        let totalCount = 0;
        if (allRepSnap && allRepSnap.exists()) {
          allRepSnap.forEach(() => { totalCount++; });
        }
        if (totalCount > 10) {
          const existingBanSnap = await get(ref(db, `banned_users/${targetUid}`)).catch(() => null);
          const alreadyBanned = existingBanSnap && existingBanSnap.exists() && Number(existingBanSnap.val().banUntil || 0) > now;
          if (!alreadyBanned) {
            await set(ref(db, `banned_users/${targetUid}`), {
              uid: targetUid,
              name: targetName,
              bannedAt: now,
              banUntil: now + (7 * 24 * 60 * 60 * 1000),
              totalReports: totalCount,
              reason: `Auto-banned for 7 days (${totalCount} violation reports)`
            }).catch(() => {});
          }
          showToast(`🚫 ${targetName} crossed 10+ reports and has been auto-banned for 7 days!`);
        } else {
          showToast(`Report submitted against ${targetName} (${totalCount}/10).`);
        }
      } catch (err) {
        console.error("Report submit failed:", err);
        showToast("⚠️ Could not submit report right now.");
      }
      closeReportFriendModal();
    };

    function getAllAvailableChallengeGames() {
      const merged = [];
      const seen = new Set();
      const sources = [
        ...(Array.isArray(allLiveGames) ? allLiveGames : []),
        ...builtInGames
      ];
      for (const g of sources) {
        if (g && g.id && !seen.has(g.id)) {
          seen.add(g.id);
          merged.push(g);
        }
      }
      return merged.length ? merged : builtInGames;
    }


    // ==================== GAMEWISE COIN WALLET, REWARDED ADS & CHALLENGE BID SYSTEM ====================
    const GW_WELCOME_COINS = 100;
    const GW_WALLET_STORAGE_KEY = "gw_coin_wallet_v1";
    let gwPlayerCoins = GW_WELCOME_COINS;
    let gwDailyAdLimit = 10;
    let gwOwnerRewardedAdUrl = "";
    let gwSelectedChallengeBid = 100;
    let gwActiveChallengeBid = null; // { roomId, bidCoins, potCoins, role, settled, opponentJoined }
    let gwRewardedAdTimer = null;
    let gwRewardedAdRunning = false;

    function getTodayDateKey() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function loadLocalWalletState() {
      try {
        const raw = localStorage.getItem(GW_WALLET_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          const today = getTodayDateKey();
          return {
            coins: Number.isFinite(Number(parsed.coins)) ? Math.max(0, Math.floor(Number(parsed.coins))) : GW_WELCOME_COINS,
            adDate: parsed.adDate === today ? today : today,
            adsToday: parsed.adDate === today ? Math.max(0, Math.floor(Number(parsed.adsToday) || 0)) : 0
          };
        }
      } catch (e) {}
      return { coins: GW_WELCOME_COINS, adDate: getTodayDateKey(), adsToday: 0 };
    }

    function saveLocalWalletState(state) {
      try {
        localStorage.setItem(GW_WALLET_STORAGE_KEY, JSON.stringify({
          coins: Math.max(0, Math.floor(Number(state.coins) || 0)),
          adDate: state.adDate || getTodayDateKey(),
          adsToday: Math.max(0, Math.floor(Number(state.adsToday) || 0))
        }));
      } catch (e) {}
    }

    function getNextRewardTier(adsUsedToday) {
      const nextNum = adsUsedToday + 1;
      if (nextNum <= 4) return { coins: 25, seconds: 15, label: "Quick Ad (15s)" };
      if (nextNum <= 8) return { coins: 40, seconds: 20, label: "Standard Ad (20s)" };
      return { coins: 70, seconds: 30, label: "Super Bonus Ad (30s)" };
    }

    function updateCoinWalletUI() {
      const st = loadLocalWalletState();
      gwPlayerCoins = st.coins;
      const hdr = document.getElementById("headerCoinBalance");
      if (hdr) hdr.innerText = String(gwPlayerCoins);
      const modalBal = document.getElementById("walletModalBalance");
      if (modalBal) modalBal.innerText = String(gwPlayerCoins);
      const usedEl = document.getElementById("walletModalAdsUsed");
      if (usedEl) usedEl.innerText = String(st.adsToday);
      const maxEl = document.getElementById("walletModalAdsMax");
      if (maxEl) maxEl.innerText = String(gwDailyAdLimit);
      const pickerBal = document.getElementById("challengePickerWalletCoins");
      if (pickerBal) pickerBal.innerText = String(gwPlayerCoins);

      const watchBtn = document.getElementById("watchRewardedAdBtn");
      if (watchBtn) {
        if (gwRewardedAdRunning) {
          watchBtn.disabled = true;
          watchBtn.classList.add("opacity-60");
          watchBtn.innerText = "Ad playing. Please wait…";
        } else if (st.adsToday >= gwDailyAdLimit) {
          watchBtn.disabled = true;
          watchBtn.classList.add("opacity-60");
          watchBtn.innerText = `Daily limit reached (${gwDailyAdLimit}/${gwDailyAdLimit}). Come back tomorrow.`;
        } else {
          const tier = getNextRewardTier(st.adsToday);
          watchBtn.disabled = false;
          watchBtn.classList.remove("opacity-60");
          watchBtn.innerText = `Watch ${tier.label} and earn ${tier.coins} coins`;
        }
      }
    }

    async function syncWalletToFirebase(uid, state) {
      if (!uid) return;
      const payload = {
        coins: state.coins,
        adDate: state.adDate,
        adsToday: state.adsToday,
        updatedAt: Date.now()
      };
      if (fsDb && gwCloudConfig.firestoreEnabled) {
        try {
          await setDoc(doc(fsDb, "player_wallets", uid), payload, { merge: true });
          return;
        } catch (e) {}
      }
      try {
        await set(ref(db, `player_wallets/${uid}`), payload);
      } catch (e) {}
    }

    async function initPlayerCoinWallet(uid) {
      const localState = loadLocalWalletState();
      gwPlayerCoins = localState.coins;
      updateCoinWalletUI();
      if (!uid) return;
      try {
        let remote = null;
        if (fsDb && gwCloudConfig.firestoreEnabled) {
          try {
            const fsSnap = await getDoc(doc(fsDb, "player_wallets", uid));
            if (fsSnap && fsSnap.exists()) remote = fsSnap.data();
          } catch (e) {}
        }
        if (!remote) {
          const snap = await get(ref(db, `player_wallets/${uid}`));
          if (snap && snap.exists()) remote = snap.val();
        }
        if (remote) {
          const today = getTodayDateKey();
          const merged = {
            coins: Number.isFinite(Number(remote.coins)) ? Math.max(0, Math.floor(Number(remote.coins))) : localState.coins,
            adDate: today,
            adsToday: remote.adDate === today ? Math.max(localState.adsToday, Math.floor(Number(remote.adsToday) || 0)) : localState.adsToday
          };
          saveLocalWalletState(merged);
          gwPlayerCoins = merged.coins;
          updateCoinWalletUI();
        } else {
          saveLocalWalletState(localState);
          await syncWalletToFirebase(uid, localState);
        }
      } catch (e) {
        saveLocalWalletState(localState);
      }
    }

    function adjustPlayerCoins(delta, reasonText = "") {
      const st = loadLocalWalletState();
      st.coins = Math.max(0, st.coins + Math.floor(Number(delta) || 0));
      saveLocalWalletState(st);
      gwPlayerCoins = st.coins;
      updateCoinWalletUI();
      if (currentUserUid) syncWalletToFirebase(currentUserUid, st);
      if (reasonText) showToast(reasonText);
      return st.coins;
    }

    window.openCoinWalletModal = function() {
      updateCoinWalletUI();
      if (typeof updateRewardedAdAvailabilityUI === "function") updateRewardedAdAvailabilityUI();
      if (typeof renderDailyMissionsUI === "function") renderDailyMissionsUI();
      const m = document.getElementById("coinWalletModal");
      if (m) m.classList.remove("hidden");
    };

    window.closeCoinWalletModal = function() {
      if (gwRewardedAdRunning) {
        showToast("⏳ Ad complete hone dein taaki coins mil sakein!");
        return;
      }
      const m = document.getElementById("coinWalletModal");
      if (m) m.classList.add("hidden");
    };

    function hasVerifiedRealAdSource() {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return { available: false, mode: "offline" };
      if (typeof window.adBreak === "function") return { available: true, mode: "h5_adbreak" };
      if (gwOwnerRewardedAdUrl && /^https?:\/\/[^\s]+$/i.test(gwOwnerRewardedAdUrl.trim())) {
        return { available: true, mode: "direct_url" };
      }
      return { available: false, mode: "none" };
    }

    function updateRewardedAdAvailabilityUI() {
      const statusEl = document.getElementById("rewardedAdAvailabilityText");
      if (!statusEl) return;
      const src = hasVerifiedRealAdSource();
      if (src.available) {
        statusEl.className = "font-extrabold text-emerald-400";
        statusEl.innerText = src.mode === "h5_adbreak" ? "● Live H5 Ad Ready" : "● Live Ad Ready";
      } else if (src.mode === "offline") {
        statusEl.className = "font-extrabold text-rose-400";
        statusEl.innerText = "● Offline — Ad Not Available";
      } else {
        statusEl.className = "font-extrabold text-rose-400";
        statusEl.innerText = "● Ad Not Available";
      }
    }

    let gwAdMonitorCleanup = null;

    function abortRewardedAdSession(reasonMsg) {
      if (gwRewardedAdTimer) { clearInterval(gwRewardedAdTimer); gwRewardedAdTimer = null; }
      if (typeof gwAdMonitorCleanup === "function") {
        try { gwAdMonitorCleanup(); } catch (e) {}
        gwAdMonitorCleanup = null;
      }
      gwRewardedAdRunning = false;
      const box = document.getElementById("rewardedAdPlayerBox");
      if (box) box.classList.add("hidden");
      updateCoinWalletUI();
      updateRewardedAdAvailabilityUI();
      showToast(reasonMsg || "⚠️ Ad not available. No coins credited.");
    }

    window.startRewardedAdFlow = function() {
      if (gwRewardedAdRunning) return;
      updateRewardedAdAvailabilityUI();

      // 1. Check daily cap first
      const st = loadLocalWalletState();
      if (st.adsToday >= gwDailyAdLimit) {
        showToast(`All ${gwDailyAdLimit} rewarded ads for today are done.`);
        updateCoinWalletUI();
        return;
      }

      // 2. STRICT FAIL-CLOSED CHECK: Internet + Real Ad Source MUST exist!
      const adSource = hasVerifiedRealAdSource();
      if (!adSource.available) {
        if (adSource.mode === "offline") {
          showToast("⚠️ Ad not available — Internet connection check karein.");
        } else {
          showToast("⚠️ Ad not available right now. Please try again later.");
        }
        return;
      }

      const tier = getNextRewardTier(st.adsToday);

      const grantVerifiedAdReward = () => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          abortRewardedAdSession("❌ Network disconnected — Ad not verified, no coins credited.");
          return;
        }
        if (gwRewardedAdTimer) { clearInterval(gwRewardedAdTimer); gwRewardedAdTimer = null; }
        if (typeof gwAdMonitorCleanup === "function") {
          try { gwAdMonitorCleanup(); } catch (e) {}
          gwAdMonitorCleanup = null;
        }
        const fresh = loadLocalWalletState();
        fresh.adDate = getTodayDateKey();
        fresh.adsToday = Math.min(gwDailyAdLimit, fresh.adsToday + 1);
        fresh.coins += tier.coins;
        saveLocalWalletState(fresh);
        gwPlayerCoins = fresh.coins;
        gwRewardedAdRunning = false;
        const box = document.getElementById("rewardedAdPlayerBox");
        if (box) box.classList.add("hidden");
        updateCoinWalletUI();
        updateRewardedAdAvailabilityUI();
        if (currentUserUid) syncWalletToFirebase(currentUserUid, fresh);
        showToast(`🎉 Ad Verified! +${tier.coins} Coins credited (${fresh.adsToday}/${gwDailyAdLimit} today)`);
      };

      // MODE A: Official Google AdSense H5 Games Ads (adBreak) — STRICT verification, ZERO fallback coins!
      if (adSource.mode === "h5_adbreak") {
        gwRewardedAdRunning = true;
        updateCoinWalletUI();
        let adActuallyShown = false;
        let rewardGranted = false;

        const onOfflineAbort = () => {
          if (!rewardGranted && gwRewardedAdRunning) {
            abortRewardedAdSession("❌ Internet disconnected — Ad failed, no coins credited.");
          }
        };
        window.addEventListener("offline", onOfflineAbort);
        gwAdMonitorCleanup = () => window.removeEventListener("offline", onOfflineAbort);

        // Safety timeout if H5 SDK hangs without firing any callback
        const hangGuard = setTimeout(() => {
          if (gwRewardedAdRunning && !adActuallyShown && !rewardGranted) {
            abortRewardedAdSession("⚠️ Ad not available (timed out). No coins credited.");
          }
        }, 12000);

        try {
          window.adBreak({
            type: "reward",
            name: "gamewise_coins_reward",
            beforeReward: (showAdFn) => {
              clearTimeout(hangGuard);
              if (navigator.onLine === false) {
                abortRewardedAdSession("❌ Offline — Ad not available.");
                return;
              }
              adActuallyShown = true;
              showAdFn();
            },
            adViewed: () => {
              clearTimeout(hangGuard);
              if (adActuallyShown && !rewardGranted && navigator.onLine !== false) {
                rewardGranted = true;
                grantVerifiedAdReward();
              } else {
                abortRewardedAdSession("⚠️ Ad could not be verified. No coins credited.");
              }
            },
            adDismissed: () => {
              clearTimeout(hangGuard);
              abortRewardedAdSession("❌ Ad closed early — Watch full ad to earn coins.");
            },
            adBreakDone: (info) => {
              clearTimeout(hangGuard);
              if (!rewardGranted && gwRewardedAdRunning) {
                const stCode = (info && info.breakStatus) ? String(info.breakStatus) : "unavailable";
                if (stCode === "dismissed") {
                  abortRewardedAdSession("❌ Ad closed early — Watch full ad to earn coins.");
                } else {
                  abortRewardedAdSession("⚠️ Ad not available right now. No coins credited.");
                }
              }
            }
          });
        } catch (err) {
          clearTimeout(hangGuard);
          abortRewardedAdSession("⚠️ Ad not available right now. No coins credited.");
        }
        return;
      }

      // MODE B: Admin-configured Real Direct Ad URL — Full-Screen Viewer with Reverse Countdown (15, 14, 13...) & Close Cross
      const adUrl = gwOwnerRewardedAdUrl.trim();
      gwRewardedAdRunning = true;
      updateCoinWalletUI();

      // Hide Coin Wallet temporarily while full-screen ad plays; re-opens automatically when user taps ✕!
      const walletModal = document.getElementById("coinWalletModal");
      if (walletModal) walletModal.classList.add("hidden");

      const overlay = document.getElementById("gwRewardedAdOverlay");
      const frame = document.getElementById("gwRewardedAdFrame");
      const titleEl = document.getElementById("gwAdOverlayTitle");
      const extLink = document.getElementById("gwAdOverlayOpenExt");
      const cdPill = document.getElementById("gwAdCountdownPill");
      const closeBtn = document.getElementById("gwAdCloseCrossBtn");
      const progBar = document.getElementById("gwAdOverlayProgressBar");

      if (titleEl) titleEl.innerText = `${tier.label} • +${tier.coins} Coins`;
      if (extLink) extLink.href = adUrl;
      if (closeBtn) closeBtn.classList.add("hidden");
      if (cdPill) {
        cdPill.classList.remove("hidden");
        cdPill.innerText = `${tier.seconds}s`;
      }
      if (progBar) progBar.style.width = "0%";
      if (frame) frame.src = adUrl;
      if (overlay) overlay.classList.remove("hidden");

      let remainingSec = Math.max(5, Math.floor(Number(tier.seconds) || 15));
      const totalSec = remainingSec;
      let adCompleted = false;

      const onOfflineAbort = () => {
        if (adCompleted) return;
        if (overlay) overlay.classList.add("hidden");
        if (frame) frame.src = "about:blank";
        if (walletModal) walletModal.classList.remove("hidden");
        abortRewardedAdSession("❌ Internet disconnected — Ad failed, no coins credited.");
      };
      window.addEventListener("offline", onOfflineAbort);
      gwAdMonitorCleanup = () => window.removeEventListener("offline", onOfflineAbort);

      if (gwRewardedAdTimer) clearInterval(gwRewardedAdTimer);
      gwRewardedAdTimer = setInterval(() => {
        if (!gwRewardedAdRunning || adCompleted) return;
        if (navigator.onLine === false) {
          onOfflineAbort();
          return;
        }
        remainingSec = Math.max(0, remainingSec - 1);
        const pct = Math.min(100, Math.round(((totalSec - remainingSec) / totalSec) * 100));
        if (progBar) progBar.style.width = `${pct}%`;

        if (remainingSec > 0) {
          if (cdPill) cdPill.innerText = `${remainingSec}s`;
        } else {
          // Countdown reached 0: unlock ✕ Close button & credit verified coins!
          adCompleted = true;
          clearInterval(gwRewardedAdTimer);
          gwRewardedAdTimer = null;
          if (cdPill) cdPill.classList.add("hidden");
          if (closeBtn) {
            closeBtn.innerHTML = `<span>✕</span><span>Close (+${tier.coins})</span>`;
            closeBtn.classList.remove("hidden");
          }
          grantVerifiedAdReward();
        }
      }, 1000);
    };

    window.closeRewardedAdOverlayAndReturn = function() {
      const overlay = document.getElementById("gwRewardedAdOverlay");
      const frame = document.getElementById("gwRewardedAdFrame");
      if (frame) frame.src = "about:blank";
      if (overlay) overlay.classList.add("hidden");
      // Automatically reopen the Coin Wallet / Reward window cleanly!
      if (typeof window.openCoinWalletModal === "function") {
        window.openCoinWalletModal();
      }
    };

    window.selectChallengeBidAmount = function(amount) {
      gwSelectedChallengeBid = Math.max(100, Number(amount) || 100);
      const btns = document.querySelectorAll("#challengeBidButtons .gw-bid-btn");
      btns.forEach(b => {
        const val = Number(b.getAttribute("data-bid"));
        if (val === gwSelectedChallengeBid) {
          b.className = "gw-bid-btn bg-amber-500 text-slate-950 font-extrabold text-xs py-1.5 rounded-lg cursor-pointer shadow";
        } else {
          b.className = "gw-bid-btn bg-slate-800 text-slate-200 border border-slate-700 font-bold text-xs py-1.5 rounded-lg cursor-pointer";
        }
      });
      const potEl = document.getElementById("challengeBidPotSummary");
      if (potEl) {
        potEl.innerText = `🏆 Winner gets: ${gwSelectedChallengeBid * 2} Coins (${gwSelectedChallengeBid} + ${gwSelectedChallengeBid})`;
      }
      updateCoinWalletUI();
    };

    function settleActiveChallengeBid(outcome) {
      const badgeEl = document.getElementById("matchResultCoinBadge");
      if (!gwActiveChallengeBid || gwActiveChallengeBid.settled || !gwActiveChallengeBid.bidCoins) {
        if (badgeEl) badgeEl.classList.add("hidden");
        return;
      }
      gwActiveChallengeBid.settled = true;
      const bid = gwActiveChallengeBid.bidCoins;
      const pot = bid * 2;
      if (outcome === "win") {
        adjustPlayerCoins(pot, `🏆 Challenge Won! +${pot} Coins credited!`);
        if (badgeEl) {
          badgeEl.className = "inline-block mt-1 text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40";
          badgeEl.innerText = `+${pot} Coins Won!`;
        }
      } else if (outcome === "draw") {
        adjustPlayerCoins(bid, `🤝 Match Draw — ${bid} Coins refunded!`);
        if (badgeEl) {
          badgeEl.className = "inline-block mt-1 text-xs font-extrabold px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40";
          badgeEl.innerText = `${bid} Coins Refunded (Draw)`;
        }
      } else {
        if (badgeEl) {
          badgeEl.className = "inline-block mt-1 text-xs font-extrabold px-3 py-1 rounded-full bg-rose-500/20 text-rose-300 border border-rose-400/40";
          badgeEl.innerText = `-${bid} Coins (Challenge Bid)`;
        }
      }
    }

    function refundUnmatchedChallengeIfNeeded() {
      if (gwActiveChallengeBid && !gwActiveChallengeBid.settled && gwActiveChallengeBid.role === "host" && !gwActiveChallengeBid.opponentJoined) {
        const bid = gwActiveChallengeBid.bidCoins;
        gwActiveChallengeBid.settled = true;
        gwActiveChallengeBid = null;
        if (bid > 0) adjustPlayerCoins(bid, `↩️ Challenge cancelled/expired — ${bid} Coins refunded!`);
      }
    }


    // ==================== DAILY LOGIN, PLAYTIME & CHALLENGE MISSIONS (24H AUTO-RESET) ====================
    const GW_DAILY_MISSIONS_KEY = "gw_daily_missions_v1";
    const GW_TIME_MISSIONS = [
      { id: "login_daily", title: "Daily login bonus", sub: "Open the app each day to collect", reqSec: 0, coins: 5 },
      { id: "time_20m", title: "⏱️ 20 Min Active Play", sub: "Aaj app mein 20 minute bitayein", reqSec: 20 * 60, coins: 10 },
      { id: "time_40m", title: "⏱️ 40 Min Active Play", sub: "Aaj app mein 40 minute bitayein", reqSec: 40 * 60, coins: 20 },
      { id: "time_90m", title: "🏆 1.5 Hour Pro Play", sub: "Aaj app mein 90 minute bitayein", reqSec: 90 * 60, coins: 50 }
    ];
    const GW_CHALLENGE_MISSIONS = [
      { id: "ch_1", title: "⚔️ First Challenge", sub: "Aaj 1 challenge match khelein", reqCount: 1, coins: 5 },
      { id: "ch_3", title: "⚔️ 3 Challenges Streak", sub: "Aaj 3 challenge matches khelein", reqCount: 3, coins: 15 },
      { id: "ch_5", title: "🔥 5 Challenges Warrior", sub: "Aaj 5 challenge matches khelein", reqCount: 5, coins: 25 },
      { id: "ch_10", title: "👑 10 Challenges Champion", sub: "Aaj 10 challenge matches khelein", reqCount: 10, coins: 50 }
    ];

    function loadDailyMissionsState() {
      const today = getTodayDateKey();
      try {
        const raw = localStorage.getItem(GW_DAILY_MISSIONS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.date === today) {
            return {
              date: today,
              activeSec: Math.max(0, Math.floor(Number(parsed.activeSec) || 0)),
              challenges: Math.max(0, Math.floor(Number(parsed.challenges) || 0)),
              claimed: (parsed.claimed && typeof parsed.claimed === "object") ? parsed.claimed : {}
            };
          }
        }
      } catch (e) {}
      return { date: today, activeSec: 0, challenges: 0, claimed: {} };
    }

    function saveDailyMissionsState(st) {
      try {
        localStorage.setItem(GW_DAILY_MISSIONS_KEY, JSON.stringify({
          date: st.date || getTodayDateKey(),
          activeSec: Math.max(0, Math.floor(Number(st.activeSec) || 0)),
          challenges: Math.max(0, Math.floor(Number(st.challenges) || 0)),
          claimed: st.claimed || {}
        }));
      } catch (e) {}
    }

    function getHoursUntilMidnightText() {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      const diffMs = Math.max(0, midnight.getTime() - now.getTime());
      const hrs = Math.floor(diffMs / 3600000);
      const mins = Math.floor((diffMs % 3600000) / 60000);
      return `Resets in ${hrs}h ${mins}m`;
    }

    function recordDailyChallengeProgress() {
      const st = loadDailyMissionsState();
      st.challenges += 1;
      saveDailyMissionsState(st);
      renderDailyMissionsUI();
    }

    function renderDailyMissionsUI() {
      const st = loadDailyMissionsState();
      const resetEl = document.getElementById("dailyMissionResetLabel");
      if (resetEl) resetEl.innerText = getHoursUntilMidnightText();
      const chPill = document.getElementById("dailyChallengeCountPill");
      if (chPill) chPill.innerText = `${st.challenges} Challenge${st.challenges === 1 ? "" : "s"} Today`;

      let hasClaimable = false;

      const timeBox = document.getElementById("dailyLoginTimeTasksList");
      if (timeBox) {
        timeBox.innerHTML = GW_TIME_MISSIONS.map(m => {
          const isClaimed = Boolean(st.claimed[m.id]);
          const unlocked = st.activeSec >= m.reqSec;
          if (unlocked && !isClaimed) hasClaimable = true;
          const pct = m.reqSec === 0 ? 100 : Math.min(100, Math.round((st.activeSec / m.reqSec) * 100));
          const minsDone = Math.floor(st.activeSec / 60);
          const minsReq = Math.floor(m.reqSec / 60);
          const progLabel = m.reqSec === 0 ? "Ready Today" : `${Math.min(minsDone, minsReq)}m / ${minsReq}m`;

          const btnHtml = isClaimed
            ? `<span class="text-[10px] font-extrabold text-slate-400 bg-slate-800 px-2.5 py-1.5 rounded-lg shrink-0">✅ Claimed</span>`
            : (unlocked
                ? `<button type="button" onclick="claimDailyMission('${m.id}')" class="text-[11px] font-black bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-2.5 py-1.5 rounded-lg shrink-0 cursor-pointer shadow animate-pulse">Claim +${m.coins}</button>`
                : `<span class="text-[10px] font-bold text-amber-300/80 bg-slate-800/90 border border-slate-700 px-2.5 py-1.5 rounded-lg shrink-0">+${m.coins}</span>`);

          return `
            <div class="bg-slate-900/90 border ${unlocked && !isClaimed ? 'border-emerald-500/45' : 'border-slate-800'} rounded-xl p-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1">
                  <p class="text-[11px] font-extrabold text-white truncate">${m.title}</p>
                  <span class="text-[10px] font-bold text-slate-400 shrink-0">${progLabel}</span>
                </div>
                <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden mt-1.5">
                  <div class="h-full ${isClaimed ? 'bg-slate-500' : 'bg-gradient-to-r from-amber-400 to-emerald-400'}" style="width:${pct}%"></div>
                </div>
              </div>
              ${btnHtml}
            </div>`;
        }).join("");
      }

      const chBox = document.getElementById("dailyChallengeTasksList");
      if (chBox) {
        chBox.innerHTML = GW_CHALLENGE_MISSIONS.map(m => {
          const isClaimed = Boolean(st.claimed[m.id]);
          const unlocked = st.challenges >= m.reqCount;
          if (unlocked && !isClaimed) hasClaimable = true;
          const pct = Math.min(100, Math.round((st.challenges / m.reqCount) * 100));
          const progLabel = `${Math.min(st.challenges, m.reqCount)} / ${m.reqCount}`;

          const btnHtml = isClaimed
            ? `<span class="text-[10px] font-extrabold text-slate-400 bg-slate-800 px-2.5 py-1.5 rounded-lg shrink-0">✅ Claimed</span>`
            : (unlocked
                ? `<button type="button" onclick="claimDailyMission('${m.id}')" class="text-[11px] font-black bg-indigo-500 hover:bg-indigo-400 text-white px-2.5 py-1.5 rounded-lg shrink-0 cursor-pointer shadow animate-pulse">Claim +${m.coins}</button>`
                : `<span class="text-[10px] font-bold text-amber-300/80 bg-slate-800/90 border border-slate-700 px-2.5 py-1.5 rounded-lg shrink-0">+${m.coins}</span>`);

          return `
            <div class="bg-slate-900/90 border ${unlocked && !isClaimed ? 'border-indigo-500/45' : 'border-slate-800'} rounded-xl p-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1">
                  <p class="text-[11px] font-extrabold text-white truncate">${m.title}</p>
                  <span class="text-[10px] font-bold text-slate-400 shrink-0">${progLabel}</span>
                </div>
                <div class="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden mt-1.5">
                  <div class="h-full ${isClaimed ? 'bg-slate-500' : 'bg-gradient-to-r from-sky-400 to-indigo-400'}" style="width:${pct}%"></div>
                </div>
              </div>
              ${btnHtml}
            </div>`;
        }).join("");
      }

      const dot = document.getElementById("headerMissionDot");
      if (dot) dot.classList.toggle("hidden", !hasClaimable);
    }

    window.claimDailyMission = function(missionId) {
      const st = loadDailyMissionsState();
      if (st.claimed[missionId]) return;
      const mTime = GW_TIME_MISSIONS.find(x => x.id === missionId);
      const mCh = GW_CHALLENGE_MISSIONS.find(x => x.id === missionId);
      const m = mTime || mCh;
      if (!m) return;

      if (mTime && st.activeSec < mTime.reqSec) {
        showToast("This task is not unlocked yet.");
        return;
      }
      if (mCh && st.challenges < mCh.reqCount) {
        showToast("Complete the required challenge matches first.");
        return;
      }

      st.claimed[missionId] = true;
      saveDailyMissionsState(st);
      adjustPlayerCoins(m.coins, `🎉 ${m.title} Claimed! +${m.coins} Coins added!`);
      renderDailyMissionsUI();
    };

    // Track active playtime every 5 seconds while app is visible (auto-resets at midnight)
    setInterval(() => {
      if (document.hidden) return;
      const st = loadDailyMissionsState();
      st.activeSec += 5;
      saveDailyMissionsState(st);
      const modalOpen = document.getElementById("coinWalletModal") && !document.getElementById("coinWalletModal").classList.contains("hidden");
      if (modalOpen || st.activeSec % 15 === 0) {
        renderDailyMissionsUI();
      }
    }, 5000);


    // ==================== ZERO-LOAD DAILY PLAY STREAK (100% LOCAL) & WEEKLY TOP 10 LEADERBOARD ====================
    const GW_STREAK_KEY = "gw_daily_play_streak_v1";
    let gwWeeklyLbCache = { weekKey: "", ts: 0, items: [] };

    function getCurrentWeekKey() {
      const now = new Date();
      const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
      return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
    }

    function getYesterdayDateKey() {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function loadDailyPlayStreak() {
      try {
        const raw = localStorage.getItem(GW_STREAK_KEY);
        if (raw) {
          const p = JSON.parse(raw);
          const today = getTodayDateKey();
          const yest = getYesterdayDateKey();
          if (p.lastDate === today || p.lastDate === yest) {
            return { streak: Math.max(1, Number(p.streak) || 1), lastDate: p.lastDate };
          }
        }
      } catch (e) {}
      return { streak: 0, lastDate: "" };
    }

    function recordDailyGamePlayStreak() {
      const today = getTodayDateKey();
      const yest = getYesterdayDateKey();
      let st = loadDailyPlayStreak();
      if (st.lastDate !== today) {
        st.streak = (st.lastDate === yest) ? (st.streak + 1) : 1;
        st.lastDate = today;
        try { localStorage.setItem(GW_STREAK_KEY, JSON.stringify(st)); } catch (e) {}
        if (st.streak > 1) {
          showToast(`🔥 ${st.streak}-Day Play Streak active! Keep playing daily!`);
        }
      }
      updateDailyStreakUI();
      return st.streak;
    }

    function updateDailyStreakUI() {
      const st = loadDailyPlayStreak();
      const days = Math.max(1, st.streak || 1);
      const heroPill = document.getElementById("heroDailyStreakPill");
      if (heroPill) heroPill.innerHTML = `<span class="gw-ico gw-ico-sm text-orange-400">local_fire_department</span> ${days}d`;
      const lbDays = document.getElementById("lbMyStreakDays");
      if (lbDays) lbDays.innerText = String(days);
    }

    // Ultra-lightweight write: ONLY 1 tiny write (~70 bytes) when a player WINS a match! Zero listeners!
    async function recordWeeklyLeaderboardWin() {
      if (!currentUserUid) return;
      const weekKey = getCurrentWeekKey();
      const st = loadDailyPlayStreak();
      const safeName = String(playerName || "Player").slice(0, 24);
      const streakNum = Math.max(1, st.streak || 1);
      if (fsDb && gwCloudConfig.firestoreEnabled) {
        try {
          await setDoc(doc(fsDb, "weekly_leaderboard", weekKey, "players", currentUserUid), {
            uid: currentUserUid,
            name: safeName,
            wins: fsIncrement(1),
            streak: streakNum,
            ts: Date.now()
          }, { merge: true });
          gwWeeklyLbCache.ts = 0;
          return;
        } catch (e) {}
      }
      const entryRef = ref(db, `weekly_leaderboard/${weekKey}/${currentUserUid}`);
      try {
        await runTransaction(entryRef, (cur) => {
          const prevWins = (cur && Number(cur.wins)) ? Number(cur.wins) : 0;
          return { uid: currentUserUid, name: safeName, wins: prevWins + 1, streak: streakNum, ts: Date.now() };
        });
        gwWeeklyLbCache.ts = 0;
      } catch (e) {}
    }

    window.openWeeklyLeaderboardModal = async function(forceRefresh = false) {
      updateDailyStreakUI();
      const modal = document.getElementById("weeklyLeaderboardModal");
      const listEl = document.getElementById("weeklyLeaderboardList");
      const subEl = document.getElementById("weeklyLbSubtitle");
      const weekKey = getCurrentWeekKey();
      if (subEl) subEl.innerText = `Week ${weekKey} • Top 10 Players (Resets Weekly)`;
      if (modal) modal.classList.remove("hidden");

      const renderTop10 = (items) => {
        if (!listEl) return;
        if (!items.length) {
          listEl.innerHTML = `<div class="py-8 text-center space-y-1.5 text-slate-400">
            <div class="text-3xl">🏆</div>
            <p class="text-xs font-bold text-slate-200">This week's leaderboard is still empty</p>
            <p class="text-[11px] text-slate-500">Koi bhi match jeetein aur #1 rank par aayein!</p>
          </div>`;
          return;
        }
        const medals = ["🥇", "🥈", "🥉"];
        listEl.innerHTML = items.map((p, idx) => {
          const isMe = p.uid === currentUserUid;
          const rankBadge = idx < 3
            ? `<span class="text-lg w-7 text-center shrink-0">${medals[idx]}</span>`
            : `<span class="text-xs font-black text-slate-400 w-7 text-center shrink-0">#${idx + 1}</span>`;
          return `
          <div class="bg-slate-900/90 border ${isMe ? 'border-amber-400/50 bg-amber-500/10' : 'border-slate-800'} rounded-xl px-3 py-2.5 flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              ${rankBadge}
              <div class="min-w-0">
                <p class="text-xs font-extrabold ${isMe ? 'text-amber-300' : 'text-white'} truncate">${escapeHTML(p.name || "Player")} ${isMe ? '(You)' : ''}</p>
                <p class="text-[10px] text-orange-300 font-semibold">🔥 ${Math.max(1, Number(p.streak) || 1)}d streak</p>
              </div>
            </div>
            <span class="text-xs font-black text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 rounded-lg shrink-0">${Number(p.wins) || 0} Wins</span>
          </div>`;
        }).join("");
      };

      // Use 2-minute local cache to keep Firebase reads near ZERO!
      if (!forceRefresh && gwWeeklyLbCache.weekKey === weekKey && (Date.now() - gwWeeklyLbCache.ts < 120000)) {
        renderTop10(gwWeeklyLbCache.items);
        return;
      }

      if (listEl) listEl.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">Loading Top 10...</p>`;
      try {
        let arr = [];
        let loadedFromFs = false;
        if (fsDb && gwCloudConfig.firestoreEnabled) {
          try {
            const q = fsQuery(collection(fsDb, "weekly_leaderboard", weekKey, "players"), fsOrderBy("wins", "desc"), fsLimit(10));
            const fsSnap = await getDocs(q);
            if (fsSnap && !fsSnap.empty) {
              fsSnap.forEach(d => {
                const v = d.data();
                if (v && v.wins) arr.push(v);
              });
              loadedFromFs = true;
            }
          } catch (e) {}
        }
        if (!loadedFromFs) {
          // v67 FIX: gtk-style key order made limitToLast(50) drop players at random once a week
          // crossed 50 entries. Read the whole (tiny) week node so the real Top 10 always shows.
          const snap = await get(ref(db, `weekly_leaderboard/${weekKey}`));
          if (snap && snap.exists()) {
            snap.forEach(c => {
              const v = c.val();
              if (v && v.wins) arr.push(v);
            });
          }
        }
        arr.sort((a, b) => (Number(b.wins) - Number(a.wins)) || (Number(b.streak) - Number(a.streak)));
        const top10 = arr.slice(0, 10);
        gwWeeklyLbCache = { weekKey, ts: Date.now(), items: top10 };
        renderTop10(top10);
      } catch (e) {
        if (listEl) listEl.innerHTML = `<p class="text-xs text-rose-400 text-center py-6">Could not load leaderboard right now.</p>`;
      }
    };

    window.closeWeeklyLeaderboardModal = function() {
      const m = document.getElementById("weeklyLeaderboardModal");
      if (m) m.classList.add("hidden");
    };

    updateDailyStreakUI();


    // ==================== SMOOTH PULL-TO-REFRESH GESTURE (TOP STRETCH) ====================
    (function initPullToRefresh() {
      let startY = 0;
      let pulling = false;
      let pullDist = 0;
      let holdReady = false;
      let holdTimer = null;
      const THRESHOLD = 82;
      const HOLD_MS = 450;

      function clearHold() {
        holdReady = false;
        if (holdTimer) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
      }

      function isPullAllowed(target) {
        if ((window.scrollY || document.documentElement.scrollTop || 0) > 2) return false;
        if (target && target.closest) {
          const innerScroll = target.closest(".gw-chat-scroll, .smooth-scroll");
          if (innerScroll && innerScroll.scrollTop > 2) return false;
        }
        const gm = document.getElementById("gameModal");
        if (gm && !gm.classList.contains("hidden")) return false;
        const ct = document.getElementById("chatsThreadScreen");
        if (ct && !ct.classList.contains("hidden")) return false;
        const adm = document.getElementById("adminFullScreenWindow");
        if (adm && !adm.classList.contains("hidden")) return false;
        return true;
      }

      function updatePill(dist, releasing = false) {
        const pill = document.getElementById("gwPullRefreshPill");
        const icon = document.getElementById("gwPullRefreshIcon");
        const txt = document.getElementById("gwPullRefreshText");
        if (!pill) return;
        if (dist <= 6 && !releasing) {
          pill.style.opacity = "0";
          pill.style.transform = "translate(-50%, -60px)";
          return;
        }
        const clamped = Math.min(96, dist);
        pill.style.opacity = String(Math.min(1, clamped / 45));
        pill.style.transform = `translate(-50%, ${Math.round(clamped * 0.65)}px)`;
        if (releasing) {
          if (icon) icon.innerText = "🔄";
          if (txt) txt.innerText = "Refreshing...";
        } else if (dist >= THRESHOLD && holdReady) {
          if (icon) icon.innerText = "↻";
          if (txt) txt.innerText = "Release to refresh";
        } else {
          if (icon) icon.innerText = "↓";
          if (txt) txt.innerText = "Pull to refresh";
        }
      }

      window.addEventListener("touchstart", (e) => {
        clearHold();
        if (!e.touches || e.touches.length !== 1 || !isPullAllowed(e.target)) return;
        startY = e.touches[0].clientY;
        pulling = true;
        pullDist = 0;
      }, { passive: true });

      window.addEventListener("touchmove", (e) => {
        if (!pulling || !e.touches || e.touches.length !== 1) return;
        if ((window.scrollY || 0) > 2) { pulling = false; clearHold(); updatePill(0); return; }
        const dy = e.touches[0].clientY - startY;
        if (dy > 14) {
          pullDist = Math.min(120, dy * 0.6);
          if (pullDist >= THRESHOLD) {
            if (!holdTimer && !holdReady) {
              holdTimer = setTimeout(() => {
                holdTimer = null;
                if (pulling && pullDist >= THRESHOLD) {
                  holdReady = true;
                  updatePill(pullDist, false);
                }
              }, HOLD_MS);
            }
          } else {
            clearHold();
          }
          updatePill(pullDist, false);
        } else {
          pullDist = 0;
          clearHold();
          updatePill(0, false);
        }
      }, { passive: true });

      window.addEventListener("touchend", () => {
        if (!pulling) return;
        pulling = false;
        const canRefresh = (pullDist >= THRESHOLD && holdReady);
        clearHold();
        if (canRefresh) {
          updatePill(70, true);
          setTimeout(() => window.location.reload(), 260);
        } else {
          updatePill(0, false);
        }
        pullDist = 0;
      }, { passive: true });
    })();


    // ==================== 20-LANGUAGE AUTO-MODERATION, 5-STRIKE MUTE & DEVICE BAN ENGINE ====================
    const GW_MOD_STATE_KEY = "gw_chat_mod_state_v1";
    const GW_MUTE_DURATION_MS = 24 * 60 * 60 * 1000; // 24 Hours
    let gwAutoModerationEnabled = true;
    let gwAdminMutedMap = {};
    let gwAdminDeviceBansMap = {};

    function loadLocalModState() {
      try {
        const raw = localStorage.getItem(GW_MOD_STATE_KEY);
        if (raw) {
          const p = JSON.parse(raw);
          return {
            strikes: Math.max(0, Math.floor(Number(p.strikes) || 0)),
            mutedUntil: Math.max(0, Number(p.mutedUntil) || 0),
            muteCount: Math.max(0, Math.floor(Number(p.muteCount) || 0)),
            deviceBanned: Boolean(p.deviceBanned)
          };
        }
      } catch (e) {}
      return { strikes: 0, mutedUntil: 0, muteCount: 0, deviceBanned: false };
    }

    function saveLocalModState(st) {
      try { localStorage.setItem(GW_MOD_STATE_KEY, JSON.stringify(st)); } catch (e) {}
    }

    function formatMuteRemaining(ms) {
      const totalMins = Math.max(1, Math.ceil(ms / 60000));
      const hrs = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
    }

    function enforcePermanentDeviceBanUI(reasonText) {
      const ov = document.getElementById("userBanOverlay");
      const rEl = document.getElementById("userBanReasonText");
      const cEl = document.getElementById("userBanCountdownText");
      if (rEl) rEl.innerText = reasonText || "This device is permanently banned for repeated policy violations.";
      if (cEl) cEl.innerText = "Permanent Device Ban";
      if (ov) ov.classList.remove("hidden");
    }

    function showModerationPolicyNotice(strikeNum, isMutedNow) {
      const m = document.getElementById("gwModerationNoticeModal");
      const ic = document.getElementById("gwModNoticeIcon");
      const pill = document.getElementById("gwModStrikePill");
      const title = document.getElementById("gwModNoticeTitle");
      const body = document.getElementById("gwModNoticeBody");
      const warn = document.getElementById("gwModNoticeWarning");
      if (!m) return;
      if (isMutedNow) {
        if (ic) ic.innerText = "🔇";
        if (pill) pill.innerText = "STRIKE 5 / 5 • 24H MUTED";
        if (title) title.innerText = "Chat Muted for 24 Hours";
        if (body) body.innerText = "You have violated the GameWise Community Policy five times, so your chat is muted for 24 hours.";
        if (warn) warn.innerText = "Warning: one more violation after this mute permanently bans the device.";
      } else {
        if (ic) ic.innerText = "⚠️";
        if (pill) pill.innerText = `STRIKE ${strikeNum} / 5`;
        if (title) title.innerText = "Don't Use This Word on GameWise";
        if (body) body.innerText = "This message contained language that breaks the GameWise Community Policy, so it was censored.";
        if (warn) warn.innerText = `${5 - strikeNum} more strike${(5 - strikeNum) === 1 ? "" : "s"} will auto-mute your chat for 24 hours.`;
      }
      m.classList.remove("hidden");
    }

    // Main zero-DB-load gatekeeper called by Private Chat, Global Lounge Chat, and Room Match Chat!
    function moderateOutgoingChatText(rawText) {
      if (!gwAutoModerationEnabled || isOwnerVerified) {
        return { allowed: true, text: rawText };
      }

      const st = loadLocalModState();
      const now = Date.now();

      // 1. Check permanent device ban
      if (st.deviceBanned || (deviceId && gwAdminDeviceBansMap[deviceId])) {
        enforcePermanentDeviceBanUI();
        return { allowed: false, text: "" };
      }

      // 2. Check active 24-hour chat mute (local OR remote admin mute)
      const remoteMute = currentUserUid && gwAdminMutedMap[currentUserUid];
      const effectiveMutedUntil = Math.max(st.mutedUntil || 0, Number(remoteMute && remoteMute.mutedUntil) || 0);
      if (effectiveMutedUntil > now) {
        showToast(`🔇 Chat Muted (${formatMuteRemaining(effectiveMutedUntil - now)} left) — Policy Violation.`);
        return { allowed: false, text: "" };
      } else if (st.mutedUntil > 0 && st.mutedUntil <= now) {
        // 24h mute finished — reset mute timestamp but keep muteCount >= 1 so repeat offense triggers Device Ban!
        st.mutedUntil = 0;
        st.strikes = 0;
        saveLocalModState(st);
      }

      // 2.5 Anti-Scam & Phishing Shield: block external links & phone numbers to protect player safety
      if (/(https?:\/\/|www\.|bit\.ly\/|t\.me\/|wa\.me\/|tinyurl\.com\/)/i.test(rawText) || /[6-9]\d{9}/.test(rawText.replace(/[\s\-]/g, ""))) {
        showToast("Links and phone numbers cannot be shared in chat.");
        return { allowed: false, text: "" };
      }

      // 3. Scan text locally using 20-language GameWiseModeration engine (<1ms, 0 Firebase reads!)
      const mod = window.GameWiseModeration;
      if (!mod || typeof mod.checkAndCensor !== "function") {
        return { allowed: true, text: rawText };
      }
      const res = mod.checkAndCensor(rawText);
      if (!res.flagged) {
        return { allowed: true, text: rawText };
      }

      // 4. Violation detected!
      // If user ALREADY served a 24-hour mute previously and violates AGAIN -> Permanent Device Ban!
      if (st.muteCount >= 1) {
        st.deviceBanned = true;
        saveLocalModState(st);
        if (deviceId) {
          set(ref(db, `device_bans/${deviceId}`), {
            deviceId,
            uid: currentUserUid || "",
            name: playerName || "Player",
            reason: "Repeated abusive language after 24h chat mute",
            ts: now
          }).catch(() => {});
        }
        enforcePermanentDeviceBanUI();
        return { allowed: false, text: "" };
      }

      // Increment strike (1 -> 5)
      st.strikes = (st.strikes || 0) + 1;
      if (st.strikes >= 5) {
        st.mutedUntil = now + GW_MUTE_DURATION_MS;
        st.muteCount = (st.muteCount || 0) + 1;
        saveLocalModState(st);
        if (currentUserUid) {
          set(ref(db, `chat_mutes/${currentUserUid}`), {
            uid: currentUserUid,
            deviceId: deviceId || "",
            name: playerName || "Player",
            strikes: st.strikes,
            mutedUntil: st.mutedUntil,
            ts: now
          }).catch(() => {});
        }
        showModerationPolicyNotice(5, true);
        return { allowed: false, text: "" };
      }

      // Strikes 1 to 4: Censor word & show Policy Violation Notice!
      saveLocalModState(st);
      showModerationPolicyNotice(st.strikes, false);
      return { allowed: true, text: res.censoredText };
    }

    function renderAdminModerationLists() {
      const toggleBtn = document.getElementById("adminAutoModToggleBtn");
      if (toggleBtn) {
        toggleBtn.innerText = gwAutoModerationEnabled ? "● ON" : "○ OFF";
        toggleBtn.className = gwAutoModerationEnabled
          ? "bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold px-3 py-1.5 rounded-xl shrink-0 cursor-pointer"
          : "bg-slate-700 hover:bg-slate-600 text-slate-200 text-[11px] font-extrabold px-3 py-1.5 rounded-xl shrink-0 cursor-pointer";
      }

      const now = Date.now();
      const mutedList = Object.values(gwAdminMutedMap || {}).filter(m => m && Number(m.mutedUntil || 0) > now);
      const mBadge = document.getElementById("adminMutedCountBadge");
      const mBox = document.getElementById("adminMutedPlayersList");
      if (mBadge) mBadge.innerText = `${mutedList.length} Muted`;
      if (mBox) {
        mBox.innerHTML = !mutedList.length
          ? `<p class="text-[11px] text-slate-500">No players currently muted.</p>`
          : mutedList.map(m => `
            <div class="bg-slate-900/90 border border-amber-500/30 rounded-xl p-2 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <p class="text-xs font-bold text-white truncate">🔇 ${escapeHTML(m.name || "Player")}</p>
                <p class="text-[10px] text-amber-300">${formatMuteRemaining(Number(m.mutedUntil) - now)} remaining</p>
              </div>
              <button type="button" onclick="adminUnmutePlayer('${escapeHTML(m.uid)}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-extrabold px-2.5 py-1 rounded-lg cursor-pointer shrink-0">🔊 Unmute</button>
            </div>`).join("");
      }

      const devBans = Object.values(gwAdminDeviceBansMap || {}).filter(b => b && b.deviceId);
      const dBadge = document.getElementById("adminDeviceBannedCountBadge");
      const dBox = document.getElementById("adminDeviceBannedList");
      if (dBadge) dBadge.innerText = `${devBans.length} Devices`;
      if (dBox) {
        dBox.innerHTML = !devBans.length
          ? `<p class="text-[11px] text-slate-500">No permanently banned devices.</p>`
          : devBans.map(b => `
            <div class="bg-slate-900/90 border border-rose-500/35 rounded-xl p-2 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <p class="text-xs font-bold text-white truncate">⛔ ${escapeHTML(b.name || "Player")}</p>
                <p class="text-[10px] text-rose-300 truncate">${escapeHTML(b.reason || "Device Banned")}</p>
              </div>
              <button type="button" onclick="adminUnbanDevice('${escapeHTML(b.deviceId)}')" class="bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-extrabold px-2.5 py-1 rounded-lg cursor-pointer shrink-0">🔓 Unban Device</button>
            </div>`).join("");
      }
    }

    window.toggleAdminAutoModeration = async function() {
      if (!isOwnerVerified) return;
      gwAutoModerationEnabled = !gwAutoModerationEnabled;
      if (window.GameWiseModeration) window.GameWiseModeration.setEnabled(gwAutoModerationEnabled);
      await set(ref(db, "admin_settings/autoModerationEnabled"), gwAutoModerationEnabled).catch(() => {});
      renderAdminModerationLists();
      showToast(gwAutoModerationEnabled ? "🛡️ Auto-Moderation ON!" : "⚠️ Auto-Moderation OFF.");
    };

    let gwAdminWhitelistedWords = [];
    try {
      const savedWl = safeGetStorage("gw_mod_whitelist_v1");
      if (savedWl) {
        gwAdminWhitelistedWords = savedWl.split(/[,\n]+/).map(x => x.trim().toLowerCase()).filter(x => x.length >= 1);
        if (window.GameWiseModeration && typeof window.GameWiseModeration.setWhitelistWords === "function") {
          window.GameWiseModeration.setWhitelistWords(gwAdminWhitelistedWords);
        }
      }
    } catch (e) {}

    if (fsDb && gwCloudConfig.firestoreEnabled) {
      getDoc(doc(fsDb, "admin_config", "moderation")).then((snap) => {
        if (snap && snap.exists()) {
          const d = snap.data() || {};
          if (Array.isArray(d.whitelistedWords) && d.whitelistedWords.length) {
            gwAdminWhitelistedWords = Array.from(new Set(gwAdminWhitelistedWords.concat(d.whitelistedWords.map(x => String(x || "").trim().toLowerCase()).filter(Boolean))));
            safeSetStorage("gw_mod_whitelist_v1", gwAdminWhitelistedWords.join(", "));
            if (window.GameWiseModeration && typeof window.GameWiseModeration.setWhitelistWords === "function") {
              window.GameWiseModeration.setWhitelistWords(gwAdminWhitelistedWords);
            }
            renderAdminWhitelistedWordsUI();
          }
          if (typeof d.customBlockedWords === "string" && d.customBlockedWords.trim()) {
            if (window.GameWiseModeration) window.GameWiseModeration.setCustomWords(d.customBlockedWords);
            const inp = document.getElementById("adminCustomBadWordsInput");
            if (inp && document.activeElement !== inp) inp.value = d.customBlockedWords;
          }
        }
      }).catch(() => {});
    }

    function renderAdminWhitelistedWordsUI() {
      const box = document.getElementById("adminWhitelistedWordsList");
      if (!box) return;
      if (!gwAdminWhitelistedWords.length) {
        box.innerHTML = `<span class="text-[10px] text-slate-500">No removed/allowed words yet.</span>`;
        return;
      }
      box.innerHTML = gwAdminWhitelistedWords.map((w, idx) => `
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-200 text-[10px] font-bold">
          <span>${escapeHTML(w)}</span>
          <button type="button" onclick="restoreAdminModerationWord(${idx})" title="Undo" class="text-rose-300 hover:text-white font-black cursor-pointer leading-none">×</button>
        </span>
      `).join("");
    }

    function persistModerationListsToCloud(customWordsStr, whitelistArr) {
      safeSetStorage("gw_mod_whitelist_v1", (whitelistArr || []).join(", "));
      if (typeof customWordsStr === "string") {
        safeSetStorage("gw_mod_custom_bad_v1", customWordsStr);
      }
      if (fsDb && gwCloudConfig.firestoreEnabled) {
        const fsPayload = { whitelistedWords: whitelistArr || [], updatedAt: Date.now() };
        if (typeof customWordsStr === "string") fsPayload.customBlockedWords = customWordsStr;
        setDoc(doc(fsDb, "admin_config", "moderation"), fsPayload, { merge: true }).catch(() => {});
      }
      set(ref(db, "admin_settings/whitelistedWords"), (whitelistArr || []).join(", ")).catch(() => {});
      if (typeof customWordsStr === "string") {
        set(ref(db, "admin_settings/customBlockedWords"), customWordsStr).catch(() => {});
      }
    }

    window.saveAdminCustomBadWords = function() {
      if (!isOwnerVerified) return;
      const inp = document.getElementById("adminCustomBadWordsInput");
      const val = inp ? inp.value.trim() : "";
      if (window.GameWiseModeration) window.GameWiseModeration.setCustomWords(val);
      persistModerationListsToCloud(val, gwAdminWhitelistedWords);
      showToast("✅ Custom blocked words saved live!");
    };

    window.removeWordFromAdminModeration = function() {
      if (!isOwnerVerified) return;
      const inp = document.getElementById("adminRemoveModWordInput");
      const raw = inp ? inp.value.trim() : "";
      if (!raw) {
        showToast("Enter a word to remove from moderation.");
        return;
      }
      const incoming = raw.split(/[,\n]+/).map(w => w.trim().toLowerCase()).filter(w => w.length >= 1);
      if (!incoming.length) return;

      let nextBadStr = undefined;
      const badInp = document.getElementById("adminCustomBadWordsInput");
      if (badInp && badInp.value.trim()) {
        const filteredBad = badInp.value
          .split(/[,\n]+/)
          .map(x => x.trim())
          .filter(x => x && !incoming.includes(x.toLowerCase()));
        nextBadStr = filteredBad.join(", ");
        badInp.value = nextBadStr;
        if (window.GameWiseModeration) window.GameWiseModeration.setCustomWords(nextBadStr);
      }

      const merged = Array.from(new Set(gwAdminWhitelistedWords.concat(incoming)));
      gwAdminWhitelistedWords = merged;
      if (window.GameWiseModeration && typeof window.GameWiseModeration.setWhitelistWords === "function") {
        window.GameWiseModeration.setWhitelistWords(merged);
      }
      if (inp) inp.value = "";
      renderAdminWhitelistedWordsUI();
      persistModerationListsToCloud(nextBadStr, merged);
      showToast("✅ Word permanently removed from moderation!");
    };

    window.restoreAdminModerationWord = function(idx) {
      if (!isOwnerVerified) return;
      gwAdminWhitelistedWords = gwAdminWhitelistedWords.filter((_, i) => i !== idx);
      if (window.GameWiseModeration && typeof window.GameWiseModeration.setWhitelistWords === "function") {
        window.GameWiseModeration.setWhitelistWords(gwAdminWhitelistedWords);
      }
      renderAdminWhitelistedWordsUI();
      persistModerationListsToCloud(undefined, gwAdminWhitelistedWords);
      showToast("🔄 Word restored to moderation filter.");
    };

    window.adminUnmutePlayer = async function(uid) {
      if (!isOwnerVerified || !uid) return;
      await remove(ref(db, `chat_mutes/${uid}`)).catch(() => {});
      showToast("🔊 Player unmuted!");
    };

    window.adminUnbanDevice = async function(devId) {
      if (!isOwnerVerified || !devId) return;
      await remove(ref(db, `device_bans/${devId}`)).catch(() => {});
      showToast("🔓 Device unbanned!");
    };

    // Listen to lightweight admin moderation settings, mutes & device bans
    onValue(ref(db, "admin_settings/autoModerationEnabled"), (snap) => {
      if (snap && snap.exists()) gwAutoModerationEnabled = snap.val() !== false;
      if (window.GameWiseModeration) window.GameWiseModeration.setEnabled(gwAutoModerationEnabled);
      renderAdminModerationLists();
    }, () => {});

    onValue(ref(db, "admin_settings/customBlockedWords"), (snap) => {
      const v = (snap && snap.exists()) ? String(snap.val() || "") : "";
      if (window.GameWiseModeration) window.GameWiseModeration.setCustomWords(v);
      const inp = document.getElementById("adminCustomBadWordsInput");
      if (inp && document.activeElement !== inp) inp.value = v;
    }, () => {});

    onValue(ref(db, "admin_settings/whitelistedWords"), (snap) => {
      if (!snap || !snap.exists()) {
        renderAdminWhitelistedWordsUI();
        return;
      }
      const v = String(snap.val() || "");
      const cloudArr = v.split(/[,\n]+/).map(x => x.trim().toLowerCase()).filter(x => x.length >= 1);
      if (cloudArr.length) {
        gwAdminWhitelistedWords = Array.from(new Set(gwAdminWhitelistedWords.concat(cloudArr)));
        safeSetStorage("gw_mod_whitelist_v1", gwAdminWhitelistedWords.join(", "));
      }
      if (window.GameWiseModeration && typeof window.GameWiseModeration.setWhitelistWords === "function") {
        window.GameWiseModeration.setWhitelistWords(gwAdminWhitelistedWords);
      }
      renderAdminWhitelistedWordsUI();
    }, () => {});

    onValue(ref(db, "chat_mutes"), (snap) => {
      gwAdminMutedMap = (snap && snap.exists()) ? snap.val() : {};
      // If admin unmuted current user, clear local mute flag cleanly
      if (currentUserUid && !gwAdminMutedMap[currentUserUid]) {
        const st = loadLocalModState();
        if (st.mutedUntil > Date.now()) {
          st.mutedUntil = 0;
          st.strikes = 0;
          saveLocalModState(st);
        }
      }
      renderAdminModerationLists();
    }, () => {});

    onValue(ref(db, "device_bans"), (snap) => {
      gwAdminDeviceBansMap = (snap && snap.exists()) ? snap.val() : {};
      if (deviceId && gwAdminDeviceBansMap[deviceId] && !isOwnerVerified) {
        enforcePermanentDeviceBanUI(gwAdminDeviceBansMap[deviceId].reason);
      } else if (deviceId && !gwAdminDeviceBansMap[deviceId]) {
        const st = loadLocalModState();
        if (st.deviceBanned) {
          st.deviceBanned = false;
          st.muteCount = 0;
          st.strikes = 0;
          saveLocalModState(st);
        }
      }
      renderAdminModerationLists();
    }, () => {});


    window.saveAdminCloudConfig = async function() {
      if (!isOwnerVerified) return;
      const cn = (document.getElementById("adminCloudNameInput")?.value || "").trim() || "grakii2a";
      const pr = (document.getElementById("adminCloudPresetInput")?.value || "").trim() || "gamewise_icons";
      gwCloudConfig.cloudName = cn;
      gwCloudConfig.uploadPreset = pr;
      await set(ref(db, "admin_settings/cloudConfig"), { cloudName: cn, uploadPreset: pr, updatedAt: Date.now() }).catch(() => {});
      showToast(`☁️ Cloudinary (${cn} / ${pr}) saved live!`);
    };

    onValue(ref(db, "admin_settings/cloudConfig"), (snap) => {
      if (snap && snap.exists()) {
        const c = snap.val();
        if (c && c.cloudName) gwCloudConfig.cloudName = String(c.cloudName).trim();
        if (c && c.uploadPreset) gwCloudConfig.uploadPreset = String(c.uploadPreset).trim();
        const cnEl = document.getElementById("adminCloudNameInput");
        const prEl = document.getElementById("adminCloudPresetInput");
        if (cnEl && document.activeElement !== cnEl) cnEl.value = gwCloudConfig.cloudName;
        if (prEl && document.activeElement !== prEl) prEl.value = gwCloudConfig.uploadPreset;
      }
    }, () => {});


    // ==================== PLAYER PROFILE (CLOUDINARY AVATAR + FIRESTORE BIO) & USER SAFETY ====================
    gwPlayerAvatarUrl = safeGetStorage("gw_player_avatar_v1") || "";
    gwPlayerBio = safeGetStorage("gw_player_bio_v1") || "";
    gwPrivacyBlockFriendReqs = safeGetStorage("gw_privacy_block_reqs_v1") === "1";
    gwPrivacyHideProfileFromStrangers = safeGetStorage("gw_privacy_hide_strangers_v2") === "1"; // Default OFF (visible to everyone)

    // 60-Day Inactive DP Auto-Reset (Zero server load)
    (function checkSixtyDayInactiveDpReset() {
      const NOW = Date.now();
      const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
      const lastSeen = Number(safeGetStorage("gw_last_active_ts_v1") || 0);
      if (lastSeen > 0 && (NOW - lastSeen) >= SIXTY_DAYS_MS && gwPlayerAvatarUrl) {
        gwPlayerAvatarUrl = "";
        safeSetStorage("gw_player_avatar_v1", "");
      }
      safeSetStorage("gw_last_active_ts_v1", String(NOW));
    })();

    function sanitizeSafeAvatarUrl(url) {
      const s = String(url || "").trim();
      if (!s) return "";
      if (/^https:\/\/(res\.cloudinary\.com|lh3\.googleusercontent\.com)\//i.test(s)) return s;
      if (/^data:image\/(png|jpeg|webp);base64,/i.test(s) && s.length < 48000) return s;
      return "";
    }

    function renderProfileAvatarIntoEl(el, avatarUrl, fallbackName) {
      if (!el) return;
      const safe = sanitizeSafeAvatarUrl(avatarUrl);
      if (safe) {
        el.innerHTML = `<img src="${escapeHTML(safe)}" alt="Avatar" class="w-full h-full object-cover rounded-full" />`;
      } else {
        const init = String(fallbackName || "P").trim().charAt(0).toUpperCase() || "P";
        el.textContent = init;
      }
    }

    window.handlePlayerAvatarUpload = async function(event) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const statusEl = document.getElementById("playerAvatarUploadStatus");
      if (statusEl) statusEl.innerText = "Uploading profile photo...";
      try {
        const compressed = await compressIconFileToDataUrl(file);
        const uploaded = await uploadCompressedIconToCloudinary(compressed);
        const finalUrl = uploaded.viaCloudinary
          ? uploaded.url.replace("w_256,c_limit", "w_160,h_160,c_fill,g_face")
          : uploaded.url;
        gwPlayerAvatarUrl = sanitizeSafeAvatarUrl(finalUrl);
        safeSetStorage("gw_player_avatar_v1", gwPlayerAvatarUrl);
        renderProfileAvatarIntoEl(document.getElementById("playerProfileAvatarPreview"), gwPlayerAvatarUrl, playerName);
        updateHeaderPlayerTagUI();
        if (currentUserUid && fsDb && gwCloudConfig.firestoreEnabled) {
          setDoc(doc(fsDb, "registered_players", currentUserUid), {
            uid: currentUserUid,
            name: playerName,
            avatarUrl: gwPlayerAvatarUrl,
            bio: gwPlayerBio,
            updatedAt: Date.now()
          }, { merge: true }).catch(() => {});
        }
        if (deviceId && currentUserUid) {
          update(ref(db, `presence/${deviceId}`), { avatarUrl: gwPlayerAvatarUrl, ts: Date.now() }).catch(() => {});
        }
        if (statusEl) statusEl.innerText = "✅ Profile photo updated!";
        showToast("🖼️ Profile photo updated!");
      } catch (err) {
        if (statusEl) statusEl.innerText = "⚠️ Upload failed — try a smaller image";
        showToast("⚠️ Could not upload photo.");
      }
    };

    window.togglePrivacyBlockRequests = function() {
      gwPrivacyBlockFriendReqs = !gwPrivacyBlockFriendReqs;
      safeSetStorage("gw_privacy_block_reqs_v1", gwPrivacyBlockFriendReqs ? "1" : "0");
      updatePrivacyControlsUI();
      if (currentUserUid) {
        set(ref(db, `user_privacy/${currentUserUid}/blockFriendReqs`), gwPrivacyBlockFriendReqs).catch(() => {});
      }
      showToast(gwPrivacyBlockFriendReqs ? "🔒 New friend requests blocked for your safety." : "✅ Friend requests allowed.");
    };

    function updatePrivacyControlsUI() {
      const btn = document.getElementById("privacyBlockReqsBtn");
      if (!btn) return;
      if (gwPrivacyBlockFriendReqs) {
        btn.innerText = "🔒 Blocked";
        btn.className = "text-[10px] font-extrabold px-2.5 py-1 rounded-lg bg-rose-600/25 text-rose-300 border border-rose-500/40 cursor-pointer shrink-0";
      } else {
        btn.innerText = "Allow All";
        btn.className = "text-[10px] font-extrabold px-2.5 py-1 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/35 cursor-pointer shrink-0";
      }
    }



    // ==================== ZERO-DB-LOAD NOTIFICATION SYSTEM (MESSAGES, FRIEND REQUESTS, CHALLENGES) ====================
    gwNotificationsEnabled = safeGetStorage("gw_notifs_enabled_v1") !== "0";

    function updateNotifToggleUI(animateChange = false) {
      const pill = document.getElementById("menuNotifStatusPill");
      const bellBtn = document.getElementById("chatsNotifBellBtn");
      const bellIcon = document.getElementById("chatsNotifBellIcon");
      const perm = (typeof Notification !== "undefined") ? Notification.permission : "default";
      const isOn = gwNotificationsEnabled && perm !== "denied";
      if (pill) {
        pill.innerText = isOn ? (perm === "granted" ? "● ON (OS)" : "● ON") : "🔇 MUTED";
        pill.className = isOn
          ? "text-[10px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded font-extrabold transition-all duration-200"
          : "text-[10px] bg-rose-500/20 text-rose-300 px-1.5 py-0.5 rounded font-bold transition-all duration-200";
      }
      if (bellIcon) {
        bellIcon.textContent = isOn ? "notifications_active" : "notifications_off";
      }
      if (bellBtn) {
        bellBtn.className = isOn
          ? "w-8 h-8 rounded-full bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/45 text-sky-300 flex items-center justify-center cursor-pointer transition-all"
          : "w-8 h-8 rounded-full bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-300 flex items-center justify-center cursor-pointer transition-all";
        if (animateChange) {
          bellBtn.classList.remove("gw-notif-anim-unmute", "gw-notif-anim-mute");
          void bellBtn.offsetWidth;
          bellBtn.classList.add(isOn ? "gw-notif-anim-unmute" : "gw-notif-anim-mute");
        }
      }
    }

    function unlockSharedAudioContext() {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!gwSharedAudioCtx) gwSharedAudioCtx = new AC();
        if (gwSharedAudioCtx.state === "suspended") {
          gwSharedAudioCtx.resume().catch(() => {});
        }
        return gwSharedAudioCtx;
      } catch (e) { return null; }
    }
    window.addEventListener("pointerdown", unlockSharedAudioContext, { once: true, passive: true });
    window.addEventListener("touchstart", unlockSharedAudioContext, { once: true, passive: true });

    function playNotificationChime(kind) {
      try {
        const ctx = unlockSharedAudioContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        const notes = kind === "challenge"
          ? [659.25, 880, 1046.5]   // E5 -> A5 -> C6 energetic challenge chime
          : (kind === "request"
              ? [523.25, 659.25, 783.99] // C5 -> E5 -> G5 pleasant friend request chime
              : [587.33, 880]);          // D5 -> A5 crisp message chime
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          const t0 = now + idx * 0.085;
          osc.frequency.setValueAtTime(freq, t0);
          gain.gain.setValueAtTime(0.001, t0);
          gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t0);
          osc.stop(t0 + 0.24);
        });
      } catch (e) {}
    }

    window.gwHideLiveNotifBanner = function() {
      const b = document.getElementById("gwLiveNotifBanner");
      if (b) b.classList.add("hidden");
      if (gwLiveNotifTimer) { clearTimeout(gwLiveNotifTimer); gwLiveNotifTimer = null; }
    };

    window.gwHandleLiveNotifTap = function() {
      const fn = gwLiveNotifAction;
      window.gwHideLiveNotifBanner();
      if (typeof fn === "function") {
        try { fn(); } catch (e) {}
      }
    };

    window.toggleGameWiseNotifications = async function() {
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        try {
          const perm = await Notification.requestPermission();
          if (perm === "granted") {
            gwNotificationsEnabled = true;
            safeSetStorage("gw_notifs_enabled_v1", "1");
            updateNotifToggleUI(true);
            playNotificationChime("message");
            showToast("🔔 Notifications enabled! Messages, Requests & Challenges alerts ON.");
            return;
          }
        } catch (e) {}
      }
      gwNotificationsEnabled = !gwNotificationsEnabled;
      safeSetStorage("gw_notifs_enabled_v1", gwNotificationsEnabled ? "1" : "0");
      updateNotifToggleUI(true);
      if (gwNotificationsEnabled) {
        unlockSharedAudioContext();
        playNotificationChime("message");
        showToast("🔔 Notifications Unmuted & Active!");
      } else {
        showToast("🔕 Notifications Muted.");
      }
    };

    async function gwDispatchNotification({ type, title, body, tag, onTap }) {
      if (!gwNotificationsEnabled) return;
      playNotificationChime(type);

      // 1. Show sleek In-App Liquid Glass Notification Banner (1-tap action!)
      const b = document.getElementById("gwLiveNotifBanner");
      const ic = document.getElementById("gwLiveNotifIcon");
      const tEl = document.getElementById("gwLiveNotifTitle");
      const bEl = document.getElementById("gwLiveNotifBody");
      if (b && tEl && bEl) {
        if (ic) {
          ic.textContent = type === "challenge" ? "swords" : (type === "request" ? "person_add" : "chat_bubble");
        }
        tEl.innerText = title || "GameWise";
        bEl.innerText = body || "";
        gwLiveNotifAction = onTap || null;
        b.classList.remove("hidden");
        if (gwLiveNotifTimer) clearTimeout(gwLiveNotifTimer);
        gwLiveNotifTimer = setTimeout(() => { window.gwHideLiveNotifBanner(); }, 5000);
      }

      // 2. Fire Real Android / Browser OS System Notification (when permission granted)
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        const notifOpts = {
          body: body || "",
          icon: "./icons/icon-192.png",
          badge: "./icons/icon-192.png",
          tag: tag || `gw-${type || "info"}`,
          renotify: true,
          vibrate: type === "challenge" ? [140, 60, 140] : [90]
        };
        try {
          if (navigator.serviceWorker) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg && typeof reg.showNotification === "function") {
              await reg.showNotification(title || "GameWise", notifOpts);
              return;
            }
          }
          new Notification(title || "GameWise", notifOpts);
        } catch (e) {}
      }
    }

    updateNotifToggleUI();



    // ==================== SINGLE-STEP PHONE BACK BUTTON NAVIGATION (popstate STACK) ====================
    (function initSingleStepBackNavigation() {
      let currentTabName = "arcade";
      let handlingPop = false;

      function pushBackStep(label) {
        if (handlingPop) return;
        try {
          window.history.pushState({ gwStep: label, ts: Date.now() }, "");
        } catch (e) {}
      }

      // Wrap key navigation & modal openers so every screen pushes a single back step
      const origSwitchTab = window.switchTab;
      if (typeof origSwitchTab === "function") {
        window.switchTab = function(tab) {
          if (!handlingPop && tab && tab !== currentTabName && tab !== "arcade") {
            pushBackStep("tab_" + tab);
          }
          currentTabName = tab || "arcade";
          return origSwitchTab.apply(this, arguments);
        };
      }

      const hookTargets = [
        "openPrivateChat", "openChatsRequestsScreen", "openCoinWalletModal",
        "openWeeklyLeaderboardModal", "openNameEditModal", "openChallengeGamePicker", "openDpLightbox", "openPublicPlayerProfile",
        "openReportFriendModal", "openAdminWindowModal", "openDeveloperProfileWindow",
        "openRoomCodeModal", "startMatchmaking", "openSettingsModal", "openGemsComingSoonModal", "openFilterCameraModal", "openBlockedPlayersManager", "openPrivacyPolicyModal", "openSupportModal"
      ];
      hookTargets.forEach(fnName => {
        const orig = window[fnName];
        if (typeof orig === "function") {
          window[fnName] = function() {
            pushBackStep(fnName);
            return orig.apply(this, arguments);
          };
        }
      });

      function isVisible(id) {
        const el = document.getElementById(id);
        return Boolean(el && !el.classList.contains("hidden"));
      }

      window.addEventListener("popstate", () => {
        handlingPop = true;
        try {
          // Close topmost visible screen/modal one step at a time!
          if (isVisible("gwSupportModal")) {
            if (typeof window.closeSupportModal === "function") window.closeSupportModal();
            else document.getElementById("gwSupportModal").classList.add("hidden");
          } else if (isVisible("gwPrivacyPolicyModal")) {
            if (typeof window.closePrivacyPolicyModal === "function") window.closePrivacyPolicyModal();
            else document.getElementById("gwPrivacyPolicyModal").classList.add("hidden");
          } else if (isVisible("gwFilterCameraModal")) {
            if (typeof window.closeFilterCameraModal === "function") window.closeFilterCameraModal();
            else document.getElementById("gwFilterCameraModal").classList.add("hidden");
          } else if (isVisible("gwBlockedPlayersModal")) {
            if (typeof window.closeBlockedPlayersManager === "function") window.closeBlockedPlayersManager();
            else document.getElementById("gwBlockedPlayersModal").classList.add("hidden");
          } else if (isVisible("gwGemsComingSoonModal")) {
            if (typeof window.closeGemsComingSoonModal === "function") window.closeGemsComingSoonModal();
            else document.getElementById("gwGemsComingSoonModal").classList.add("hidden");
          } else if (isVisible("gwSettingsModal")) {
            if (typeof window.closeSettingsModal === "function") window.closeSettingsModal();
            else document.getElementById("gwSettingsModal").classList.add("hidden");
          } else if (isVisible("gwDpLightboxModal")) {
            if (typeof window.closeDpLightbox === "function") window.closeDpLightbox();
          } else if (isVisible("gwPublicPlayerProfileModal")) {
            if (typeof window.closePublicPlayerProfileModal === "function") window.closePublicPlayerProfileModal();
          } else if (isVisible("gwModerationNoticeModal")) {
            document.getElementById("gwModerationNoticeModal").classList.add("hidden");
          } else if (isVisible("gwRewardedAdOverlay")) {
            if (typeof window.closeRewardedAdOverlayAndReturn === "function") window.closeRewardedAdOverlayAndReturn();
            else document.getElementById("gwRewardedAdOverlay").classList.add("hidden");
          } else if (isVisible("challengeGamePickerModal")) {
            if (typeof window.closeChallengePickerModal === "function") window.closeChallengePickerModal();
          } else if (isVisible("reportFriendModal")) {
            if (typeof window.closeReportFriendModal === "function") window.closeReportFriendModal();
          } else if (isVisible("devIconEditModal")) {
            if (typeof window.closeDevIconEditModal === "function") window.closeDevIconEditModal();
          } else if (isVisible("ownerDevRenameModal")) {
            if (typeof window.closeOwnerDevRenameModal === "function") window.closeOwnerDevRenameModal();
          } else if (isVisible("coinWalletModal")) {
            if (typeof window.closeCoinWalletModal === "function") window.closeCoinWalletModal();
          } else if (isVisible("weeklyLeaderboardModal")) {
            if (typeof window.closeWeeklyLeaderboardModal === "function") window.closeWeeklyLeaderboardModal();
          } else if (isVisible("playerNameModal")) {
            if (typeof window.closeNameEditModal === "function") window.closeNameEditModal();
          } else if (isVisible("roomCodeModal")) {
            if (typeof window.closeRoomCodeModal === "function") window.closeRoomCodeModal();
          } else if (isVisible("chatsThreadScreen")) {
            if (typeof window.backToChatsInbox === "function") window.backToChatsInbox();
          } else if (isVisible("chatsRequestsScreen")) {
            if (typeof window.backToChatsInbox === "function") window.backToChatsInbox();
          } else if (isVisible("gameModal")) {
            if (typeof window.closeGameModal === "function") window.closeGameModal();
          } else if (isVisible("adminFullScreenWindow")) {
            if (typeof window.closeAdminWindow === "function") window.closeAdminWindow();
          } else if (isVisible("developerProfileWindow")) {
            if (typeof window.closeDeveloperProfileWindow === "function") window.closeDeveloperProfileWindow();
          } else if (currentTabName !== "arcade") {
            window.switchTab("arcade");
          }
        } catch (e) {}
        setTimeout(() => { handlingPop = false; }, 50);
      });
    })();



    // ==================== DP ZOOM LIGHTBOX, 3-DOT MENU (REMOVE DP + HIDE FROM STRANGERS) & PUBLIC PROFILE ====================
    let gwPublicBioCache = {};
    let gwActivePublicProfileTarget = null;
    let gwStrangerBoxTimer = null;

    window.openDpLightbox = function(imgUrl, displayName) {
      const safe = sanitizeSafeAvatarUrl(imgUrl);
      if (!safe) return;
      const modal = document.getElementById("gwDpLightboxModal");
      const card = document.getElementById("gwDpLightboxCard");
      const img = document.getElementById("gwDpLightboxImg");
      const nameEl = document.getElementById("gwDpLightboxName");
      if (img) img.src = safe;
      if (nameEl) nameEl.innerText = displayName || "Profile Photo";
      if (card) {
        card.classList.remove("gw-dp-zoom-pop");
        void card.offsetWidth;
        card.classList.add("gw-dp-zoom-pop");
      }
      if (modal) modal.classList.remove("hidden");
    };

    window.closeDpLightbox = function(ev) {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
      const modal = document.getElementById("gwDpLightboxModal");
      if (modal) modal.classList.add("hidden");
    };

    window.handleOwnAvatarTap = function() {
      const menu = document.getElementById("playerProfileThreeDotMenu");
      if (menu) menu.classList.add("hidden");
      if (sanitizeSafeAvatarUrl(gwPlayerAvatarUrl)) {
        window.openDpLightbox(gwPlayerAvatarUrl, playerName);
      } else {
        const inp = document.getElementById("playerAvatarFileInput");
        if (inp) inp.click();
      }
    };

    window.togglePlayerProfileThreeDotMenu = function(ev) {
      if (ev) ev.stopPropagation();
      const menu = document.getElementById("playerProfileThreeDotMenu");
      if (!menu) return;
      updateHideStrangerMenuUI();
      menu.classList.toggle("hidden");
    };

    function updateHideStrangerMenuUI() {
      const pill = document.getElementById("hideStrangerMenuStatePill");
      if (!pill) return;
      pill.innerText = gwPrivacyHideProfileFromStrangers ? "ON" : "OFF";
      pill.className = gwPrivacyHideProfileFromStrangers
        ? "text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 shrink-0"
        : "text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0";
    }

    window.toggleHideProfileFromStrangers = function() {
      gwPrivacyHideProfileFromStrangers = !gwPrivacyHideProfileFromStrangers;
      safeSetStorage("gw_privacy_hide_strangers_v2", gwPrivacyHideProfileFromStrangers ? "1" : "0");
      updateHideStrangerMenuUI();
      if (deviceId && currentUserUid) {
        update(ref(db, `presence/${deviceId}`), {
          hideProfileFromStrangers: Boolean(gwPrivacyHideProfileFromStrangers),
          ts: Date.now()
        }).catch(() => {});
      }
      if (currentUserUid && fsDb && gwCloudConfig.firestoreEnabled) {
        setDoc(doc(fsDb, "registered_players", currentUserUid), {
          hideProfileFromStrangers: Boolean(gwPrivacyHideProfileFromStrangers),
          updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
      }
      showToast(gwPrivacyHideProfileFromStrangers
        ? "🔒 Profile hidden from strangers (ON)"
        : "🌐 Profile visible to online players (OFF)");
    };

    window.removeOwnProfileDp = async function() {
      const menu = document.getElementById("playerProfileThreeDotMenu");
      if (menu) menu.classList.add("hidden");
      gwPlayerAvatarUrl = "";
      safeSetStorage("gw_player_avatar_v1", "");
      const inp = document.getElementById("playerAvatarFileInput");
      if (inp) inp.value = "";
      renderProfileAvatarIntoEl(document.getElementById("playerProfileAvatarPreview"), "", playerName);
      updateHeaderPlayerTagUI();
      const statusEl = document.getElementById("playerAvatarUploadStatus");
      if (statusEl) statusEl.innerText = "Profile photo removed";
      if (deviceId && currentUserUid) {
        update(ref(db, `presence/${deviceId}`), { avatarUrl: "", ts: Date.now() }).catch(() => {});
      }
      if (currentUserUid && fsDb && gwCloudConfig.firestoreEnabled) {
        setDoc(doc(fsDb, "registered_players", currentUserUid), {
          avatarUrl: "",
          updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
      }
      showToast("🗑️ DP removed from your profile & database!");
    };

    function showStrangerPrivacyFrozenBox() {
      const box = document.getElementById("gwStrangerPrivacyBox");
      if (!box) return;
      box.classList.remove("hidden");
      if (gwStrangerBoxTimer) clearTimeout(gwStrangerBoxTimer);
      gwStrangerBoxTimer = setTimeout(() => { box.classList.add("hidden"); }, 2800);
    }

    window.openChatProfileRing = function(ev, btn) {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
      if (!btn || !btn.dataset) return;
      const uid = btn.dataset.uid || "";
      if (!uid) return;
      window.openPublicPlayerProfile(uid, {
        name: btn.dataset.name || "Player",
        avatarUrl: btn.dataset.avatar || "",
        roleBadge: btn.dataset.role || "player",
        isVerifiedBadge: btn.dataset.verified === "1"
      });
    };

    window.openPublicPlayerProfile = async function(targetUid, fallbackMeta) {
      if (!targetUid) return;
      if (targetUid === currentUserUid) {
        window.openNameEditModal();
        return;
      }
      const isFriend = Boolean(myFriendsMap[targetUid]);
      let p = (latestOnlineList || []).find(x => x && x.uid === targetUid)
        || (gwLatestOnlinePlayersList || []).find(x => x && x.uid === targetUid)
        || null;

      if (!p) {
        const fRec = myFriendsMap[targetUid] || {};
        const fb = (fallbackMeta && typeof fallbackMeta === "object") ? fallbackMeta : {};
        p = {
          uid: targetUid,
          name: fb.name || fRec.name || "Player",
          avatarUrl: sanitizeSafeAvatarUrl(fb.avatarUrl || fRec.avatarUrl || ""),
          roleBadge: fb.roleBadge || fRec.roleBadge || "player",
          isVerifiedBadge: Boolean(fb.isVerifiedBadge || fRec.isVerifiedBadge),
          hideProfileFromStrangers: false
        };
      }

      // If not currently in live online presence, check cached/Firestore privacy setting before opening for strangers
      let isHiddenFromStrangers = (p.hideProfileFromStrangers === true);
      if (!isFriend && fsDb && gwCloudConfig.firestoreEnabled && !((latestOnlineList || []).some(x => x && x.uid === targetUid))) {
        try {
          const cached = gwPublicBioCache[targetUid];
          if (cached && typeof cached.hideProfileFromStrangers === "boolean" && (Date.now() - cached.ts < 300000)) {
            isHiddenFromStrangers = cached.hideProfileFromStrangers;
          } else {
            const pSnap = await getDoc(doc(fsDb, "registered_players", targetUid));
            const pData = (pSnap && pSnap.exists()) ? pSnap.data() : {};
            isHiddenFromStrangers = (pData.hideProfileFromStrangers === true);
            if (!p.avatarUrl && pData.avatarUrl) p.avatarUrl = sanitizeSafeAvatarUrl(pData.avatarUrl);
            if (pData.name && (!p.name || p.name === "Player")) p.name = String(pData.name);
            gwPublicBioCache[targetUid] = {
              bio: String(pData.bio || "").trim(),
              hideProfileFromStrangers: isHiddenFromStrangers,
              ts: Date.now()
            };
          }
        } catch (e) {}
      }

      if (!isFriend && isHiddenFromStrangers) {
        showStrangerPrivacyFrozenBox();
        return;
      }

      gwActivePublicProfileTarget = p;
      const modal = document.getElementById("gwPublicPlayerProfileModal");
      const avEl = document.getElementById("pubProfAvatar");
      const nameEl = document.getElementById("pubProfName");
      const roleEl = document.getElementById("pubProfRole");
      const bioEl = document.getElementById("pubProfBio");
      const actEl = document.getElementById("pubProfActions");

      renderProfileAvatarIntoEl(avEl, p.avatarUrl, p.name);
      if (nameEl) nameEl.innerHTML = `${escapeHTML(p.name || "Player")} ${getPublicRoleBadgeHtml("", p.roleBadge, p.isVerifiedBadge, true)}`;
      if (roleEl) roleEl.innerText = isFriend ? "🤝 Friend • Online Now" : "● Online Now";
      if (bioEl) bioEl.innerText = "";

      if (actEl) {
        if (isFriend) {
          const cid = (myFriendsMap[targetUid] && myFriendsMap[targetUid].chatId) || [currentUserUid, targetUid].sort().join("_");
          actEl.innerHTML = `
            <button type="button" onclick="closePublicPlayerProfileModal(); openPrivateChat('${escapeHTML(targetUid)}', '${escapeHTML(p.name)}', '${escapeHTML(cid)}')" class="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold py-2.5 rounded-xl cursor-pointer">💬 Chat</button>
            <button type="button" onclick="closePublicPlayerProfileModal(); openChallengeGamePicker('${escapeHTML(targetUid)}', '${escapeHTML(p.name)}')" class="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold py-2.5 rounded-xl cursor-pointer">⚔️ Challenge</button>
          `;
        } else {
          actEl.innerHTML = `
            <button type="button" onclick="sendFriendRequest('${escapeHTML(targetUid)}', '${escapeHTML(p.name)}'); closePublicPlayerProfileModal();" class="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold py-2.5 rounded-xl cursor-pointer">+ Add Friend</button>
          `;
        }
      }
      if (modal) modal.classList.remove("hidden");

      // Fetch bio once with 5-minute client cache (almost zero DB reads!)
      const cached = gwPublicBioCache[targetUid];
      if (cached && (Date.now() - cached.ts < 300000)) {
        if (bioEl) bioEl.innerText = cached.bio ? `"${cached.bio}"` : "";
        return;
      }
      if (fsDb && gwCloudConfig.firestoreEnabled) {
        try {
          const dSnap = await getDoc(doc(fsDb, "registered_players", targetUid));
          const d = (dSnap && dSnap.exists()) ? dSnap.data() : {};
          const bioTxt = String(d.bio || "").trim();
          gwPublicBioCache[targetUid] = { bio: bioTxt, hideProfileFromStrangers: (d.hideProfileFromStrangers === true), ts: Date.now() };
          if (bioEl && gwActivePublicProfileTarget && gwActivePublicProfileTarget.uid === targetUid) {
            bioEl.innerText = bioTxt ? `"${bioTxt}"` : "";
          }
        } catch (e) {}
      }
    };

    window.closePublicPlayerProfileModal = function() {
      const modal = document.getElementById("gwPublicPlayerProfileModal");
      if (modal) modal.classList.add("hidden");
    };

    window.zoomPublicPlayerDp = function() {
      if (!gwActivePublicProfileTarget || !gwActivePublicProfileTarget.avatarUrl) return;
      window.openDpLightbox(gwActivePublicProfileTarget.avatarUrl, gwActivePublicProfileTarget.name);
    };

    document.addEventListener("click", (ev) => {
      const menu = document.getElementById("playerProfileThreeDotMenu");
      const btn = document.getElementById("playerProfileThreeDotBtn");
      if (menu && !menu.classList.contains("hidden") && !menu.contains(ev.target) && (!btn || !btn.contains(ev.target))) {
        menu.classList.add("hidden");
      }
    });


    // Initialize coin display & live network/ad availability listeners
    updateCoinWalletUI();
    updateRewardedAdAvailabilityUI();
    renderDailyMissionsUI();
    window.addEventListener("online", updateRewardedAdAvailabilityUI);
    window.addEventListener("offline", updateRewardedAdAvailabilityUI);

    window.openChallengeGamePicker = function(friendUid = null, friendName = null) {
      const target = (friendUid && friendName)
        ? { uid: friendUid, name: friendName }
        : (friendUid && activePrivateFriend && activePrivateFriend.uid === friendUid
            ? activePrivateFriend
            : (friendUid ? { uid: friendUid, name: (myFriendsMap[friendUid] && myFriendsMap[friendUid].name) || "Friend" } : activePrivateFriend));

      if (!target || !target.uid) {
        showToast("⚠️ Select a friend first to challenge!");
        return;
      }
      pendingChallengeFriend = target;
      const labelEl = document.getElementById("challengeTargetFriendLabel");
      if (labelEl) labelEl.innerText = `Challenge ${target.name} (60s Accept Window)`;

      const pool = getAllAvailableChallengeGames();
      const listEl = document.getElementById("challengeGamesList");
      if (listEl) {
        listEl.innerHTML = pool.map(g => `
          <button type="button" onclick="sendSixtySecGameChallenge('${escapeHTML(g.id)}')" class="w-full text-left bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 hover:border-indigo-500 rounded-xl p-3 flex items-center justify-between gap-2 transition cursor-pointer">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="text-xl shrink-0">${g.iconData ? `<img src="${escapeHTML(g.iconData)}" alt="${escapeHTML(g.title)}" class="w-8 h-8 rounded-lg object-contain bg-slate-950 p-0.5"/>` : (g.icon || "🕹️")}</span>
              <div class="truncate">
                <p class="text-xs font-extrabold text-white truncate">${escapeHTML(g.title)}</p>
                <p class="text-[10px] text-slate-400">${escapeHTML(g.category || "Multiplayer")}</p>
              </div>
            </div>
            <span class="text-[11px] font-bold bg-indigo-600 text-white px-2.5 py-1 rounded-lg shrink-0">⚔️ Send (60s)</span>
          </button>
        `).join("");
      }
      window.selectChallengeBidAmount(gwSelectedChallengeBid || 100);
      const modalEl = document.getElementById("challengeGamePickerModal");
      if (modalEl) modalEl.classList.remove("hidden");
    };

    window.closeChallengePickerModal = function() {
      pendingChallengeFriend = null;
      document.getElementById("challengeGamePickerModal").classList.add("hidden");
    };

    window.sendSixtySecGameChallenge = async function(gameId) {
      const myUid = (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      if (!pendingChallengeFriend || !myUid) {
        showToast("⚠️ Select a friend and wait for connection first.");
        return;
      }
      currentUserUid = myUid;
      const target = { ...pendingChallengeFriend };
      const gameObj = allLiveGames.find(g => g.id === gameId) || allLiveGames[0];
      if (!gameObj) {
        showToast("⚠️ No active games available to challenge right now.");
        return;
      }
      const bidCoins = Math.max(100, Number(gwSelectedChallengeBid) || 100);
      const walletSt = loadLocalWalletState();
      if (walletSt.coins < bidCoins) {
        showToast(`You need ${bidCoins} coins. Your wallet has ${walletSt.coins} — watch an ad to earn more.`);
        window.closeChallengePickerModal();
        window.openCoinWalletModal();
        return;
      }

      const roomCode = String(Math.floor(1000 + Math.random() * 9000));
      const roomId = `GW_${roomCode}`;
      const now = Date.now();
      const expiresAt = now + 60000;

      // Reserve challenger's bid in escrow (auto-refunded if friend declines/expires/host leaves before start)
      adjustPlayerCoins(-bidCoins);
      gwActiveChallengeBid = {
        roomId,
        bidCoins,
        potCoins: bidCoins * 2,
        role: "host",
        settled: false,
        opponentJoined: false
      };

      activeGameObj = gameObj;
      window.closeChallengePickerModal();
      if (typeof window.backToChatsInbox === "function") window.backToChatsInbox();

      // 1. Setup room first so it is 100% ready the instant the friend taps Accept
      await setupRoomHost(roomId, true);
      set(ref(db, `game_rooms/${roomId}/challengeBid`), { bidCoins, potCoins: bidCoins * 2, hostUid: myUid }).catch(() => {});

      const challengePayload = {
        gwChallenge: true,
        fromUid: myUid,
        fromDeviceId: deviceId,
        fromName: playerName,
        toUid: target.uid,
        toName: target.name,
        gameId: gameObj.id,
        gameTitle: gameObj.title,
        gameCategory: gameObj.category || "Multiplayer",
        gameOrientation: gameObj.orientation || "auto",
        gameMaxPlayers: getGameCapacity(gameObj),
        gameType: gameObj.type || "builtin",
        gameUrl: gameObj.url || "",
        gameCode: gameObj.code || "",
        gameIconData: gameObj.iconData || "",
        gameAuthor: gameObj.author || "GameWise",
        roomId,
        roomCode,
        bidCoins,
        status: "pending",
        createdAt: now,
        expiresAt
      };

      // Dual-channel delivery: write to `game_challenges` AND fallback to friend's `private_chats`
      // so challenge Accept/Reject popup ALWAYS arrives even if `game_challenges` rule is locked!
      let delivered = false;
      try {
        await set(ref(db, `game_challenges/${target.uid}/${myUid}`), challengePayload);
        delivered = true;
      } catch (err) {
        console.warn("game_challenges fallback to private_chats:", err && err.code);
      }
      const pairChatId = (myFriendsMap[target.uid] && myFriendsMap[target.uid].chatId) || [myUid, target.uid].sort().join("_");
      try {
        await push(ref(db, `private_chats/${pairChatId}`), {
          senderUid: myUid,
          senderName: playerName,
          text: `⚔️ Game Challenge: ${gameObj.title} (Room #${roomCode}) — 60s to Accept!`,
          challenge: challengePayload,
          ts: now
        });
        delivered = true;
      } catch (chatErr) {
        console.warn("private_chats challenge fallback:", chatErr && chatErr.code);
      }

      if (delivered) {
        if (typeof recordDailyChallengeProgress === "function") recordDailyChallengeProgress();
        showToast(`⚔️ ${bidCoins} Challenge sent to ${target.name} for ${gameObj.title}! (Win ${bidCoins * 2})`);
      } else {
        showToast(`⚠️ Could not send challenge. Share Room Code: ${roomCode}`);
      }
    };

    window.acceptGameChallenge = async function(fromUid) {
      if (!currentUserUid || !fromUid) return;
      let ch = (incomingChallengesList || []).find(x => x.fromUid === fromUid) || null;
      const snap = await get(ref(db, `game_challenges/${currentUserUid}/${fromUid}`)).catch(() => null);
      if (snap && snap.exists()) ch = snap.val();
      if (!ch) {
        showToast("❌ Challenge not found.");
        return;
      }
      incomingChallengesList = (incomingChallengesList || []).filter(x => x.fromUid !== fromUid);
      if (ch._viaChatKey) {
        remove(ref(db, `private_chats/${ch._viaChatKey}`)).catch(() => {});
      }
      if (Date.now() > Number(ch.expiresAt || 0)) {
        await remove(ref(db, `game_challenges/${currentUserUid}/${fromUid}`)).catch(() => {});
        showToast("⏰ 60 seconds expired! Ask them to send a new challenge.");
        renderIncomingGameChallenges();
        return;
      }
      const requiredBid = Math.max(0, Number(ch.bidCoins || 0));
      if (requiredBid > 0) {
        const myWallet = loadLocalWalletState();
        if (myWallet.coins < requiredBid) {
          showToast(`Accepting this challenge needs ${requiredBid} coins. You have ${myWallet.coins}.`);
          window.openCoinWalletModal();
          return;
        }
        adjustPlayerCoins(-requiredBid);
        gwActiveChallengeBid = {
          roomId: ch.roomId,
          bidCoins: requiredBid,
          potCoins: requiredBid * 2,
          role: "guest",
          settled: false,
          opponentJoined: true
        };
      }
      await remove(ref(db, `game_challenges/${currentUserUid}/${fromUid}`)).catch(() => {});
      activeGameObj = resolveGameObjectFromRoomData({
        gameId: ch.gameId,
        gameTitle: ch.gameTitle,
        gameCategory: ch.gameCategory,
        gameOrientation: ch.gameOrientation || "auto",
        gameType: ch.gameType,
        gameUrl: ch.gameUrl,
        gameCode: ch.gameCode,
        gameIconData: ch.gameIconData,
        gameAuthor: ch.gameAuthor
      }, ch.gameId);
      if (typeof recordDailyChallengeProgress === "function") recordDailyChallengeProgress();
      document.getElementById("activeGameTitle").innerText = activeGameObj.title;
      await joinExistingRoom(ch.roomId, ch.fromUid, ch.fromName);
    };

    window.acceptTopGlobalChallenge = function() {
      const pop = document.getElementById("globalChallengePopup");
      const uid = pop && pop.dataset.fromUid;
      if (pop) pop.classList.add("hidden");
      if (uid) window.acceptGameChallenge(uid);
    };

    window.declineTopGlobalChallenge = function() {
      const pop = document.getElementById("globalChallengePopup");
      const uid = pop && pop.dataset.fromUid;
      if (pop) pop.classList.add("hidden");
      if (uid) window.declineGameChallenge(uid);
    };

    window.declineGameChallenge = async function(fromUid) {
      if (!currentUserUid || !fromUid) return;
      const cached = (incomingChallengesList || []).find(x => x.fromUid === fromUid);
      incomingChallengesList = (incomingChallengesList || []).filter(x => x.fromUid !== fromUid);
      if (cached && cached._viaChatKey) {
        remove(ref(db, `private_chats/${cached._viaChatKey}`)).catch(() => {});
      }
      await remove(ref(db, `game_challenges/${currentUserUid}/${fromUid}`)).catch(() => {});
      renderIncomingGameChallenges();
      showToast("❌ Game challenge declined.");
    };

    function renderIncomingGameChallenges() {
      const box = document.getElementById("incomingGameChallengesBox");
      const list = document.getElementById("incomingGameChallengesList");
      if (!box || !list) return;

      const now = Date.now();
      const valid = (incomingChallengesList || []).filter(ch => {
        const rem = Math.ceil((Number(ch.expiresAt || 0) - now) / 1000);
        if (rem <= 0 && currentUserUid && ch.fromUid) {
          remove(ref(db, `game_challenges/${currentUserUid}/${ch.fromUid}`)).catch(() => {});
          return false;
        }
        return true;
      });

      const globalPop = document.getElementById("globalChallengePopup");
      if (!valid.length) {
        box.classList.add("hidden");
        if (globalPop) globalPop.classList.add("hidden");
        return;
      }

      // Show Global Floating Accept/Reject Popup on EVERY tab so player never misses a challenge!
      const topCh = valid[0];
      const topSecs = Math.max(0, Math.ceil((Number(topCh.expiresAt || 0) - now) / 1000));
      if (globalPop) {
        const gTitle = document.getElementById("globalChallengeTitle");
        const gFrom = document.getElementById("globalChallengeFrom");
        const gTimer = document.getElementById("globalChallengeTimerPill");
        if (gTitle) gTitle.innerText = `🎮 ${topCh.gameTitle || "Game"}`;
        if (gFrom) gFrom.innerText = `Challenged by ${topCh.fromName || "Player"}`;
        const gBidLine = document.getElementById("globalChallengeBidLine");
        if (gBidLine) {
          const bAmt = Math.max(0, Number(topCh.bidCoins || 0));
          if (bAmt > 0) {
            gBidLine.innerText = `Bid: ${bAmt} Coins • Winner Gets ${bAmt * 2}`;
            gBidLine.classList.remove("hidden");
          } else {
            gBidLine.classList.add("hidden");
          }
        }
        if (gTimer) gTimer.innerText = `${topSecs}s`;
        globalPop.dataset.fromUid = topCh.fromUid || "";
        globalPop.classList.remove("hidden");
      }

      box.classList.remove("hidden");
      list.innerHTML = valid.map(ch => {
        const secsLeft = Math.max(0, Math.ceil((Number(ch.expiresAt || 0) - now) / 1000));
        return `
          <div class="bg-slate-900/90 border border-amber-500/30 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <p class="text-xs font-extrabold text-white">🎮 ${escapeHTML(ch.gameTitle || "Game")} <span class="text-amber-300 font-bold">(${secsLeft}s left)</span></p>
              <p class="text-[11px] text-slate-300">Challenged by <strong>${escapeHTML(ch.fromName || "Player")}</strong>${Number(ch.bidCoins || 0) > 0 ? ` • <span class="text-amber-300 font-extrabold">Bid ${Number(ch.bidCoins)} (Win ${Number(ch.bidCoins) * 2})</span>` : ""}</p>
            </div>
            <div class="flex gap-1.5 no-select">
              <button type="button" onclick="acceptGameChallenge('${escapeHTML(ch.fromUid)}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold px-3 py-1.5 rounded-lg cursor-pointer">✅ Accept (${secsLeft}s)</button>
              <button type="button" onclick="declineGameChallenge('${escapeHTML(ch.fromUid)}')" class="bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold px-2.5 py-1.5 rounded-lg cursor-pointer">Decline</button>
            </div>
          </div>
        `;
      }).join("");
    }

    function renderMyFriends() {
      const box = document.getElementById("myFriendsList");
      const friends = Object.values(myFriendsMap);
      document.getElementById("friendsCount").innerText = friends.length;
      if (typeof renderChatsInbox === "function") renderChatsInbox();
      if (!friends.length) {
        box.innerHTML = `<p class="text-xs text-slate-500">${escapeHTML(t("noFriendsMsg"))}</p>`;
        return;
      }
      box.innerHTML = friends.map(f => {
        const isBlocked = Boolean(blockedUsersMap[f.uid] || f.blocked);
        return `
        <div class="bg-slate-900/90 border ${activePrivateFriend?.uid === f.uid ? 'border-pink-500' : 'border-slate-800'} rounded-xl p-2.5 space-y-2 transition">
          <button type="button" onclick="openPrivateChat('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}', '${escapeHTML(f.chatId)}')" class="w-full text-left flex items-center justify-between cursor-pointer">
            <span class="text-xs font-bold text-white truncate">${escapeHTML(f.name)} ${isBlocked ? '<span class="text-[10px] text-rose-400">(Blocked)</span>' : ''}</span>
            <span class="text-[10px] text-pink-400 font-semibold shrink-0">Chat →</span>
          </button>
          <div class="flex flex-wrap gap-1 no-select">
            <button type="button" onclick="openChallengeGamePicker('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}')" class="text-[10px] bg-indigo-600 hover:bg-indigo-500 text-white gw-force-white font-bold px-2 py-0.5 rounded-lg cursor-pointer">
              ⚔️ Challenge
            </button>
            <button type="button" onclick="toggleBlockFriend('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}')" class="text-[10px] ${isBlocked ? 'bg-emerald-600/25 text-emerald-300 border-emerald-500/30' : 'bg-amber-600/20 text-amber-300 border-amber-500/30'} border font-bold px-2 py-0.5 rounded-lg cursor-pointer">
              ${isBlocked ? 'Unblock' : 'Block'}
            </button>
            <button type="button" onclick="openReportFriendModal('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}')" class="text-[10px] bg-rose-600/20 text-rose-300 border border-rose-500/30 font-bold px-2 py-0.5 rounded-lg cursor-pointer">
              Report
            </button>
            <button type="button" onclick="unfriendPlayer('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}')" class="text-[10px] bg-slate-800 text-slate-300 border border-slate-700 font-bold px-2 py-0.5 rounded-lg cursor-pointer">
              ✕ Unfriend
            </button>
          </div>
        </div>
      `;
      }).join("");
    }

    let gwLatestOnlinePlayersList = [];
    function renderOnlinePlayers(players) {
      const box = document.getElementById("onlinePlayersList");
      const others = (players || []).filter(p => p && p.uid && p.uid !== currentUserUid && p.deviceId !== deviceId);
      gwLatestOnlinePlayersList = others;
      if (typeof renderChatsInbox === "function") renderChatsInbox();
      if (!others.length) {
        box.innerHTML = `<p class="text-xs text-slate-500">${escapeHTML(t("onlyYouOnline"))}</p>`;
        return;
      }
      box.innerHTML = others.map(p => {
        const isFriend = Boolean(myFriendsMap[p.uid]);
        const langBadge = (p.lang || "en").toUpperCase();
        return `
          <div class="bg-slate-900/80 border border-slate-800 hover:border-sky-500/35 rounded-xl p-2 flex items-center justify-between gap-2 transition">
            <button type="button" onclick="openPublicPlayerProfile('${escapeHTML(p.uid)}')" class="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer">
              <div class="w-7 h-7 rounded-full bg-slate-800 border border-white/15 text-sky-300 font-extrabold text-[11px] flex items-center justify-center overflow-hidden shrink-0">
                ${p.avatarUrl && (isFriend || p.hideProfileFromStrangers !== true)
                  ? `<img src="${escapeHTML(p.avatarUrl)}" alt="" class="w-full h-full object-cover" />`
                  : escapeHTML(String(p.name || "P").trim().charAt(0).toUpperCase() || "P")}
              </div>
              <div class="truncate flex items-center gap-1">
                <span class="text-xs font-semibold text-slate-200 truncate">${escapeHTML(p.name)}</span>
                ${getPublicRoleBadgeHtml("", p.roleBadge, p.isVerifiedBadge, true)}
                <span class="text-[9px] bg-slate-800 text-amber-300 px-1.5 py-0.5 rounded shrink-0">${escapeHTML(langBadge)}</span>
              </div>
            </button>
            ${isFriend
              ? `<span class="text-[10px] text-emerald-400 font-bold shrink-0 px-1">✓</span>`
              : `<button type="button" onclick="sendFriendRequest('${escapeHTML(p.uid)}', '${escapeHTML(p.name)}')" class="text-[10px] bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-2.5 py-1 rounded-lg shrink-0 cursor-pointer">+ Add</button>`
            }
          </div>
        `;
      }).join("");
    }

    window.openChatsRequestsScreen = function() {
      const inbox = document.getElementById("chatsInboxScreen");
      const reqScr = document.getElementById("chatsRequestsScreen");
      const thread = document.getElementById("chatsThreadScreen");
      if (inbox) inbox.classList.add("hidden");
      if (thread) thread.classList.add("hidden");
      if (reqScr) reqScr.classList.remove("hidden");
      renderFriendRequests(latestIncomingFriendRequests);
    };

    window.handleChatsInstantSearch = function() {
      const inp = document.getElementById("chatsSearchInput");
      const clr = document.getElementById("chatsSearchClearBtn");
      if (clr && inp) clr.classList.toggle("hidden", !inp.value.length);
      renderChatsInbox();
    };

    window.clearChatsSearch = function() {
      const inp = document.getElementById("chatsSearchInput");
      const clr = document.getElementById("chatsSearchClearBtn");
      if (inp) { inp.value = ""; inp.focus(); }
      if (clr) clr.classList.add("hidden");
      renderChatsInbox();
    };

    function renderChatsInbox() {
      const box = document.getElementById("chatsInboxList");
      const badge = document.getElementById("chatsInboxCountBadge");
      const reqPill = document.getElementById("chatsRequestsCountPill");
      if (!box) return;

      const reqCount = Array.isArray(latestIncomingFriendRequests) ? latestIncomingFriendRequests.length : 0;
      if (reqPill) {
        reqPill.innerText = String(reqCount);
        reqPill.classList.toggle("hidden", reqCount <= 0);
      }

      const qInput = document.getElementById("chatsSearchInput");
      const searchQ = qInput ? qInput.value.trim().toLowerCase() : "";
      const allFriends = Object.values(myFriendsMap || {});
      if (badge) badge.innerText = String(allFriends.length);

      const onlineUids = new Set();
      (gwLatestOnlinePlayersList || []).forEach(p => { if (p && p.uid) onlineUids.add(p.uid); });

      const avatarBgPalette = [
        "bg-indigo-600/90",
        "bg-sky-600/90",
        "bg-emerald-600/90",
        "bg-violet-600/90",
        "bg-cyan-600/90"
      ];

      // Instant Search Mode: shows matching Friends AND matching Online Players live as you type!
      if (searchQ) {
        const matchedFriends = allFriends.filter(f => String(f.name || "").toLowerCase().includes(searchQ));
        const matchedOnline = (gwLatestOnlinePlayersList || []).filter(p =>
          p && p.uid && !myFriendsMap[p.uid] && String(p.name || "").toLowerCase().includes(searchQ)
        );

        if (!matchedFriends.length && !matchedOnline.length) {
          box.innerHTML = `<div class="py-10 text-center space-y-1.5 text-slate-400">
            <p class="text-xs font-bold text-slate-200">No player found for "${escapeHTML(qInput.value.trim())}"</p>
            <p class="text-[11px] text-slate-500">Clear search to return to your chats.</p>
          </div>`;
        } else {
          let htmlRows = "";
          htmlRows += matchedFriends.map((f, idx) => {
            const isBlocked = Boolean(blockedUsersMap[f.uid] || f.blocked);
            const isOnline = onlineUids.has(f.uid);
            const initial = String(f.name || "P").trim().charAt(0).toUpperCase() || "P";
            const avBg = avatarBgPalette[idx % avatarBgPalette.length];
            const liveF = (gwLatestOnlinePlayersList || []).find(x => x && x.uid === f.uid) || {};
            const fAv = sanitizeSafeAvatarUrl(liveF.avatarUrl || f.avatarUrl || "");
            return `
            <div role="button" tabindex="0" onclick="openPrivateChat('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}', '${escapeHTML(f.chatId)}')" class="w-full text-left hover:bg-slate-900/80 py-2.5 px-1.5 rounded-xl flex items-center justify-between gap-3 transition cursor-pointer">
              <div class="flex items-center gap-3 min-w-0">
                <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(f.uid)}" data-name="${escapeHTML(f.name || "Friend")}" data-avatar="${escapeHTML(fAv)}" title="View Profile" class="relative shrink-0 cursor-pointer rounded-full">
                  <div class="w-11 h-11 rounded-full ${avBg} border border-slate-700/80 text-white font-black text-base flex items-center justify-center overflow-hidden">${fAv ? `<img src="${escapeHTML(fAv)}" alt="" class="w-full h-full object-cover" />` : escapeHTML(initial)}</div>
                  ${isOnline && !isBlocked ? '<span class="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0b0e14]"></span>' : ''}
                </button>
                <div class="min-w-0">
                  <p class="text-[13px] font-bold text-white truncate">${escapeHTML(f.name)}</p>
                  <p class="text-[11px] ${isOnline ? 'text-emerald-400' : 'text-slate-400'} truncate">${isBlocked ? 'Blocked' : (isOnline ? 'Active now • Friend' : 'Friend • Tap to chat')}</p>
                </div>
              </div>
              <span class="text-xs font-bold text-indigo-400 shrink-0">Chat ›</span>
            </div>`;
          }).join("");

          htmlRows += matchedOnline.map((p) => {
            const init = String(p.name || "P").trim().charAt(0).toUpperCase() || "P";
            return `
            <div class="py-2.5 px-1.5 rounded-xl flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(p.uid)}" data-name="${escapeHTML(p.name || "Player")}" data-avatar="${escapeHTML(p.avatarUrl || "")}" title="View Profile" class="relative shrink-0 cursor-pointer rounded-full">
                  <div class="w-11 h-11 rounded-full bg-slate-800 border border-slate-700 text-sky-300 font-black text-base flex items-center justify-center overflow-hidden">${p.avatarUrl && p.hideProfileFromStrangers !== true ? `<img src="${escapeHTML(p.avatarUrl)}" alt="" class="w-full h-full object-cover" />` : escapeHTML(init)}</div>
                  <span class="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0b0e14]"></span>
                </button>
                <div class="min-w-0">
                  <p class="text-[13px] font-bold text-white truncate">${escapeHTML(p.name)}</p>
                  <p class="text-[11px] text-emerald-400 truncate">Online now • Not friend yet</p>
                </div>
              </div>
              <button type="button" onclick="sendFriendRequest('${escapeHTML(p.uid)}', '${escapeHTML(p.name)}')" class="bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg shrink-0 cursor-pointer">+ Add</button>
            </div>`;
          }).join("");

          box.innerHTML = htmlRows;
        }
        const sugWrap = document.getElementById("chatsSuggestedWrap");
        if (sugWrap) sugWrap.classList.add("hidden");
        return;
      }

      // Normal Mode (No Search Text): Clean minimal avatars (NO red Instagram story ring!)
      if (!allFriends.length) {
        box.innerHTML = `<div class="py-10 text-center space-y-2 text-slate-400">
          <div class="text-3xl">💬</div>
          <p class="text-xs font-bold text-slate-200">No messages yet</p>
          <p class="text-[11px] text-slate-500">Send a friend request to any online player. Accepted friends appear here.</p>
        </div>`;
      } else {
        box.innerHTML = allFriends.map((f, idx) => {
          const isBlocked = Boolean(blockedUsersMap[f.uid] || f.blocked);
          const isOnline = onlineUids.has(f.uid);
          const initial = String(f.name || "P").trim().charAt(0).toUpperCase() || "P";
          const avBg = avatarBgPalette[idx % avatarBgPalette.length];
          const subText = isBlocked ? "Blocked • Tap to manage" : (isOnline ? "Active now" : "Tap to message");
          const subCls = isBlocked ? "text-rose-400" : (isOnline ? "text-emerald-400 font-semibold" : "text-slate-400");
          const liveF = (gwLatestOnlinePlayersList || []).find(x => x && x.uid === f.uid) || {};
          const fAv = sanitizeSafeAvatarUrl(liveF.avatarUrl || f.avatarUrl || "");
          return `
          <div role="button" tabindex="0" onclick="openPrivateChat('${escapeHTML(f.uid)}', '${escapeHTML(f.name)}', '${escapeHTML(f.chatId)}')" class="w-full text-left hover:bg-slate-900/80 active:bg-slate-800/80 py-2.5 px-1.5 rounded-xl flex items-center justify-between gap-3 transition cursor-pointer">
            <div class="flex items-center gap-3 min-w-0">
              <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(f.uid)}" data-name="${escapeHTML(f.name || "Friend")}" data-avatar="${escapeHTML(fAv)}" title="View Profile" class="relative shrink-0 cursor-pointer rounded-full">
                <div class="w-11 h-11 rounded-full ${avBg} border border-slate-700/80 text-white font-black text-base flex items-center justify-center shadow-sm overflow-hidden">${fAv ? `<img src="${escapeHTML(fAv)}" alt="" class="w-full h-full object-cover" />` : escapeHTML(initial)}</div>
                ${isOnline && !isBlocked ? '<span class="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-400 border-2 border-[#0b0e14]"></span>' : ''}
              </button>
              <div class="min-w-0">
                <p class="text-[13px] sm:text-sm font-bold text-white truncate leading-snug">${escapeHTML(f.name)}</p>
                <p class="text-[11px] ${subCls} truncate mt-0.5">${subText}</p>
              </div>
            </div>
            <span class="text-slate-500 text-lg font-light pr-1 shrink-0">›</span>
          </div>`;
        }).join("");
      }

      // Render "Suggested players" below DM list (online non-friends)
      const sugWrap = document.getElementById("chatsSuggestedWrap");
      const sugList = document.getElementById("chatsSuggestedList");
      if (sugWrap && sugList) {
        const suggested = (gwLatestOnlinePlayersList || []).filter(p => p && p.uid && p.uid !== currentUserUid && !myFriendsMap[p.uid]).slice(0, 3);
        if (suggested.length) {
          sugWrap.classList.remove("hidden");
          sugList.innerHTML = suggested.map((p) => {
            const init = String(p.name || "P").trim().charAt(0).toUpperCase() || "P";
            return `
            <div class="flex items-center justify-between gap-2 py-1.5 px-1 rounded-xl hover:bg-slate-900/60">
              <div class="flex items-center gap-2.5 min-w-0">
                <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(p.uid)}" data-name="${escapeHTML(p.name || "Player")}" data-avatar="${escapeHTML(p.avatarUrl || "")}" title="View Profile" class="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 text-sky-300 font-extrabold text-xs flex items-center justify-center shrink-0 overflow-hidden cursor-pointer">${p.avatarUrl && p.hideProfileFromStrangers !== true ? `<img src="${escapeHTML(p.avatarUrl)}" alt="" class="w-full h-full object-cover" />` : escapeHTML(init)}</button>
                <div class="min-w-0">
                  <p class="text-xs font-bold text-white truncate">${escapeHTML(p.name || "Player")}</p>
                  <p class="text-[10px] text-slate-400">Online Player</p>
                </div>
              </div>
              <button type="button" onclick="sendFriendRequest('${escapeHTML(p.uid)}', '${escapeHTML(p.name || "Player")}')" class="bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg shrink-0 cursor-pointer">Add Friend</button>
            </div>`;
          }).join("");
        } else {
          sugWrap.classList.add("hidden");
        }
      }
    }

    let gwSavedScrollY = 0;
    function syncChatThreadViewport() {
      const thread = document.getElementById("chatsThreadScreen");
      if (!thread || thread.classList.contains("hidden")) return;
      const vv = window.visualViewport;
      const formEl = document.getElementById("privateChatForm");
      if (vv) {
        const kbOpen = (window.innerHeight - vv.height) > 120;
        thread.style.height = Math.round(vv.height) + "px";
        thread.style.top = Math.round(vv.offsetTop) + "px";
        if (formEl) {
          formEl.style.paddingBottom = kbOpen ? "16px" : "max(0.85rem, env(safe-area-inset-bottom, 0px))";
        }
      } else {
        thread.style.height = window.innerHeight + "px";
        thread.style.top = "0px";
      }
      const msgBox = document.getElementById("privateChatMessages");
      if (msgBox) {
        requestAnimationFrame(() => { msgBox.scrollTop = msgBox.scrollHeight; });
      }
    }

    function setChatViewportLock(isLocked) {
      const thread = document.getElementById("chatsThreadScreen");
      if (isLocked) {
        gwSavedScrollY = window.scrollY || 0;
        document.documentElement.style.overflow = "hidden";
        document.body.style.overflow = "hidden";
        document.body.style.overscrollBehavior = "none";
        syncChatThreadViewport();
        setTimeout(syncChatThreadViewport, 80);
      } else {
        document.documentElement.style.overflow = "";
        document.body.style.overflow = "";
        document.body.style.overscrollBehavior = "";
        if (thread) {
          thread.style.height = "100dvh";
          thread.style.top = "0px";
        }
        window.scrollTo(0, gwSavedScrollY);
      }
    }

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncChatThreadViewport);
      window.visualViewport.addEventListener("scroll", syncChatThreadViewport);
    }

    window.backToChatsInbox = function() {
      const inbox = document.getElementById("chatsInboxScreen");
      const reqScr = document.getElementById("chatsRequestsScreen");
      const thread = document.getElementById("chatsThreadScreen");
      const inp = document.getElementById("privateChatInput");
      if (inp) inp.blur();
      setChatViewportLock(false);
      if (thread) thread.classList.add("hidden");
      if (reqScr) reqScr.classList.add("hidden");
      if (inbox) inbox.classList.remove("hidden");
      renderChatsInbox();
    };

    window.chatHeaderToggleBlock = function() {
      if (!activePrivateFriend) return;
      window.toggleBlockFriend(activePrivateFriend.uid, activePrivateFriend.name);
      setTimeout(() => {
        if (activePrivateFriend) {
          const isB = Boolean(blockedUsersMap[activePrivateFriend.uid] || (myFriendsMap[activePrivateFriend.uid] && myFriendsMap[activePrivateFriend.uid].blocked));
          const blkBtn = document.getElementById("chatActionBlockBtn");
          if (blkBtn) blkBtn.innerText = isB ? "Unblock" : "Block";
        }
      }, 250);
    };

    window.chatHeaderReportFriend = function() {
      if (!activePrivateFriend) return;
      window.openReportFriendModal(activePrivateFriend.uid, activePrivateFriend.name);
    };

    window.chatHeaderUnfriend = async function() {
      if (!activePrivateFriend) return;
      const uid = activePrivateFriend.uid;
      const name = activePrivateFriend.name;
      await window.unfriendPlayer(uid, name);
      activePrivateFriend = null;
      window.backToChatsInbox();
    };

    window.chatHeaderClearChat = async function() {
      if (!activePrivateFriend || !activePrivateFriend.chatId) return;
      try {
        await remove(ref(db, `private_chats/${activePrivateFriend.chatId}`));
        const box = document.getElementById("privateChatMessages");
        if (box) {
          box.innerHTML = `<p class="text-center text-xs text-slate-500 mt-10">Chat cleared. Say Hi to ${escapeHTML(activePrivateFriend.name)}! 👋</p>`;
        }
        showToast("🧹 Chat cleared!");
      } catch (e) {
        showToast("⚠️ Could not clear chat right now.");
      }
    };


    window.toggleChatThreadThreeDotMenu = function(ev) {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
      const m = document.getElementById("chatThreadThreeDotMenu");
      if (m) m.classList.toggle("hidden");
    };
    window.closeChatThreadThreeDotMenu = function() {
      const m = document.getElementById("chatThreadThreeDotMenu");
      if (m) m.classList.add("hidden");
    };
    document.addEventListener("click", (ev) => {
      const m = document.getElementById("chatThreadThreeDotMenu");
      const b = document.getElementById("chatThreadThreeDotBtn");
      if (m && !m.classList.contains("hidden") && !m.contains(ev.target) && (!b || !b.contains(ev.target))) {
        m.classList.add("hidden");
      }
    });


    // ==================== INSTAGRAM-STYLE CHAT INFO PAGE (THEME, NICKNAME, SEARCH, MUTE, SHARED) ====================
    let gwChatThemesMap = {};
    let gwChatNicknamesMap = {};
    let gwMutedChatUids = {};
    let gwActiveChatSharedMsgs = [];
    let gwActiveChatInfoTab = "invites";

    try {
      gwChatThemesMap = JSON.parse(safeGetStorage("gw_chat_themes_v1") || "{}") || {};
      gwChatNicknamesMap = JSON.parse(safeGetStorage("gw_chat_nicks_v1") || "{}") || {};
      gwMutedChatUids = JSON.parse(safeGetStorage("gw_chat_muted_v1") || "{}") || {};
    } catch (e) {}

    function getBubbleGradientClass(uid) {
      const t = (uid && gwChatThemesMap[uid]) || "default";
      if (t === "ocean") return "from-sky-500 to-cyan-500";
      if (t === "emerald") return "from-emerald-500 to-teal-500";
      if (t === "sunset") return "from-amber-500 to-rose-500";
      return "from-indigo-500 via-purple-500 to-fuchsia-500";
    }

    window.openChatInfoPage = function() {
      if (!activePrivateFriend || !activePrivateFriend.uid) return;
      const uid = activePrivateFriend.uid;
      const fRec = myFriendsMap[uid] || {};
      const liveP = (latestOnlineList || []).find(x => x && x.uid === uid) || {};
      const avUrl = sanitizeSafeAvatarUrl(liveP.avatarUrl || fRec.avatarUrl || "");
      const displayNm = gwChatNicknamesMap[uid] || activePrivateFriend.name || fRec.name || "Player";
      const isOnlineNow = Boolean(liveP.uid);

      renderProfileAvatarIntoEl(document.getElementById("ciAvatar"), avUrl, displayNm);
      const nmEl = document.getElementById("ciDisplayName");
      if (nmEl) nmEl.innerText = displayNm;
      const stEl = document.getElementById("ciStatusText");
      if (stEl) {
        stEl.innerText = isOnlineNow ? "🟢 Active now" : "⚫ Offline";
        stEl.className = isOnlineNow ? "text-[11px] font-semibold text-emerald-400" : "text-[11px] font-semibold text-slate-400";
      }
      const nickSub = document.getElementById("ciNicknameSub");
      if (nickSub) nickSub.innerText = gwChatNicknamesMap[uid] ? `Current: ${gwChatNicknamesMap[uid]}` : "Set custom nickname";

      updateChatInfoMuteUI(uid);
      window.switchChatInfoTab(gwActiveChatInfoTab || "invites");

      const m = document.getElementById("gwChatInfoModal");
      if (m) m.classList.remove("hidden");
    };

    window.closeChatInfoPage = function() {
      const m = document.getElementById("gwChatInfoModal");
      if (m) m.classList.add("hidden");
    };

    window.openChatInfoFullProfile = function() {
      if (!activePrivateFriend || !activePrivateFriend.uid) return;
      window.openPublicPlayerProfile(activePrivateFriend.uid);
    };

    window.openChatSearchFromInfo = function() {
      window.closeChatInfoPage();
      const bar = document.getElementById("chatThreadSearchBar");
      const inp = document.getElementById("chatThreadSearchInput");
      if (bar) bar.classList.remove("hidden");
      if (inp) { inp.value = ""; inp.focus(); }
    };

    window.closeChatThreadSearch = function() {
      const bar = document.getElementById("chatThreadSearchBar");
      const inp = document.getElementById("chatThreadSearchInput");
      if (inp) inp.value = "";
      if (bar) bar.classList.add("hidden");
      window.filterPrivateChatMessages("");
    };

    window.filterPrivateChatMessages = function(q) {
      const query = String(q || "").trim().toLowerCase();
      const inner = document.getElementById("privateChatMessagesInner");
      if (!inner) return;
      inner.querySelectorAll("[data-msg-key]").forEach(row => {
        const txt = (row.innerText || "").toLowerCase();
        row.classList.toggle("hidden", Boolean(query && txt.indexOf(query) === -1));
      });
    };

    function updateChatInfoMuteUI(uid) {
      const isMuted = Boolean(gwMutedChatUids[uid]);
      const ico = document.getElementById("ciMuteIcon");
      const lbl = document.getElementById("ciMuteLabel");
      const wrap = document.getElementById("ciMuteIconWrap");
      if (ico) ico.innerText = isMuted ? "notifications_off" : "notifications";
      if (lbl) lbl.innerText = isMuted ? "Muted" : "Mute";
      if (wrap) {
        wrap.className = isMuted
          ? "w-11 h-11 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 flex items-center justify-center"
          : "w-11 h-11 rounded-full bg-slate-900 border border-white/15 flex items-center justify-center";
      }
    }

    window.toggleChatInfoMute = function() {
      if (!activePrivateFriend || !activePrivateFriend.uid) return;
      const uid = activePrivateFriend.uid;
      gwMutedChatUids[uid] = !gwMutedChatUids[uid];
      safeSetStorage("gw_chat_muted_v1", JSON.stringify(gwMutedChatUids));
      updateChatInfoMuteUI(uid);
      showToast(gwMutedChatUids[uid] ? "🔕 Notifications muted for this chat" : "🔔 Notifications unmuted");
    };

    window.setChatBubbleTheme = function(themeKey) {
      if (!activePrivateFriend || !activePrivateFriend.uid) return;
      gwChatThemesMap[activePrivateFriend.uid] = themeKey;
      safeSetStorage("gw_chat_themes_v1", JSON.stringify(gwChatThemesMap));
      const gradCls = getBubbleGradientClass(activePrivateFriend.uid);
      const inner = document.getElementById("privateChatMessagesInner");
      if (inner) {
        inner.querySelectorAll(".gw-my-chat-bubble").forEach(b => {
          b.className = `gw-my-chat-bubble px-3.5 py-2 rounded-2xl max-w-[80%] break-words text-[13px] leading-snug bg-gradient-to-r ${gradCls} text-white rounded-br-sm shadow`;
        });
      }
      showToast("🎨 Chat theme updated!");
    };

    window.promptChatNickname = function() {
      if (!activePrivateFriend || !activePrivateFriend.uid) return;
      const uid = activePrivateFriend.uid;
      const curr = gwChatNicknamesMap[uid] || activePrivateFriend.name || "";
      const next = window.prompt("Enter nickname for this player (leave blank to reset):", curr);
      if (next === null) return;
      const clean = String(next).trim().slice(0, 24);
      if (clean) {
        gwChatNicknamesMap[uid] = clean;
      } else {
        delete gwChatNicknamesMap[uid];
      }
      safeSetStorage("gw_chat_nicks_v1", JSON.stringify(gwChatNicknamesMap));
      const hdr = document.getElementById("privateChatHeader");
      const ciNm = document.getElementById("ciDisplayName");
      const nickSub = document.getElementById("ciNicknameSub");
      const finalNm = clean || activePrivateFriend.name || "Player";
      if (hdr) hdr.innerText = finalNm;
      if (ciNm) ciNm.innerText = finalNm;
      if (nickSub) nickSub.innerText = clean ? `Current: ${clean}` : "Set custom nickname";
      showToast(clean ? `✏️ Nickname set to ${clean}` : "✏️ Nickname reset");
    };

    window.switchChatInfoTab = function(tabKey) {
      gwActiveChatInfoTab = tabKey || "invites";
      ["invites", "all", "links"].forEach(k => {
        const b = document.getElementById(`ciTabBtn_${k}`);
        if (!b) return;
        b.className = (k === gwActiveChatInfoTab)
          ? "py-2 text-center border-b-2 border-white text-white text-xs font-extrabold flex items-center justify-center gap-1 cursor-pointer"
          : "py-2 text-center border-b-2 border-transparent text-slate-400 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer";
      });
      const body = document.getElementById("ciSharedTabBody");
      if (!body) return;
      const items = (gwActiveChatSharedMsgs || []).filter(m => {
        if (gwActiveChatInfoTab === "invites") return Boolean(m.customRoomCode);
        if (gwActiveChatInfoTab === "links") return /https?:\/\/|Code:/i.test(m.text || "");
        return Boolean(m.customRoomCode || m.challenge);
      });
      if (!items.length) {
        body.innerHTML = `<div class="py-10 text-center text-slate-500 text-xs">Nothing shared here yet.</div>`;
        return;
      }
      body.innerHTML = items.slice(-20).reverse().map(m => `
        <div class="bg-slate-900/80 border border-white/10 rounded-xl p-2.5 flex items-center justify-between gap-2">
          <p class="text-[11px] text-slate-200 truncate">${escapeHTML(m.text || "")}</p>
          ${m.customRoomCode ? `<button type="button" onclick="closeChatInfoPage(); joinCustomRoomByCode('${escapeHTML(m.customRoomCode)}')" class="bg-emerald-600 text-white text-[10px] font-bold px-2.5 py-1 rounded-lg shrink-0 cursor-pointer">Join</button>` : ''}
        </div>
      `).join("");
    };

    window.openPrivateChat = function(friendUid, friendName, chatId) {
      activePrivateFriend = { uid: friendUid, name: friendName, chatId };
      window.switchTab("chats");
      const inbox = document.getElementById("chatsInboxScreen");
      const reqScr = document.getElementById("chatsRequestsScreen");
      const thread = document.getElementById("chatsThreadScreen");
      if (inbox) inbox.classList.add("hidden");
      if (reqScr) reqScr.classList.add("hidden");
      if (thread) thread.classList.remove("hidden");
      setChatViewportLock(true);
      renderMyFriends();
      renderChatsInbox();

      const isBlockedNow = Boolean(blockedUsersMap[friendUid] || (myFriendsMap[friendUid] && myFriendsMap[friendUid].blocked));
      const avEl = document.getElementById("chatRoomAvatar");
      if (avEl) {
        const liveF = (latestOnlineList || []).find(x => x && x.uid === friendUid) || myFriendsMap[friendUid] || {};
        renderProfileAvatarIntoEl(avEl, liveF.avatarUrl || "", friendName || "P");
      }
      const blkBtn = document.getElementById("chatActionBlockBtn");
      if (blkBtn) blkBtn.innerText = isBlockedNow ? "Unblock" : "Block";
      document.getElementById("privateChatHeader").innerText = (gwChatNicknamesMap && gwChatNicknamesMap[friendUid]) ? gwChatNicknamesMap[friendUid] : friendName;
      const subEl = document.getElementById("privateChatSub");
      if (subEl) {
        if (isBlockedNow) {
          subEl.innerText = "Blocked — unblock to chat";
          subEl.className = "text-[10px] text-rose-400 truncate";
        } else {
          const isOnlineNow = (latestOnlineList || []).some(p => p && p.uid === friendUid);
          subEl.innerText = isOnlineNow ? "🟢 Active now" : "⚫ Offline";
          subEl.className = isOnlineNow ? "text-[10px] text-emerald-400 font-semibold truncate" : "text-[10px] text-slate-400 truncate";
        }
      }
      document.getElementById("privateChatInput").disabled = isBlockedNow;
      document.getElementById("privateChatInput").placeholder = isBlockedNow ? `${friendName} is blocked. Unblock to chat.` : `Message ${friendName}...`;
      document.getElementById("privateChatSendBtn").disabled = isBlockedNow;
      document.getElementById("inviteFriendGameBtn").classList.toggle("hidden", isBlockedNow);

      if (activePrivateChatRef) off(activePrivateChatRef);
      window.__gwRenderedChatKeys = new Set();
      window.__gwActiveChatId = chatId;
      const initBox = document.getElementById("privateChatMessages");
      if (initBox) initBox.innerHTML = `<div id="privateChatMessagesInner"></div>`;

      activePrivateChatRef = query(ref(db, `private_chats/${chatId}`), limitToLast(60));
      onValue(activePrivateChatRef, (snap) => {
        const box = document.getElementById("privateChatMessages");
        if (!box) return;
        let inner = document.getElementById("privateChatMessagesInner");
        if (!inner) {
          box.innerHTML = `<div id="privateChatMessagesInner"></div>`;
          inner = document.getElementById("privateChatMessagesInner");
        }
        if (!snap.exists()) {
          window.__gwRenderedChatKeys = new Set();
          inner.innerHTML = `<p id="gwChatEmptyHint" class="text-center text-xs text-slate-500 py-8">Say Hi to ${escapeHTML(friendName)}! 👋</p>`;
          return;
        }

        const nowMs = Date.now();
        const TTL_24H_MS = 86400000;
        const validItems = [];
        snap.forEach(c => {
          const m = c.val();
          if (!m) return;
          if (m.ts && (nowMs - Number(m.ts) >= TTL_24H_MS)) {
            remove(ref(db, `private_chats/${chatId}/${c.key}`)).catch(() => {});
            return;
          }
          validItems.push({ key: c.key, m });
        });

        gwActiveChatSharedMsgs = validItems.map(x => x.m);
        if (!validItems.length) {
          window.__gwRenderedChatKeys = new Set();
          inner.innerHTML = `<p id="gwChatEmptyHint" class="text-center text-xs text-slate-500 py-8">Say Hi to ${escapeHTML(friendName)}! 👋</p>`;
          return;
        }

        // Remove empty hint and any temporary optimistic bubbles once confirmed
        const emptyHint = document.getElementById("gwChatEmptyHint");
        if (emptyHint) emptyHint.remove();
        inner.querySelectorAll("[data-gw-optimistic='1']").forEach(n => n.remove());

        // Append ONLY new messages smoothly (zero full-list flicker; older messages glide UP cleanly!)
        const isFirstLoad = window.__gwRenderedChatKeys.size === 0;
        let addedAny = false;
        validItems.forEach(({ key, m }) => {
          if (window.__gwRenderedChatKeys.has(key)) return;
          window.__gwRenderedChatKeys.add(key);
          addedAny = true;
          const isMe = m.senderUid === currentUserUid;
          const row = document.createElement("div");
          row.className = `flex flex-col ${isMe ? 'items-end' : 'items-start'}${isFirstLoad ? '' : ' gw-msg-pop'}`;
          row.setAttribute("data-msg-key", key);
          const myGrad = getBubbleGradientClass(activePrivateFriend && activePrivateFriend.uid);
          row.innerHTML = `<div class="${isMe ? 'gw-my-chat-bubble ' : ''}px-3.5 py-2 rounded-2xl max-w-[80%] break-words text-[13px] leading-snug ${isMe ? `bg-gradient-to-r ${myGrad} text-white rounded-br-sm shadow` : 'bg-white/10 border border-white/10 text-slate-100 rounded-bl-sm'}">${cleanText(m.text)}${m.customRoomCode ? `<div class="mt-1.5"><button type="button" onclick="joinCustomRoomByCode('${escapeHTML(m.customRoomCode)}')" class="w-full text-left bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold px-3 py-1.5 rounded-xl cursor-pointer shadow">🎮 Tap to Join: ${escapeHTML(m.customRoomGame || "Custom Room")} (${escapeHTML(m.customRoomCode)})</button></div>` : ''}</div>`;
          inner.appendChild(row);
        });

        if (addedAny || isFirstLoad) {
          requestAnimationFrame(() => {
            box.scrollTop = box.scrollHeight;
          });
        }
      });
    };

    window.sendPrivateMessage = function(e) {
      e.preventDefault();
      if (!activePrivateFriend || !currentUserUid) return;
      if (blockedUsersMap[activePrivateFriend.uid] || (myFriendsMap[activePrivateFriend.uid] && myFriendsMap[activePrivateFriend.uid].blocked)) {
        showToast("🚫 Unblock this player first to send messages.");
        return;
      }
      const inp = document.getElementById("privateChatInput");
      const rawTxt = inp.value.trim();
      if (!rawTxt) return;
      const modRes = moderateOutgoingChatText(rawTxt);
      if (!modRes.allowed) { inp.value = ""; return; }
      const txt = modRes.text;

      // Instant 0ms optimistic bubble push-up before network roundtrip
      const box = document.getElementById("privateChatMessages");
      let inner = document.getElementById("privateChatMessagesInner");
      if (box && !inner) {
        box.innerHTML = `<div id="privateChatMessagesInner"></div>`;
        inner = document.getElementById("privateChatMessagesInner");
      }
      if (inner) {
        const emptyHint = document.getElementById("gwChatEmptyHint");
        if (emptyHint) emptyHint.remove();
        const optRow = document.createElement("div");
        optRow.className = "flex flex-col items-end gw-msg-pop";
        optRow.setAttribute("data-gw-optimistic", "1");
        optRow.innerHTML = `<div class="px-3.5 py-2 rounded-2xl max-w-[80%] break-words text-[13px] leading-snug bg-gradient-to-r from-indigo-500 via-purple-500 to-fuchsia-500 text-white rounded-br-sm shadow">${cleanText(txt)}</div>`;
        inner.appendChild(optRow);
        if (box) box.scrollTop = box.scrollHeight;
      }

      inp.value = "";
      // Keep focus locked on input so mobile keyboard NEVER flickers or closes!
      try { inp.focus({ preventScroll: true }); } catch (err) { inp.focus(); }

      gwSendChatMessage(ref(db, `private_chats/${activePrivateFriend.chatId}`), {
        senderUid: currentUserUid,
        senderName: playerName,
        text: txt,
        ts: Date.now()
      }, "friend");
    };

    window.inviteCurrentFriendToGame = function() {
      if (!activePrivateFriend || !activePrivateFriend.uid) {
        showToast("⚠️ Select a friend from the list first!");
        return;
      }
      openChallengeGamePicker(activePrivateFriend.uid, activePrivateFriend.name);
    };

    // ==================== ARCADE & ZERO-LAG SYNCED MATCHMAKING (COMPACT SQUARE TILE GRID) ====================
    let activeArcadeCategory = "all";
    let activeArcadeMode = "all"; // all | online | offline
    let activeArcadeSize = "all"; // all | solo | duo | squad

    function classifyGameSmartMeta(g) {
      const cap = GameWiseMasterAI.classifyPlayerCapacity(g);
      const sizeKey = cap <= 1 ? "solo" : (cap === 2 ? "duo" : "squad");
      const textHint = `${g.title || ""} ${g.category || ""} ${g.description || ""}`.toLowerCase();
      const explicitOffline = /(offline|single\s*player|solo\s*only|practice\s*only)/.test(textHint);
      const modeKey = (cap <= 1 || explicitOffline) ? "offline" : "online";
      return { cap, sizeKey, modeKey };
    }

    window.setArcadeCategoryFilter = function(catKey) {
      activeArcadeCategory = String(catKey || "all").toLowerCase();
      ["all", "board", "puzzle", "action", "arcade"].forEach(k => {
        const b = document.getElementById(`cat-filter-${k}`);
        if (!b) return;
        b.className = (k === activeArcadeCategory)
          ? "text-[11px] font-bold px-2.5 py-1 rounded-lg bg-indigo-600 text-white gw-force-white transition cursor-pointer shrink-0"
          : "text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-800/90 text-slate-300 hover:text-white transition cursor-pointer shrink-0";
      });
      renderGames();
    };

    window.setArcadeModeFilter = function(modeKey) {
      activeArcadeMode = String(modeKey || "all").toLowerCase();
      ["all", "online", "offline"].forEach(k => {
        const b = document.getElementById(`mode-filter-${k}`);
        if (!b) return;
        b.className = (k === activeArcadeMode)
          ? "text-[10px] sm:text-[11px] font-bold px-2.5 py-1 rounded-full bg-sky-600 text-white gw-force-white transition cursor-pointer shrink-0"
          : "text-[10px] sm:text-[11px] font-bold px-2.5 py-1 rounded-full bg-white/10 border border-white/10 text-slate-300 hover:text-white transition cursor-pointer shrink-0";
      });
      renderGames();
    };

    window.setArcadeSizeFilter = function(sizeKey) {
      activeArcadeSize = String(sizeKey || "all").toLowerCase();
      ["all", "solo", "duo", "squad"].forEach(k => {
        const b = document.getElementById(`size-filter-${k}`);
        if (!b) return;
        b.className = (k === activeArcadeSize)
          ? "text-[10px] font-bold px-2 py-1 rounded-full bg-emerald-600 text-white gw-force-white transition cursor-pointer shrink-0"
          : "text-[10px] font-bold px-2 py-1 rounded-full bg-white/10 border border-white/10 text-slate-300 hover:text-white transition cursor-pointer shrink-0";
      });
      renderGames();
    };

    window.resetAllArcadeFilters = function() {
      activeArcadeCategory = "all";
      activeArcadeMode = "all";
      activeArcadeSize = "all";
      window.setArcadeCategoryFilter("all");
      window.setArcadeModeFilter("all");
      window.setArcadeSizeFilter("all");
    };

    function getShortCategoryLabel(catStr) {
      const c = String(catStr || "Arcade").toLowerCase();
      if (c.includes("board")) return "Board";
      if (c.includes("puzzle")) return "Puzzle";
      if (c.includes("action")) return "Action";
      return "Arcade";
    }


    // ==================== ACCURATE REAL-PLAYER-ONLY LIVE GAME COUNTER (0, 1, 2, 1K) ====================
    var gwLiveGamePlayerCounts = {};
    var gwMyActiveGameId = "";

    function formatCompactPlayerCount(n) {
      const num = Math.max(0, Math.floor(Number(n) || 0));
      if (num >= 1000000) return (num / 1000000).toFixed(num % 1000000 === 0 ? 0 : 1).replace(/\.0$/, "") + "M";
      if (num >= 1000) return (num / 1000).toFixed(num % 1000 === 0 ? 0 : 1).replace(/\.0$/, "") + "K";
      return String(num);
    }

    function setMyActiveGamePresence(gameIdStr) {
      gwMyActiveGameId = gameIdStr ? String(gameIdStr) : "";
      if (deviceId && currentUserUid) {
        update(ref(db, `presence/${deviceId}`), {
          activeGameId: gwMyActiveGameId,
          ts: Date.now()
        }).catch(() => {});
      }
      if (Array.isArray(latestOnlineList)) {
        latestOnlineList.forEach(u => {
          if (u && (u.deviceId === deviceId || u.uid === currentUserUid)) {
            u.activeGameId = gwMyActiveGameId;
          }
        });
        syncLiveGamePlayerCountsFromPresence(latestOnlineList);
      }
    }

    function syncLiveGamePlayerCountsFromPresence(realUsersList) {
      const counts = {};
      (realUsersList || []).forEach(u => {
        if (!u || u.isAI) return;
        const gid = u.activeGameId ? String(u.activeGameId) : "";
        if (gid) counts[gid] = (counts[gid] || 0) + 1;
      });
      gwLiveGamePlayerCounts = counts;
      document.querySelectorAll("[data-gw-game-count]").forEach(el => {
        const gid = el.getAttribute("data-gw-game-count");
        const c = counts[gid] || 0;
        const numEl = el.querySelector(".gw-live-count-num");
        if (numEl) numEl.textContent = formatCompactPlayerCount(c);
        else el.textContent = formatCompactPlayerCount(c);
        el.classList.toggle("is-active", c > 0);
        el.title = `${c} real player${c === 1 ? "" : "s"} playing now`;
      });
    }

    // Scroll-reveal: game tiles rise in as they enter the viewport (v69).
    const gwRevealedTileIds = new Set();
    const gwPrefersReducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const gwTileRevealObserver = (typeof window.IntersectionObserver === "function")
      ? new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const el = entry.target;
            el.classList.add("gw-in");
            if (el.dataset.gwRid) gwRevealedTileIds.add(el.dataset.gwRid);
            gwTileRevealObserver.unobserve(el);
          });
        }, { rootMargin: "0px 0px -6% 0px", threshold: 0.08 })
      : null;
    function applyArcadeScrollReveal(grid) {
      if (!grid || !gwTileRevealObserver || gwPrefersReducedMotion()) return;
      Array.prototype.forEach.call(grid.children, (el, idx) => {
        const rid = el.dataset.gwRid || (el.getAttribute("onclick") || "tile-" + idx);
        el.dataset.gwRid = rid;
        if (gwRevealedTileIds.has(rid)) {
          el.classList.remove("gw-reveal");
          el.classList.add("gw-in");
          return;
        }
        if (el.classList.contains("gw-in")) return;
        el.classList.add("gw-reveal");
        el.style.transitionDelay = Math.min(idx * 28, 240) + "ms";
        gwTileRevealObserver.observe(el);
      });
    }
    window.applyArcadeScrollReveal = applyArcadeScrollReveal;

    function renderGames() {
      const grid = document.getElementById("gamesGrid");
      if (!grid) return;
      if (!Array.isArray(allLiveGames)) allLiveGames = [];

      const hasAnyFilter = (activeArcadeCategory !== "all" || activeArcadeMode !== "all" || activeArcadeSize !== "all");
      const filteredGames = allLiveGames.filter(g => {
        if (activeArcadeCategory !== "all" && !String(g.category || "").toLowerCase().includes(activeArcadeCategory)) return false;
        const meta = classifyGameSmartMeta(g);
        if (activeArcadeMode !== "all" && meta.modeKey !== activeArcadeMode) return false;
        if (activeArcadeSize !== "all" && meta.sizeKey !== activeArcadeSize) return false;
        return true;
      });

      const countEl = document.getElementById("gameCountLabel");
      if (countEl) {
        countEl.innerText = !approvedGamesLoaded && !allLiveGames.length
          ? "Syncing..."
          : (!hasAnyFilter ? `${allLiveGames.length} Live` : `${filteredGames.length} / ${allLiveGames.length}`);
      }

      if (!filteredGames.length) {
        grid.innerHTML = !approvedGamesLoaded
          ? `
          <div class="col-span-full glass rounded-2xl p-6 text-center space-y-2">
            <p class="text-2xl animate-pulse">🎮</p>
            <p class="text-xs font-bold text-slate-300">Loading live games...</p>
          </div>
        `
          : `
          <div class="col-span-full glass rounded-2xl p-6 text-center space-y-2">
            <p class="text-2xl">🎮</p>
            <p class="text-xs font-bold text-slate-300">${!hasAnyFilter ? "No games live yet. Upload a game from Studio!" : "No games match this filter."}</p>
            ${hasAnyFilter ? `<button type="button" onclick="resetAllArcadeFilters()" class="text-[11px] bg-indigo-600 hover:bg-indigo-500 text-white gw-force-white font-bold px-3 py-1.5 rounded-lg cursor-pointer">Show All Games</button>` : ""}
          </div>
        `;
      } else {
        grid.innerHTML = filteredGames.map(g => {
          const shortCat = getShortCategoryLabel(g.category);
          const isLand = g.orientation === "landscape";
          const smartMeta = classifyGameSmartMeta(g);
          const capNum = smartMeta.cap;
          const capPill = `${capNum === 1 ? "1P" : `${capNum}P`} • ${smartMeta.modeKey === "offline" ? "Offline" : "Online"}`;
          return `
            <button type="button" onclick="startMatchmaking('${escapeHTML(g.id)}')" class="gw-game-tile gw-tile-surface rounded-2xl overflow-hidden flex flex-col text-left cursor-pointer no-select p-1.5 sm:p-2 gap-1.5">
              <div class="gw-icon-stage rounded-xl ${g.iconData ? 'bg-slate-950/95 border border-white/10' : `bg-gradient-to-br ${g.color}`} p-1">
                ${g.iconData
                  ? `<img src="${escapeHTML(g.iconData)}" alt="${escapeHTML(g.title)}" loading="lazy" decoding="async" class="gw-icon-img rounded-lg" />`
                  : `<span class="text-3xl sm:text-4xl">${g.icon}</span>`
                }
                <span class="absolute top-1 left-1 text-[8px] sm:text-[9px] font-extrabold bg-black/75 px-1.5 py-0.5 rounded-md text-white gw-force-white leading-none">
                  ${escapeHTML(shortCat)} • ${capPill}
                </span>
                ${isLand ? `<span class="absolute top-1 right-1 text-[8px] sm:text-[9px] bg-indigo-600/85 px-1 py-0.5 rounded-md text-white gw-force-white leading-none" title="Landscape"><span class="gw-ico gw-ico-sm" aria-hidden="true">stay_current_landscape</span></span>` : ""}
                <span data-gw-game-count="${escapeHTML(g.id)}" title="${(gwLiveGamePlayerCounts[g.id] || 0)} real players playing" class="gw-live-count-pill${(gwLiveGamePlayerCounts[g.id] || 0) > 0 ? ' is-active' : ''} absolute bottom-1.5 right-1.5"><span class="gw-live-count-dot"></span><span class="gw-live-count-num">${formatCompactPlayerCount(gwLiveGamePlayerCounts[g.id] || 0)}</span></span>
              </div>
              <div class="px-0.5 space-y-1 w-full">
                <h4 class="font-extrabold text-[11px] sm:text-xs text-white leading-tight truncate">${escapeHTML(g.title)}</h4>
                <div class="flex items-center justify-between gap-1">
                  <span class="text-[9px] ${isAdminGameRecord(g) ? 'text-amber-300 font-bold' : 'text-slate-400'} truncate flex items-center gap-0.5">${escapeHTML(getGameDisplayAuthor(g))} ${getPublicRoleBadgeHtml(g.authorEmail, isAdminGameRecord(g) ? "admin" : (g.type === "custom" ? "dev" : ""), isEmailVerifiedDeveloper(g.authorEmail), true)}</span>
                  <span class="text-[9px] font-extrabold bg-indigo-600/90 text-white gw-force-white px-1.5 py-0.5 rounded-md shrink-0"><span class="gw-ico gw-ico-sm" aria-hidden="true">play_arrow</span> Play</span>
                </div>
              </div>
            </button>
          `;
        }).join("");
      }

      applyArcadeScrollReveal(grid);

      const sel = document.getElementById("roomGameSelect");
      if (sel) {
        sel.innerHTML = allLiveGames.map(g => `<option value="${escapeHTML(g.id)}">${escapeHTML(g.title)}</option>`).join("");
      }
    }

    let lastRandomGameId = null;
    let randomShuffleBag = [];

    function pickSecureRandomIndex(maxExclusive) {
      if (maxExclusive <= 1) return 0;
      if (window.crypto && typeof window.crypto.getRandomValues === "function") {
        const arr = new Uint32Array(1);
        const maxValid = Math.floor(0xffffffff / maxExclusive) * maxExclusive;
        let val = 0;
        do {
          window.crypto.getRandomValues(arr);
          val = arr[0];
        } while (val >= maxValid);
        return val % maxExclusive;
      }
      return Math.floor(Math.random() * maxExclusive);
    }

    function refillBalancedShuffleBag(activePool) {
      const ids = activePool.map(g => g.id);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = pickSecureRandomIndex(i + 1);
        const tmp = ids[i];
        ids[i] = ids[j];
        ids[j] = tmp;
      }
      // Avoid immediate back-to-back repeat across bag boundary
      if (ids.length > 1 && lastRandomGameId && ids[0] === lastRandomGameId) {
        const swapIdx = 1 + pickSecureRandomIndex(ids.length - 1);
        const tmp = ids[0];
        ids[0] = ids[swapIdx];
        ids[swapIdx] = tmp;
      }
      randomShuffleBag = ids;
    }

    window.quickRandomGame = function() {
      // v101: Random Match ka game ab SHARED hai. Pehle har client apna alag game
      // chunta tha, is liye do players kabhi ek doosre se nahi milte the. Ab same
      // 5-minute window me Random dabane wale sab ek hi game me jaate hain.
      const activePool = Array.isArray(allLiveGames)
        ? allLiveGames.filter(g => g && g.id && getGameCapacity(g) >= 2)
        : [];
      if (!activePool.length) {
        showToast("No active multiplayer games available right now.");
        return;
      }

      const ordered = activePool.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const bucket = Math.floor(Date.now() / 300000);
      const chosenId = ordered[bucket % ordered.length].id;
      lastRandomGameId = chosenId;
      startMatchmaking(chosenId);
    };


    // ==================== CUSTOM ROOMS (ZERO AI, 2/3/4 PLAYERS, IN-ROOM GAME FILTER & FRIEND CHAT SHARE) ====================
    let crSelectedPlayerCount = 2;
    let crSelectedCategory = "all";
    let crLobbyCategory = "all";
    let activeCustomRoomId = "";
    let activeCustomRoomRef = null;
    let activeCustomRoomData = null;
    let crAutoLaunching = false;

    function getGamesForCustomRoomCapacity(cap, catFilter) {
      const targetCap = Math.max(2, Math.min(4, Number(cap) || 2));
      return (allLiveGames || []).filter(g => {
        if (!g) return false;
        const gCap = getGameCapacity(g);
        // Only multiplayer games (never 1P Solo); for 2P show 2P/multiplayer games, for 3/4P show >=3P or multiplayer games
        if (gCap <= 1) return false;
        if (targetCap === 2 && gCap > 2) return false;
        if (targetCap >= 3 && gCap < 3 && gCap !== 2) return false;
        if (catFilter && catFilter !== "all") {
          const gCat = String(g.category || "Arcade").toLowerCase();
          if (gCat.indexOf(String(catFilter).toLowerCase()) === -1) return false;
        }
        return true;
      });
    }

    function populateCustomRoomGameSelect(selectElId, cap, catFilter, preferGameId = "") {
      const sel = document.getElementById(selectElId);
      if (!sel) return;
      let list = getGamesForCustomRoomCapacity(cap, catFilter);
      if (!list.length) {
        // Fallback to any multiplayer game matching category if strict cap has 0
        list = (allLiveGames || []).filter(g => getGameCapacity(g) >= 2);
      }
      if (!list.length) list = allLiveGames || [];
      sel.innerHTML = list.map(g => `<option value="${escapeHTML(g.id)}">${escapeHTML(g.title)} (${getGameCapacity(g)}P • ${escapeHTML(g.category || "Arcade")})</option>`).join("");
      if (preferGameId && list.some(g => g.id === preferGameId)) {
        sel.value = preferGameId;
      }
    }

    window.selectCustomRoomPlayerCount = function(n) {
      crSelectedPlayerCount = Math.max(2, Math.min(4, Number(n) || 2));
      [2, 3, 4].forEach(k => {
        const b = document.getElementById(`crCountBtn${k}`);
        if (!b) return;
        b.className = (k === crSelectedPlayerCount)
          ? "py-2 rounded-xl text-xs font-extrabold bg-emerald-600 text-white border border-emerald-400/60 cursor-pointer"
          : "py-2 rounded-xl text-xs font-bold bg-slate-900 text-slate-300 border border-slate-700 cursor-pointer";
      });
      populateCustomRoomGameSelect("customRoomGameSelect", crSelectedPlayerCount, crSelectedCategory);
    };

    window.selectCustomRoomCategory = function(cat) {
      crSelectedCategory = cat || "all";
      ["all", "Board", "Puzzle", "Action", "Arcade"].forEach(c => {
        const b = document.getElementById(`crCatBtn_${c}`);
        if (!b) return;
        b.className = (c === crSelectedCategory)
          ? "px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-indigo-600 text-white shrink-0 cursor-pointer"
          : "px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-900 text-slate-300 border border-slate-700 shrink-0 cursor-pointer";
      });
      populateCustomRoomGameSelect("customRoomGameSelect", crSelectedPlayerCount, crSelectedCategory);
    };

    window.openCustomRoomModal = function() {
      if (!allLiveGames.length) {
        showToast("⏳ Games loading... Try again in a moment.");
        return;
      }
      const m = document.getElementById("customRoomCreateModal");
      if (m) m.classList.remove("hidden");
      window.selectCustomRoomPlayerCount(2);
      window.selectCustomRoomCategory("all");
    };

    window.closeCustomRoomCreateModal = function() {
      const m = document.getElementById("customRoomCreateModal");
      if (m) m.classList.add("hidden");
    };

    function getCustomRoomShareUrl(code) {
      const base = (window.location.origin + window.location.pathname).split("?")[0];
      return `${base}?croom=${encodeURIComponent(code)}`;
    }

    window.createCustomNoAiRoom = async function() {
      if (!currentUserUid) {
        showToast("⏳ Connecting to server... Try again in 2 seconds.");
        return;
      }
      const sel = document.getElementById("customRoomGameSelect");
      const gid = sel ? sel.value : "";
      const chosenGame = allLiveGames.find(g => g.id === gid) || allLiveGames[0];
      if (!chosenGame) return;

      const code = "CR" + String(Math.floor(1000 + Math.random() * 9000));
      const cap = crSelectedPlayerCount;
      crAutoLaunching = false;
      activeCustomRoomId = code;

      const payload = {
        roomId: code,
        isCustomRoom: true,
        maxPlayers: cap,
        gameMaxPlayers: cap,
        zeroAI: true,
        status: "waiting",
        hostUid: currentUserUid,
        hostName: playerName,
        player1Uid: currentUserUid,
        player1: playerName,
        gameId: chosenGame.id,
        gameTitle: chosenGame.title,
        gameCategory: chosenGame.category || "Arcade",
        gameOrientation: chosenGame.orientation || "auto",
        gameType: chosenGame.type || "builtin",
        gameUrl: chosenGame.url || "",
        gameCode: chosenGame.code || "",
        gameIconData: chosenGame.iconData || "",
        gameAuthor: chosenGame.author || "GameWise",
        createdAt: Date.now(),
        players: {
          [currentUserUid]: {
            uid: currentUserUid,
            deviceId: deviceId,
            name: playerName,
            avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
            role: "p1",
            ready: true,
            isAI: false,
            ts: Date.now()
          }
        },
        seats: {
          p1: currentUserUid
        },
        state: {
          board: ["", "", "", "", "", "", "", "", ""],
          turn: "p1",
          turnRole: "p1",
          turnSeq: 1,
          turnUid: currentUserUid,
          turnDeviceId: deviceId,
          turnHolderName: playerName,
          winner: "",
          p1Score: 0, p2Score: 0, p3Score: 0, p4Score: 0
        }
      };

      // 0ms INSTANT UI RESPONSE: Close create modal and open lobby immediately while syncing in background!
      activeCustomRoomData = payload;
      window.closeCustomRoomCreateModal();
      const codeEl = document.getElementById("crLobbyCodeText");
      const linkEl = document.getElementById("crLobbyShareLinkText");
      const cntEl = document.getElementById("crLobbyCountBadge");
      const capEl = document.getElementById("crLobbyCapLabel");
      if (codeEl) codeEl.innerText = code;
      if (linkEl) linkEl.innerText = `Room: ${chosenGame.title || "GameWise"} (${cap}P) • Code: ${code}`;
      if (cntEl) cntEl.innerText = `1 / ${cap} Real Players`;
      if (capEl) capEl.innerText = `${cap}P`;
      openCustomRoomLobbyWatcher(code);

      set(ref(db, `game_rooms/${code}`), payload).then(() => {
        onDisconnect(ref(db, `game_rooms/${code}/players/${currentUserUid}`)).remove().catch(() => {});
      }).catch(() => {
        showToast("⚠️ Could not create room. Please check connection and try again.");
      });
    };

    window.joinCustomRoomFromInput = function() {
      const inp = document.getElementById("customRoomJoinCodeInput");
      const code = inp ? inp.value.replace(/[^0-9A-Za-z]/g, "").trim().toUpperCase() : "";
      if (!code || code.length < 4) {
        showToast("⚠️ Enter valid Custom Room Code!");
        return;
      }
      window.joinCustomRoomByCode(code);
    };

    window.joinCustomRoomByCode = async function(rawCode) {
      const code = String(rawCode || "").replace(/[^0-9A-Za-z]/g, "").trim().toUpperCase();
      if (!code) return;
      const myUid = (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      if (!myUid) {
        showToast("⏳ Connecting to server... Try again in 2 seconds.");
        return;
      }
      currentUserUid = myUid;

      const snap = await get(ref(db, `game_rooms/${code}`)).catch(() => null);
      if (!snap || !snap.exists()) {
        showToast("❌ Custom Room not found or expired!");
        return;
      }
      const rData = snap.val();
      const maxP = Math.max(2, Math.min(4, Number(rData.maxPlayers) || 2));
      const playersObj = (rData.players && typeof rData.players === "object") ? rData.players : {};
      const existingList = Object.values(playersObj).filter(p => p && p.uid && !p.isAI);

      const alreadyIn = existingList.some(p => p.uid === myUid);
      if (!alreadyIn) {
        // Strict Full-Room Lock: Once room is full/started, link & code become completely useless!
        if (rData.status !== "waiting" || existingList.length >= maxP) {
          showToast("🔒 This room is full! The invite link & code are no longer active.");
          return;
        }
        // v101: seat claim ab ATOMIC transaction hai. Pehle 3 guests ne ek saath join
        // kiya to do ko same seat (p3) mil jata tha aur turn system uljh jata tha.
        let assignedRole = "";
        let claimRes = null;
        try {
          claimRes = await runTransaction(ref(db, `game_rooms/${code}/players`), (cur) => {
            const map = (cur && typeof cur === "object") ? { ...cur } : {};
            const list = Object.values(map).filter(p => p && p.uid && !p.isAI);
            if (list.some(p => p.uid === myUid)) return map; // already seated
            if (list.length >= maxP) return undefined;        // room full -> abort
            const taken = new Set(list.map(p => String(p.role || "")));
            let role = "";
            for (let s = 1; s <= maxP; s++) {
              if (!taken.has(`p${s}`)) { role = `p${s}`; break; }
            }
            if (!role) return undefined;
            map[myUid] = {
              uid: myUid,
              deviceId: deviceId,
              name: playerName,
              avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
              role: role,
              ready: false,
              isAI: false,
              ts: Date.now()
            };
            return map;
          });
        } catch (e) { claimRes = null; }

        const claimedPlayers = (claimRes && claimRes.snapshot && claimRes.snapshot.exists()) ? claimRes.snapshot.val() : null;
        if (claimedPlayers && claimedPlayers[myUid]) {
          assignedRole = String(claimedPlayers[myUid].role || "");
        }
        if (!assignedRole && !claimRes) {
          // Network/rules ne transaction fail kiya: legacy best-effort seat pick.
          const takenRoles = new Set(existingList.map(p => p.role).filter(Boolean));
          for (let s = 1; s <= maxP; s++) {
            if (!takenRoles.has(`p${s}`)) { assignedRole = `p${s}`; break; }
          }
          if (assignedRole) {
            await update(ref(db, `game_rooms/${code}/players/${myUid}`), {
              uid: myUid, deviceId, name: playerName,
              avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
              role: assignedRole, ready: false, isAI: false, ts: Date.now()
            }).catch(() => {});
          }
        }
        if (!assignedRole) {
          showToast("🔒 This room is full! The invite link & code are no longer active.");
          return;
        }

        const finalCount = Object.values(claimedPlayers || {}).filter(p => p && p.uid && !p.isAI).length || (existingList.length + 1);
        const updates = { [`seats/${assignedRole}`]: myUid };
        if (finalCount >= maxP) updates.status = "full";
        await update(ref(db, `game_rooms/${code}`), updates).catch(() => {});
        onDisconnect(ref(db, `game_rooms/${code}/players/${myUid}`)).remove().catch(() => {});
      }

      window.closeCustomRoomCreateModal();
      openCustomRoomLobbyWatcher(code);
    };

    function openCustomRoomLobbyWatcher(code) {
      activeCustomRoomId = code;
      crAutoLaunching = false;
      crLobbyCategory = "all";
      const modal = document.getElementById("customRoomLobbyModal");
      if (modal) modal.classList.remove("hidden");
      const picker = document.getElementById("crFriendSharePicker");
      if (picker) picker.classList.add("hidden");

      if (activeCustomRoomRef) off(activeCustomRoomRef);
      activeCustomRoomRef = ref(db, `game_rooms/${code}`);
      onValue(activeCustomRoomRef, async (snap) => {
        if (!snap || !snap.exists()) {
          window.leaveCustomRoomLobby(true);
          showToast("Custom Room closed by host.");
          return;
        }
        const r = snap.val();
        activeCustomRoomData = r;
        const maxP = Math.max(2, Math.min(4, Number(r.maxPlayers) || 2));
        const isHost = (r.hostUid === currentUserUid);
        const players = Object.values((r.players && typeof r.players === "object") ? r.players : {})
          .filter(p => p && p.uid && !p.isAI)
          .sort((a, b) => String(a.role || "").localeCompare(String(b.role || "")));

        const codeEl = document.getElementById("crLobbyCodeText");
        const linkEl = document.getElementById("crLobbyShareLinkText");
        const pillEl = document.getElementById("crLobbyStatusPill");
        const cntEl = document.getElementById("crLobbyCountBadge");
        const capEl = document.getElementById("crLobbyCapLabel");
        const shareAct = document.getElementById("crLobbyShareActions");
        if (codeEl) codeEl.innerText = code;
        if (linkEl) linkEl.innerText = `Room: ${r.gameTitle || "GameWise"} (${maxP}P) • Code: ${code}`;
        if (cntEl) cntEl.innerText = `${players.length} / ${maxP} Real Players`;
        if (capEl) capEl.innerText = `${maxP}P`;

        const isFull = (players.length >= maxP) || (r.status === "full") || (r.status === "started") || (r.status === "matched");
        if (pillEl) {
          pillEl.innerText = isFull ? "FULL • LINK EXPIRED" : "OPEN";
          pillEl.className = isFull
            ? "text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/35"
            : "text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/35";
        }
        if (shareAct) shareAct.classList.toggle("hidden", isFull);

        const hostCatRow = document.getElementById("crLobbyCatRow");
        const hostSel = document.getElementById("crLobbyGameSelect");
        const guestTxt = document.getElementById("crLobbyGuestGameText");
        if (isHost) {
          if (hostCatRow) hostCatRow.classList.remove("hidden");
          if (hostSel) {
            hostSel.classList.remove("hidden");
            populateCustomRoomGameSelect("crLobbyGameSelect", maxP, crLobbyCategory, r.gameId);
          }
          if (guestTxt) guestTxt.classList.add("hidden");
        } else {
          if (hostCatRow) hostCatRow.classList.add("hidden");
          if (hostSel) hostSel.classList.add("hidden");
          if (guestTxt) {
            guestTxt.classList.remove("hidden");
            guestTxt.innerText = `Selected Game: ${r.gameTitle || "Game"} (${maxP}P)`;
          }
        }

        const listEl = document.getElementById("crLobbyPlayersList");
        if (listEl) {
          const rows = [];
          for (let i = 0; i < maxP; i++) {
            const p = players[i];
            if (p) {
              const isPlayerReady = (p.uid === r.hostUid) || (p.ready === true);
              const crAv = sanitizeSafeAvatarUrl(p.avatarUrl || "");
              const crInit = escapeHTML((String(p.name || "P").trim().charAt(0) || "P").toUpperCase());
              rows.push(`
                <div class="flex items-center justify-between bg-emerald-500/15 border border-emerald-500/30 rounded-xl px-3 py-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(p.uid)}" data-name="${escapeHTML(p.name || "Player")}" data-avatar="${escapeHTML(crAv)}" class="w-7 h-7 rounded-full bg-slate-900 border border-emerald-400/50 text-white text-[10px] font-black flex items-center justify-center overflow-hidden shrink-0 cursor-pointer">${crAv ? `<img src="${escapeHTML(crAv)}" alt="" class="w-full h-full object-cover" />` : crInit}</button>
                    <span class="text-xs font-extrabold text-emerald-200 truncate">P${i + 1}: ${escapeHTML(p.name || "Player")}${p.uid === r.hostUid ? ' <span class="text-[9px] font-semibold text-sky-300">host</span>' : ""}</span>
                  </div>
                  <span class="text-[10px] font-black ${isPlayerReady ? 'text-emerald-300' : 'text-amber-300'}">${p.uid === r.hostUid ? 'HOST' : (isPlayerReady ? '✅ READY' : '⏳ WAIT')}</span>
                </div>
              `);
            } else {
              rows.push(`
                <div class="flex items-center justify-between bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-2">
                  <span class="text-xs font-semibold text-slate-500">P${i + 1}: Waiting for real player...</span>
                  <span class="text-[10px] font-bold text-slate-600">OPEN</span>
                </div>
              `);
            }
          }
          listEl.innerHTML = rows.join("");
        }

        // Host gets ONLY Start button; Other players get ONLY Ready button (NO auto-start!)
        const hostStartBtn = document.getElementById("crHostStartBtn");
        const playerReadyBtn = document.getElementById("crPlayerReadyBtn");
        const myRec = players.find(p => p.uid === currentUserUid) || {};
        if (isHost) {
          if (hostStartBtn) {
            hostStartBtn.classList.remove("hidden");
            const roomFull = players.length >= maxP;
            hostStartBtn.disabled = !roomFull;
            hostStartBtn.className = roomFull
              ? "w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs py-3 rounded-xl shadow cursor-pointer"
              : "w-full bg-slate-700 text-slate-400 font-extrabold text-xs py-3 rounded-xl cursor-not-allowed";
            hostStartBtn.innerText = roomFull
              ? `▶ Start Game (${players.length} Players)`
              : `⏳ Waiting for players (${players.length}/${maxP})`;
          }
          if (playerReadyBtn) playerReadyBtn.classList.add("hidden");
        } else {
          if (hostStartBtn) hostStartBtn.classList.add("hidden");
          if (playerReadyBtn) {
            playerReadyBtn.classList.remove("hidden");
            const amReady = (myRec.ready === true);
            playerReadyBtn.innerText = amReady ? "✅ Ready! (Tap to Cancel)" : "⚡ Tap When Ready";
            playerReadyBtn.className = amReady
              ? "w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs py-3 rounded-xl shadow cursor-pointer"
              : "w-full bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-extrabold text-xs py-3 rounded-xl cursor-pointer";
          }
        }

        // Launch match ONLY when Host explicitly clicks Start Game (status === "started")!
        if (!crAutoLaunching && (r.status === "started" || r.status === "matched")) {
          crAutoLaunching = true;
          activeGameObj = resolveGameObjectFromRoomData({
            gameId: r.gameId,
            gameTitle: r.gameTitle,
            gameCategory: r.gameCategory,
            gameOrientation: r.gameOrientation,
            gameMaxPlayers: maxP,
            gameType: r.gameType,
            gameUrl: r.gameUrl,
            gameCode: r.gameCode,
            gameIconData: r.gameIconData,
            gameAuthor: r.gameAuthor
          });
          const mySeat = players.find(p => p.uid === currentUserUid);
          myRole = (mySeat && mySeat.role) || "p1";
          isBotMatch = false;

          // Build 100% Real-Player roster (Zero AI!)
          const realRoster = players.map((p, idx) => ({
            slot: p.role || `p${idx + 1}`,
            uid: p.uid,
            deviceId: p.deviceId || "",
            name: p.name || `Player ${idx + 1}`,
            isAI: false
          }));
          GameWiseMasterAI.setActiveRoster(realRoster);

          if (activeCustomRoomRef) { off(activeCustomRoomRef); activeCustomRoomRef = null; }
          if (modal) modal.classList.add("hidden");
          const others = realRoster.filter(x => x.uid !== currentUserUid);
          const opp = others[0] || {};
          document.getElementById("gameModal").classList.remove("hidden");
          enterGameRoom(code, opp.uid || "", realRoster.length > 2 ? `${realRoster.length} Real Players` : (opp.name || "Player"), false);
        }
      });
    }

    window.toggleCustomRoomPlayerReady = function() {
      if (!activeCustomRoomId || !activeCustomRoomData || !currentUserUid) return;
      if (activeCustomRoomData.hostUid === currentUserUid) return;
      const myP = activeCustomRoomData.players && activeCustomRoomData.players[currentUserUid];
      const nextReady = !(myP && myP.ready === true);
      if (myP) myP.ready = nextReady;
      const btn = document.getElementById("crPlayerReadyBtn");
      if (btn) {
        btn.innerText = nextReady ? "✅ Ready! (Tap to Cancel)" : "⚡ Tap When Ready";
        btn.className = nextReady
          ? "w-full bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs py-3 rounded-xl shadow cursor-pointer"
          : "w-full bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-extrabold text-xs py-3 rounded-xl cursor-pointer";
      }
      update(ref(db, `game_rooms/${activeCustomRoomId}/players/${currentUserUid}`), {
        ready: nextReady
      }).catch(() => {});
    };

    window.hostStartCustomRoomGame = async function() {
      if (!activeCustomRoomId || !activeCustomRoomData || activeCustomRoomData.hostUid !== currentUserUid) return;
      const r = activeCustomRoomData;
      const maxP = Math.max(2, Math.min(4, Number(r.maxPlayers) || 2));
      const players = Object.values((r.players && typeof r.players === "object") ? r.players : {})
        .filter(p => p && p.uid && !p.isAI)
        .sort((a, b) => String(a.role || "").localeCompare(String(b.role || "")));
      if (players.length < 2) {
        showToast("⏳ Wait for at least 1 more real player to join!");
        return;
      }
      const unready = players.filter(p => p.uid !== r.hostUid && p.ready !== true);
      if (unready.length) {
        showToast(`⏳ Waiting for ${unready[0].name || "player"} to tap Ready!`);
        return;
      }
      // v101: 4P room ko sirf 2 players par start mat karo — khaali p3/p4 seats ke
      // saath game ka turn cycle adhoora reh jata tha.
      if (players.length < maxP) {
        const need = maxP - players.length;
        showToast(`⏳ Waiting for ${need} more player${need > 1 ? "s" : ""} to join!`);
        return;
      }
      const hostBtn = document.getElementById("crHostStartBtn");
      if (hostBtn) {
        hostBtn.disabled = true;
        hostBtn.innerText = "🚀 Starting...";
      }
      const realRoster = players.map((p, idx) => ({
        slot: p.role || `p${idx + 1}`,
        uid: p.uid,
        deviceId: p.deviceId || "",
        name: p.name || `Player ${idx + 1}`,
        isAI: false
      }));
      const seatsObj = {};
      realRoster.forEach(s => { if (s && s.slot && s.uid) seatsObj[s.slot] = s.uid; });
      await update(ref(db, `game_rooms/${activeCustomRoomId}`), {
        seats: seatsObj,
        roster: realRoster,
        humanCount: realRoster.length,
        aiCount: 0,
        status: "matched"
      }).catch(() => {});
    };



    window.changeCustomRoomLobbyCategory = function(cat) {
      crLobbyCategory = cat || "all";
      if (!activeCustomRoomData) return;
      const maxP = Math.max(2, Math.min(4, Number(activeCustomRoomData.maxPlayers) || 2));
      populateCustomRoomGameSelect("crLobbyGameSelect", maxP, crLobbyCategory, activeCustomRoomData.gameId);
    };

    window.hostUpdateCustomRoomGame = async function() {
      if (!activeCustomRoomId || !activeCustomRoomData || activeCustomRoomData.hostUid !== currentUserUid) return;
      const sel = document.getElementById("crLobbyGameSelect");
      const gid = sel ? sel.value : "";
      const g = allLiveGames.find(x => x.id === gid);
      if (!g) return;
      await update(ref(db, `game_rooms/${activeCustomRoomId}`), {
        gameId: g.id,
        gameTitle: g.title,
        gameCategory: g.category || "Arcade",
        gameOrientation: g.orientation || "auto",
        gameType: g.type || "builtin",
        gameUrl: g.url || "",
        gameCode: g.code || "",
        gameIconData: g.iconData || "",
        gameAuthor: g.author || "GameWise"
      }).catch(() => {});
      showToast(`🎮 Room game changed to ${g.title}!`);
    };

    window.copyCustomRoomInvite = function() {
      if (!activeCustomRoomId) return;
      const gTitle = (activeCustomRoomData && activeCustomRoomData.gameTitle) || "Multiplayer Game";
      const txt = `Room: ${gTitle} • Code: ${activeCustomRoomId}`;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => showToast("📋 Room Name & Code copied!")).catch(() => showToast(`Code: ${activeCustomRoomId}`));
      } else {
        showToast(`Code: ${activeCustomRoomId}`);
      }
    };

    let crMultiSentUids = new Set();

    window.toggleCustomRoomFriendPicker = function() {
      if (!activeCustomRoomId) return;
      crMultiSentUids = new Set();
      const s = document.getElementById("crMultiSendSearch");
      if (s) s.value = "";
      const sub = document.getElementById("crMultiSendSub");
      const gTitle = (activeCustomRoomData && activeCustomRoomData.gameTitle) || "Custom Room";
      if (sub) sub.innerText = `${gTitle} • Code: ${activeCustomRoomId} • Multi-Send`;
      window.renderCustomRoomMultiSendList();
      const m = document.getElementById("crMultiSendModal");
      if (m) m.classList.remove("hidden");
    };

    window.closeCustomRoomMultiSendModal = function() {
      const m = document.getElementById("crMultiSendModal");
      if (m) m.classList.add("hidden");
    };

    window.renderCustomRoomMultiSendList = function() {
      const listEl = document.getElementById("crMultiSendList");
      if (!listEl) return;
      const qEl = document.getElementById("crMultiSendSearch");
      const q = qEl ? qEl.value.trim().toLowerCase() : "";

      const onlineMap = new Map();
      (gwLatestOnlinePlayersList || []).forEach(p => {
        if (p && p.uid && p.uid !== currentUserUid) {
          onlineMap.set(p.uid, p);
        }
      });

      const friendsArr = Object.values(myFriendsMap || {});
      const combined = [];
      const seen = new Set();

      // 1. Online Players (Friends + Strangers online now)
      onlineMap.forEach((p, uid) => {
        seen.add(uid);
        const f = myFriendsMap[uid] || {};
        combined.push({
          uid,
          name: p.name || f.name || "Player",
          avatarUrl: sanitizeSafeAvatarUrl(p.avatarUrl || f.avatarUrl || ""),
          chatId: f.chatId || "",
          isFriend: Boolean(myFriendsMap[uid]),
          isOnline: true
        });
      });

      // 2. Offline Friends
      friendsArr.forEach(f => {
        if (!f || !f.uid || f.uid === currentUserUid || seen.has(f.uid)) return;
        seen.add(f.uid);
        combined.push({
          uid: f.uid,
          name: f.name || "Friend",
          avatarUrl: sanitizeSafeAvatarUrl(f.avatarUrl || ""),
          chatId: f.chatId || "",
          isFriend: true,
          isOnline: false
        });
      });

      const filtered = q
        ? combined.filter(x => String(x.name || "").toLowerCase().includes(q))
        : combined;

      if (!filtered.length) {
        listEl.innerHTML = `<p class="text-xs text-slate-400 text-center py-8">No online or offline players found.</p>`;
        return;
      }

      const onlineItems = filtered.filter(x => x.isOnline);
      const offlineItems = filtered.filter(x => !x.isOnline);

      function renderRow(u) {
        const sent = crMultiSentUids.has(u.uid);
        const init = escapeHTML((String(u.name || "P").trim().charAt(0) || "P").toUpperCase());
        return `
          <div class="flex items-center justify-between gap-2.5 bg-slate-900/90 border border-slate-800 rounded-2xl px-3 py-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="relative shrink-0">
                <div class="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 text-white text-xs font-black flex items-center justify-center overflow-hidden">
                  ${u.avatarUrl ? `<img src="${escapeHTML(u.avatarUrl)}" alt="" class="w-full h-full object-cover" />` : init}
                </div>
                <span class="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-slate-900 ${u.isOnline ? 'bg-emerald-400' : 'bg-slate-500'}"></span>
              </div>
              <div class="min-w-0">
                <p class="text-xs font-extrabold text-white truncate">${escapeHTML(u.name)}</p>
                <p class="text-[10px] ${u.isOnline ? 'text-emerald-400' : 'text-slate-400'}">${u.isOnline ? (u.isFriend ? '🟢 Online • Friend' : '🟢 Online Player') : '⚫ Offline • Friend'}</p>
              </div>
            </div>
            <button type="button" id="crSendBtn_${escapeHTML(u.uid)}" onclick="sendCustomRoomInviteToPlayer('${escapeHTML(u.uid)}', '${escapeHTML(u.name)}', '${escapeHTML(u.chatId)}', ${u.isFriend ? 'true' : 'false'})" class="${sent ? 'bg-emerald-600/25 border border-emerald-500/40 text-emerald-300' : 'bg-indigo-600 hover:bg-indigo-500 text-white'} text-[11px] font-extrabold px-3 py-1.5 rounded-xl cursor-pointer shrink-0">
              ${sent ? '✓ Sent' : 'Send'}
            </button>
          </div>
        `;
      }

      let out = "";
      if (onlineItems.length) {
        out += `<p class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-400 px-1 pt-1">🟢 Online Players (${onlineItems.length})</p>`;
        out += onlineItems.map(renderRow).join("");
      }
      if (offlineItems.length) {
        out += `<p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 px-1 pt-2">⚫ Offline Friends (${offlineItems.length})</p>`;
        out += offlineItems.map(renderRow).join("");
      }
      listEl.innerHTML = out;
    };

    window.sendCustomRoomInviteToPlayer = async function(targetUid, targetName, chatId, isFriendFlag) {
      if (!activeCustomRoomId || !targetUid || !currentUserUid) return;
      crMultiSentUids.add(targetUid);
      const btn = document.getElementById(`crSendBtn_${targetUid}`);
      if (btn) {
        btn.innerText = "✓ Sent";
        btn.className = "bg-emerald-600/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-extrabold px-3 py-1.5 rounded-xl cursor-pointer shrink-0";
      }
      const gTitle = (activeCustomRoomData && activeCustomRoomData.gameTitle) || "Multiplayer Game";
      const maxP = (activeCustomRoomData && activeCustomRoomData.maxPlayers) || 2;
      const gId = (activeCustomRoomData && activeCustomRoomData.gameId) || "";
      const msgText = `🏠 ${gTitle} (${maxP}P) • Code: ${activeCustomRoomId}`;

      if (isFriendFlag || myFriendsMap[targetUid]) {
        const cid = chatId || [currentUserUid, targetUid].sort().join("_");
        push(ref(db, `private_chats/${cid}`), {
          senderUid: currentUserUid,
          senderName: playerName,
          text: msgText,
          customRoomCode: activeCustomRoomId,
          customRoomGame: gTitle,
          ts: Date.now()
        }).catch(() => {});
      } else {
        // Online non-friend: send direct room challenge/invite popup
        set(ref(db, `game_challenges/${targetUid}/${currentUserUid}`), {
          fromUid: currentUserUid,
          fromName: playerName,
          gameId: gId,
          gameTitle: `${gTitle} (Custom ${maxP}P)`,
          roomCode: activeCustomRoomId,
          isCustomRoom: true,
          ts: Date.now(),
          expiresAt: Date.now() + 90000
        }).catch(() => {});
      }
    };

    window.leaveCustomRoomLobby = function(silent = false) {
      const code = activeCustomRoomId;
      if (activeCustomRoomRef) { off(activeCustomRoomRef); activeCustomRoomRef = null; }
      const modal = document.getElementById("customRoomLobbyModal");
      if (modal) modal.classList.add("hidden");
      if (!silent && code && currentUserUid) {
        if (activeCustomRoomData && activeCustomRoomData.hostUid === currentUserUid && activeCustomRoomData.status === "waiting") {
          remove(ref(db, `game_rooms/${code}`)).catch(() => {});
        } else {
          remove(ref(db, `game_rooms/${code}/players/${currentUserUid}`)).catch(() => {});
        }
      }
      activeCustomRoomId = "";
      activeCustomRoomData = null;
    };

    // Deep-link handler: ?croom=CRXXXX auto-joins when user taps shared link
    (function checkCustomRoomDeepLink() {
      try {
        const params = new URLSearchParams(window.location.search || "");
        const cr = (params.get("croom") || "").trim().toUpperCase();
        if (!cr) return;
        let attempts = 0;
        const t = setInterval(() => {
          attempts++;
          if (currentUserUid && allLiveGames.length) {
            clearInterval(t);
            window.joinCustomRoomByCode(cr);
          } else if (attempts > 30) {
            clearInterval(t);
          }
        }, 400);
      } catch (e) {}
    })();

    window.openRoomCodeModal = function() {
      if (!allLiveGames.length) return;
      document.getElementById("roomCodeModal").classList.remove("hidden");
    };

    window.createPrivateRoom = function() {
      const gid = document.getElementById("roomGameSelect").value;
      activeGameObj = allLiveGames.find(g => g.id === gid) || allLiveGames[0];
      document.getElementById("roomCodeModal").classList.add("hidden");
      const code = String(Math.floor(1000 + Math.random() * 9000));
      setupRoomHost(`GW_${code}`, true);
    };

    function resolveGameObjectFromRoomData(rData, fallbackId = "") {
      const targetId = (rData && rData.gameId) || fallbackId;
      const found = allLiveGames.find(g => g.id === targetId);
      if (found) return found;
      if (rData && rData.gameTitle) {
        return {
          id: targetId || "custom_room_game",
          title: String(rData.gameTitle),
          category: String(rData.gameCategory || "Multiplayer"),
          orientation: String(rData.gameOrientation || "auto"),
          maxPlayers: Number(rData.gameMaxPlayers) || 2,
          author: String(rData.gameAuthor || "GameWise"),
          type: rData.gameType || ((rData.gameUrl || rData.gameCode) ? "custom" : "builtin"),
          url: String(rData.gameUrl || ""),
          code: String(rData.gameCode || ""),
          iconData: String(rData.gameIconData || ""),
          color: "from-fuchsia-600 to-purple-700",
          icon: "🕹️"
        };
      }
      return allLiveGames[0] || null;
    }

    window.joinPrivateRoom = async function() {
      const myUid = (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      if (!myUid) {
        showToast("⏳ Connecting to server... Try again in 2 seconds.");
        return;
      }
      currentUserUid = myUid;
      const rawCode = document.getElementById("joinCodeInput").value.replace(/[^0-9A-Za-z]/g, "").trim().toUpperCase();
      if (rawCode.length < 4) {
        showToast("⚠️ Enter 4-digit Room Code!");
        return;
      }
      const roomId = `GW_${rawCode}`;
      const roomSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
      if (!roomSnap || !roomSnap.exists()) {
        showToast("❌ Room not found! Check code or ask host to create again.");
        return;
      }
      const rData = roomSnap.val();
      if (rData.player1Uid === currentUserUid) {
        showToast("⚠️ You are already the host of this room!");
        return;
      }
      activeGameObj = resolveGameObjectFromRoomData(rData);
      document.getElementById("activeGameTitle").innerText = activeGameObj.title;
      document.getElementById("roomCodeModal").classList.add("hidden");
      await joinExistingRoom(roomId, rData.player1Uid, rData.player1, rData);
    };


    // ==================== DYNAMIC 2P / 3P / 4P HIDDEN SERVER SHARD & AUTO-SPILLOVER HUB ====================
    let activeShardRef = null;
    function getGameCapacity(gameObj) {
      return GameWiseMasterAI.classifyPlayerCapacity(gameObj);
    }

    function getOrCreateHiddenRoomId() {
      return "GW_" + Math.floor(1000 + Math.random() * 9000);
    }

    async function claimHiddenFourPlayerShard(game) {
      const capLimit = getGameCapacity(game);
      const now = Date.now();
      // v66 FIX: shard keys are shard_1..shard_N, and `limitToLast(12)` orders keys
      // LEXICOGRAPHICALLY (shard_10 < shard_2 < shard_9). As soon as 10+ shards existed the
      // newest shard fell outside that window, so a second searching player could not see the
      // first player's shard and both created their own room — Random Match never paired.
      // Read the shard list and sort numerically instead.
      const shardsRootRef = ref(db, `game_shards/${game.id}`);
      let snap = null;
      try {
        snap = await Promise.race([
          get(shardsRootRef),
          new Promise((resolve) => setTimeout(() => resolve(null), 2200))
        ]);
      } catch (e) {
        snap = null;
      }

      let candidateShards = [];
      let maxShardIndex = 0;

      if (snap && snap.exists()) {
        snap.forEach(child => {
          const val = child.val();
          if (val && typeof val === "object") {
            const match = /^shard_(\d+)$/.exec(child.key);
            const idx = match ? Number(match[1]) : 1;
            if (idx > maxShardIndex) maxShardIndex = idx;
            candidateShards.push({ key: child.key, idx, val });
          }
        });
        candidateShards.sort((a, b) => a.idx - b.idx);
      }

      // v66: shards used to pile up forever (only their player slots were pruned), which is what
      // made the old limited scan miss live shards. Drop shards nobody touched for 5+ minutes.
      // v101: 5 minute purane dead shards join hone ki koshish karte the aur unka room
      // exist nahi karta tha — is se players alag-alag naye room host kar lete the.
      // Ab 45s se zyada purana, bina zinda player wala shard turant hatao.
      const shardStaleCutoff = Date.now() - 45000;
      const staleShardKeys = candidateShards.filter((entry) => {
        const pl = entry.val && entry.val.players && typeof entry.val.players === "object" ? Object.values(entry.val.players) : [];
        const hasAlivePlayer = pl.some((p) => p && (Date.now() - (Number(p.ts) || 0) < 30000));
        return !hasAlivePlayer && (Number(entry.val && entry.val.updatedAt) || 0) < shardStaleCutoff;
      }).slice(0, 6).map((entry) => entry.key);
      if (staleShardKeys.length) {
        candidateShards = candidateShards.filter((entry) => !staleShardKeys.includes(entry.key));
        staleShardKeys.forEach((key) => { remove(ref(db, `game_shards/${game.id}/${key}`)).catch(() => {}); });
      }

      // v101: shard creation ab ATOMIC hai. Pehle `set()` har client shard_1 par likh deta tha,
      // is liye 8 simultaneous players 8 alag rooms bana lete the (koi kisi se nahi milta tha).
      // Ab: join transaction -> agar koi shard khaali/full hai to naya shard CAS se banao;
      // race haarne par fresh shard list padho aur us naye shard me join karo.
      const readLiveShards = async () => {
        let s2 = null;
        try {
          s2 = await Promise.race([
            get(shardsRootRef),
            new Promise((resolve) => setTimeout(() => resolve(null), 2200))
          ]);
        } catch (e) { s2 = null; }
        const list = [];
        let maxIdx = 0;
        if (s2 && s2.exists()) {
          s2.forEach(child => {
            const val = child.val();
            if (val && typeof val === "object") {
              const m = /^shard_(\d+)$/.exec(child.key);
              const idx = m ? Number(m[1]) : 1;
              if (idx > maxIdx) maxIdx = idx;
              list.push({ key: child.key, idx, val });
            }
          });
          list.sort((a, b) => a.idx - b.idx);
        }
        return { candidateShards: list, maxShardIndex: maxIdx };
      };

      const tryJoinShard = async (entry) => {
        let roomToJoin = "";
        let hostUid = "";
        let hostName = "";
        let joinedSuccessfully = false;
        try {
          await runTransaction(ref(db, `game_shards/${game.id}/${entry.key}`), (curr) => {
            if (!curr || typeof curr !== "object" || !curr.roomId) return curr;
            const playersObj = curr.players && typeof curr.players === "object" ? { ...curr.players } : {};
            // Prune stale disconnected players (> 25s)
            Object.keys(playersObj).forEach(k => {
              if (!playersObj[k] || (Date.now() - (Number(playersObj[k].ts) || 0) >= 25000)) {
                delete playersObj[k];
              }
            });
            const activeCount = Object.keys(playersObj).length;
            if (activeCount === 0 || activeCount >= capLimit || playersObj[currentUserUid]) {
              return curr;
            }
            playersObj[currentUserUid] = {
              uid: currentUserUid,
              name: playerName,
              slot: activeCount + 1,
              ts: Date.now()
            };
            joinedSuccessfully = true;
            roomToJoin = curr.roomId;
            hostUid = curr.hostUid || "";
            hostName = curr.hostName || "Player";
            return {
              ...curr,
              players: playersObj,
              playerCount: Object.keys(playersObj).length,
              status: Object.keys(playersObj).length >= capLimit ? "full" : "open",
              updatedAt: Date.now()
            };
          });
        } catch (err) {
          joinedSuccessfully = false;
        }
        if (joinedSuccessfully && roomToJoin) {
          const slotRef = ref(db, `game_shards/${game.id}/${entry.key}/players/${currentUserUid}`);
          activeShardRef = slotRef;
          onDisconnect(slotRef).remove().catch(() => {});
          return { joinedExisting: true, roomId: roomToJoin, hostUid, hostName, shardKey: entry.key };
        }
        return null;
      };

      let shardState = { candidateShards, maxShardIndex };
      for (let attempt = 0; attempt < 6; attempt++) {
        for (const entry of shardState.candidateShards) {
          if (!entry.val || !entry.val.roomId) continue;
          const joined = await tryJoinShard(entry);
          if (joined) return joined;
        }

        // Auto-spillover: create next hidden shard only if it does not already exist.
        const nextShardKey = `shard_${shardState.maxShardIndex + 1}`;
        const newRoomId = getOrCreateHiddenRoomId();
        const newShardRef = ref(db, `game_shards/${game.id}/${nextShardKey}`);
        const hostSlotRef = ref(db, `game_shards/${game.id}/${nextShardKey}/players/${currentUserUid}`);
        const shardData = {
          gameId: game.id,
          gameTitle: game.title || "GameWise Match",
          gameCategory: game.category || "Arcade",
          gameOrientation: game.orientation || "auto",
          gameType: game.type || "builtin",
          gameUrl: game.url || "",
          gameCode: game.code || "",
          gameIconData: game.iconData || "",
          gameAuthor: game.author || "GameWise",
          roomId: newRoomId,
          hostUid: currentUserUid,
          hostName: playerName,
          maxPlayers: capLimit,
          playerCount: 1,
          status: "open",
          players: {
            [currentUserUid]: {
              uid: currentUserUid,
              name: playerName,
              slot: 1,
              ts: Date.now()
            }
          },
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        let created = false;
        try {
          const res = await runTransaction(newShardRef, (curr) => {
            if (curr && typeof curr === "object" && curr.roomId) return; // abort: koi aur pehle bana chuka hai
            created = true;
            return shardData;
          });
          created = Boolean(res && res.committed && created);
        } catch (e) {
          created = false;
        }
        if (created) {
          activeShardRef = hostSlotRef;
          onDisconnect(hostSlotRef).remove().catch(() => {});
          return { joinedExisting: false, roomId: newRoomId, hostUid: currentUserUid, hostName: playerName, shardKey: nextShardKey };
        }
        // Race haar gaye: naya shard ab exist karta hai, fresh list padho aur join karo.
        shardState = await readLiveShards();
      }

      // Last resort: apna room host karo (network ne shard reads block kiye).
      return { joinedExisting: false, roomId: getOrCreateHiddenRoomId(), hostUid: currentUserUid, hostName: playerName, shardKey: `shard_${shardState.maxShardIndex + 1}` };
    }

    let matchmakingEpoch = 0;
    window.startMatchmaking = async function(gameId) {
      if (!currentUserUid) {
        showToast("⏳ Connecting to server... Try again in 2 seconds.");
        return;
      }
      let targetGame = allLiveGames.find(g => g.id === gameId) || allLiveGames[0];
      if (!targetGame) {
        showToast("⚠️ No active games available right now.");
        return;
      }

      // Non-blocking cancellation epoch: supersedes any prior in-flight tap so 10,000 rapid taps NEVER freeze!
      const myEpoch = ++matchmakingEpoch;
      clearTimeout(matchTimeout);
      clearInterval(countdownInterval);
      gwClearAiFallback();
      gwLobbyHumansCache = [];
      if (activeRoomWatchRef) { off(activeRoomWatchRef); activeRoomWatchRef = null; }
      if (activeLobbyPlayersWatchRef) { off(activeLobbyPlayersWatchRef); activeLobbyPlayersWatchRef = null; }
      if (activeShardRef) {
        remove(activeShardRef).catch(() => {});
        activeShardRef = null;
      }

      activeGameObj = targetGame;
      const exactCap = getGameCapacity(activeGameObj);

      // 0ms INSTANT VISUAL RESPONSE: Wipe any previous match arena/iframe BEFORE showing modal (prevents old board flash!)
      const prevArena = document.getElementById("arenaContainer");
      if (prevArena) { prevArena.classList.add("hidden"); }
      const prevStage = document.getElementById("gameStage");
      if (prevStage) { prevStage.innerHTML = ""; }
      const prevCustomFrame = document.getElementById("customPlayFrame");
      if (prevCustomFrame) { prevCustomFrame.removeAttribute("srcdoc"); prevCustomFrame.removeAttribute("src"); }
      const modalEl = document.getElementById("gameModal");
      modalEl.classList.remove("hidden");
      document.getElementById("activeGameTitle").innerText = activeGameObj.title;
      document.getElementById("matchResultOverlay").classList.add("hidden");

      // Track play count asynchronously in background
      if (activeGameObj.id) {
        runTransaction(ref(db, `game_plays/${activeGameObj.id}`), (curr) => (Number(curr) || 0) + 1).catch(() => {});
      }

      // Show instant matchmaking overlay at 0ms while code/shard connects
      document.getElementById("matchmakingOverlay").classList.remove("hidden");
      document.getElementById("arenaContainer").classList.add("hidden");
      document.getElementById("matchStatusText").innerText = "Connecting Zero-Lag Match...";
      document.getElementById("opponentBadge").innerText = exactCap === 1 ? "Launching Solo..." : `Connecting (1/${exactCap})...`;
      document.getElementById("waitCountdownText").innerText = exactCap === 1 ? "Starting game..." : "Finding players...";
      document.getElementById("waitRoomCodeDisplay").innerText = "Preparing room...";
      renderLobbyWaitingRoster([{ uid: currentUserUid, deviceId, name: playerName, role: "p1", isAI: false }], exactCap);

      // On-demand single-game code fetch if tapped from 0ms localStorage cache before full sync finished
      if (activeGameObj.type === "custom" && !activeGameObj.url && !activeGameObj.code) {
        try {
          const singleSnap = await get(ref(db, `approved_games/${activeGameObj.id}`));
          if (myEpoch !== matchmakingEpoch || modalEl.classList.contains("hidden")) return;
          if (singleSnap && singleSnap.exists()) {
            activeGameObj = { id: activeGameObj.id, ...singleSnap.val(), type: "custom", color: activeGameObj.color || "from-fuchsia-600 to-purple-700", icon: "🕹️" };
          }
        } catch (e) {}
      }

      if (myEpoch !== matchmakingEpoch || modalEl.classList.contains("hidden")) return;

      // 1-Player Solo Game: launch IMMEDIATELY with 0 bots & 0 matchmaking wait!
      if (exactCap === 1) {
        myRole = "p1";
        isBotMatch = false;
        GameWiseMasterAI.buildHybridRoster(
          [{ uid: currentUserUid || deviceId, deviceId, name: playerName, role: "p1", isAI: false }],
          1
        );
        enterGameRoom("SOLO_" + Math.random().toString(36).slice(2, 10), "", "Solo Mode", true);
        return;
      }

      let shardResult = await claimHiddenFourPlayerShard(activeGameObj);
      for (let joinTry = 0; joinTry < 3; joinTry++) {
        if (myEpoch !== matchmakingEpoch || modalEl.classList.contains("hidden")) {
          // User cancelled or tapped a newer game while connecting: clean up stale shard slot immediately
          if (activeShardRef) {
            remove(activeShardRef).catch(() => {});
            activeShardRef = null;
          }
          return;
        }
        if (!shardResult.joinedExisting || !shardResult.roomId) break;
        const joined = await joinExistingRoom(shardResult.roomId, shardResult.hostUid, shardResult.hostName);
        if (myEpoch !== matchmakingEpoch || modalEl.classList.contains("hidden")) return;
        if (joined) return;
        // v101: host ka room node likhne me thoda waqt lag sakta hai. Pehle hum apna
        // naya room host kar dete the aur shard me slot bhi pakda rehta tha — is liye
        // ek hi match me do rooms ban jate the. Ab slot release karke dobara claim karo.
        if (activeShardRef) {
          await remove(activeShardRef).catch(() => {});
          activeShardRef = null;
        }
        await new Promise((resolve) => setTimeout(resolve, 500 + joinTry * 400));
        shardResult = await claimHiddenFourPlayerShard(activeGameObj);
      }
      if (myEpoch !== matchmakingEpoch || modalEl.classList.contains("hidden")) return;
      if (shardResult.joinedExisting && activeShardRef) {
        await remove(activeShardRef).catch(() => {});
        activeShardRef = null;
      }
      const ownRoomId = (!shardResult.joinedExisting && shardResult.roomId) ? shardResult.roomId : getOrCreateHiddenRoomId();
      await setupRoomHost(ownRoomId, false);
    };

    let activeLobbyPlayersWatchRef = null;
    function renderLobbyWaitingRoster(realPlayersList, capLimit) {
      const box = document.getElementById("waitLobbyRosterBox");
      const btn = document.getElementById("waitStartWithAiBtn");
      // v77: AI fallback is back — start with our own Master AI right away instead of waiting.
      if (btn) {
        btn.classList.remove("hidden");
        btn.disabled = false;
        btn.innerText = "🤖 Play vs AI now";
      }
      if (!box) return;
      const humans = (realPlayersList || []).filter(p => p && p.uid && !p.isAI);
      if (capLimit <= 2) {
        box.classList.add("hidden");
        return;
      }
      box.classList.remove("hidden");
      const rows = [];
      for (let i = 0; i < capLimit; i++) {
        const h = humans[i];
        if (h) {
          rows.push(`<div class="flex items-center justify-between text-[11px] bg-emerald-500/15 border border-emerald-500/30 rounded-lg px-2.5 py-1"><span class="font-bold text-emerald-300">P${i + 1}: ${escapeHTML(h.name || "Player")}</span><span class="text-[10px] text-emerald-400 font-extrabold">REAL</span></div>`);
        } else {
          rows.push(`<div class="flex items-center justify-between text-[11px] bg-slate-800/80 border border-slate-700/80 rounded-lg px-2.5 py-1"><span class="font-semibold text-slate-300">P${i + 1}: Waiting for real player...</span><span class="text-[10px] text-slate-400 font-bold">OPEN</span></div>`);
        }
      }
      box.innerHTML = `
        <div class="flex items-center justify-between text-[10px] font-extrabold text-sky-300 mb-1">
          <span>👥 ${humans.length} / ${capLimit} Real Players</span>
          <span>${humans.length >= capLimit ? "Full Real Squad!" : "AI fills empty seats"}</span>
        </div>
        ${rows.join("")}
      `;
    }

    // ==================== v77 AI FALLBACK: REAL PLAYERS FIRST, MASTER AI NEXT ====================
    // Rule: har match pehle asli players dhoondta hai. Sirf jab seat khaali reh jaye
    // (ya player khud "Play vs AI now" dabaye) tab apna AI us seat par baithta hai.
    function gwSetLobbyStatus(text) {
      const el = document.getElementById("waitCountdownText");
      if (el) el.innerText = text;
    }

    function gwClearAiFallback() {
      if (gwAiFallbackTimer) { clearTimeout(gwAiFallbackTimer); gwAiFallbackTimer = null; }
      if (gwAiFallbackTick) { clearInterval(gwAiFallbackTick); gwAiFallbackTick = null; }
      gwAiFallbackDeadline = 0;
      const hint = document.getElementById("waitAiFallbackHint");
      if (hint) hint.innerText = "";
    }

    // Countdown + auto handoff. Only runs while the matchmaking overlay is actually on screen.
    function gwArmAiFallback(opts) {
      const options = opts || {};
      gwClearAiFallback();
      const waitMs = Math.max(5000, Number(options.waitMs) || GW_AI_SEARCH_MS);
      const label = options.label || "Searching for a real opponent";
      gwAiFallbackDeadline = Date.now() + waitMs;
      const tick = () => {
        const modalHidden = document.getElementById("gameModal").classList.contains("hidden");
        const arenaOpen = !document.getElementById("arenaContainer").classList.contains("hidden");
        if (modalHidden || arenaOpen) { gwClearAiFallback(); return; }
        const left = Math.max(0, Math.ceil((gwAiFallbackDeadline - Date.now()) / 1000));
        gwSetLobbyStatus(left > 0
          ? `${label} — AI opponent in ${left}s`
          : "No real player found — starting your AI match...");
        const hint = document.getElementById("waitAiFallbackHint");
        if (hint) hint.innerText = left > 0 ? `🤖 AI joins in ${left}s` : "🤖 AI joining...";
      };
      tick();
      gwAiFallbackTick = setInterval(tick, 500);
      gwAiFallbackTimer = setTimeout(() => {
        gwClearAiFallback();
        window.playWithSmartBotNow({ auto: true });
      }, waitMs);
    }

    // ==================== v62.1 MATCH REFEREE: ATOMIC SEATS + TURN CAS ====================
    // Har match ke liye:
    //  1. seat claim ek Firebase transaction se hota hai (do players ek hi seat nahi le sakte)
    //  2. turn advance compare-and-swap transaction se hota hai (turn skip / double advance nahi)
    //  3. GameWiseArbiter referee dekhta hai ki turn atka to nahi (lost advance / dead holder)
    let gwTurnStateCache = null;
    let gwLastMoveInfo = null;
    let gwLastTurnBlockedToastAt = 0;
    let gwRefereeArmed = false;
    let gwEnteredRoomId = "";
    let gwLaunchToken = 0;
    const gwPresenceSeen = {};
    const GW_SLOT_RE = /^p[1-4]$/;

    function gwSlotOfState(st) {
      if (!st || typeof st !== "object") return "";
      const a = String(st.turnRole || "");
      if (GW_SLOT_RE.test(a)) return a;
      const b = String(st.turn || "");
      return GW_SLOT_RE.test(b) ? b : "";
    }

    function gwSeatOrder() {
      const roster = (GameWiseMasterAI.activeRoster || [])
        .map(r => String(r.slot || r.role || ""))
        .filter(s => GW_SLOT_RE.test(s));
      const uniq = [...new Set(roster)].sort();
      if (uniq.length >= 2) return uniq;
      const cap = Math.max(1, Math.min(4, getGameCapacity(activeGameObj) || 2));
      return Array.from({ length: cap }, (_, i) => `p${i + 1}`);
    }

    function gwNextSeat(from) {
      const order = gwSeatOrder();
      const idx = order.indexOf(String(from || ""));
      return order[((idx === -1 ? 0 : idx) + 1) % order.length] || "p2";
    }

    // Seat gate + device/uid identity. Pehle sirf "activeSlot === myRole" bhi kaafi
    // tha, is liye duplicate seat par dono clients ko apna turn lagta tha.
    function gwIsMyTurn(st, activeSlot) {
      const slot = GW_SLOT_RE.test(String(activeSlot || "")) ? String(activeSlot) : gwSlotOfState(st);
      if (!slot || slot !== myRole) return false;
      const dev = st && st.turnDeviceId ? String(st.turnDeviceId) : "";
      if (dev && deviceId) return dev === deviceId;
      const uid = st && st.turnUid ? String(st.turnUid) : "";
      if (uid && currentUserUid) return uid === currentUserUid;
      return true;
    }

    function gwSlotAlive(slot) {
      const seat = (GameWiseMasterAI.activeRoster || []).find(r => String(r.slot || r.role) === String(slot));
      if (!seat || seat.isAI) return true; // AI seat host client chalata hai
      const uid = String(seat.uid || "");
      if (!uid || uid === currentUserUid) return true;
      const seen = Number(gwPresenceSeen[uid]) || 0;
      if (!seen) return true; // abhi presence nahi mili -> maan lo zinda hai
      return (Date.now() - seen) < 90000;
    }

    function gwDetachReferee() {
      gwRefereeArmed = false;
      gwTurnStateCache = null;
      gwLastMoveInfo = null;
      if (window.GameWiseArbiter && typeof window.GameWiseArbiter.detach === "function") {
        try { window.GameWiseArbiter.detach(); } catch (e) {}
      }
    }

    function gwAttachReferee() {
      if (!window.GameWiseArbiter || !currentRoomId || isBotMatch) {
        gwDetachReferee();
        return;
      }
      const info = window.GameWiseArbiter.classify(activeGameObj || {});
      if (info.mode !== "turn") {
        gwDetachReferee();
        return;
      }
      window.GameWiseArbiter.attach({
        roomId: currentRoomId,
        gameId: (activeGameObj && activeGameObj.id) || "",
        game: activeGameObj,
        capacity: getGameCapacity(activeGameObj) || info.capacity,
        myRole: myRole,
        myUid: currentUserUid,
        myDeviceId: deviceId,
        getState: () => gwTurnStateCache,
        getLastMove: () => gwLastMoveInfo,
        getSeatOrder: gwSeatOrder,
        isPlayerAlive: gwSlotAlive,
        repairTurn: (ctx) => gwAdvanceTurn(ctx),
        showToast: (msg) => { try { showToast(msg); } catch (e) {} }
      });
    }

    // Atomic seat claim. Returns { slot, full, error }.
    async function gwClaimSeat(roomId, entry, capLimit, hostUid) {
      const cap = Math.max(2, Math.min(4, Number(capLimit) || 2));
      let error = null;
      let res = null;
      try {
        res = await runTransaction(ref(db, `game_rooms/${roomId}/seats`), (cur) => {
          const seats = (cur && typeof cur === "object") ? Object.assign({}, cur) : {};
          if (!Object.keys(seats).length) seats.p1 = hostUid || "host";
          for (let i = 1; i <= cap; i++) {
            if (seats[`p${i}`] === entry.uid) return seats; // already mine
          }
          for (let i = 1; i <= cap; i++) {
            const slot = `p${i}`;
            if (!seats[slot]) {
              seats[slot] = entry.uid;
              return seats;
            }
          }
          return undefined; // room full -> abort
        });
      } catch (e) {
        error = e || new Error("seat-claim-failed");
      }
      const seatsVal = (res && res.snapshot && res.snapshot.exists()) ? res.snapshot.val() : null;
      if (seatsVal && typeof seatsVal === "object") {
        for (let i = 1; i <= cap; i++) {
          if (seatsVal[`p${i}`] === entry.uid) return { slot: `p${i}`, full: false, error: null };
        }
      }
      return { slot: "", full: !error, error: error };
    }

    // Compare-and-swap turn advance / repair. Sirf wahi client jeetta hai jiska
    // expectedSeq state se match kare — is liye double advance aur turn skip nahi.
    async function gwAdvanceTurn(opts) {
      const o = opts || {};
      if (!currentGameStateRef) return false;
      const order = gwSeatOrder();
      const from = GW_SLOT_RE.test(String(o.from || "")) ? String(o.from) : "";
      const to = GW_SLOT_RE.test(String(o.next || "")) ? String(o.next) : gwNextSeat(from);
      const seat = (GameWiseMasterAI.activeRoster || []).find(r => String(r.slot || r.role) === to) || {};
      const applyTurn = (st) => {
        const baseSeq = Number(st.turnSeq) || 0;
        st.turn = to;
        st.turnRole = to;
        st.turnSeq = (Number.isFinite(o.expectedSeq) ? Number(o.expectedSeq) : baseSeq) + 1;
        st.turnIsAI = Boolean(seat.isAI);
        st.turnUid = seat.uid || "";
        st.turnDeviceId = seat.deviceId || "";
        st.turnHolderName = seat.name || (to === myRole ? playerName : (currentOpponentName || "Player"));
        st.turnUpdatedAt = Date.now();
        st.turnAdvancedBy = myRole;
        st.turnAdvanceReason = String(o.reason || "move");
        return st;
      };

      if (o.force) {
        // Last resort (3+ CAS fails): state khud hi inconsistent hai.
        const snap = await get(currentGameStateRef).catch(() => null);
        const st = (snap && snap.exists()) ? snap.val() : null;
        if (!st || st.finished === true || st.winner) return false;
        const patched = applyTurn(Object.assign({}, st));
        await update(currentGameStateRef, {
          turn: patched.turn,
          turnRole: patched.turnRole,
          turnSeq: patched.turnSeq,
          turnIsAI: patched.turnIsAI,
          turnUid: patched.turnUid,
          turnDeviceId: patched.turnDeviceId,
          turnHolderName: patched.turnHolderName,
          turnUpdatedAt: patched.turnUpdatedAt,
          turnAdvancedBy: patched.turnAdvancedBy,
          turnAdvanceReason: patched.turnAdvanceReason
        }).catch(() => {});
        return true;
      }

      const res = await runTransaction(currentGameStateRef, (st) => {
        if (!st || typeof st !== "object") return st;
        if (st.finished === true || st.winner) return undefined;
        const cur = gwSlotOfState(st);
        const seq = Number(st.turnSeq) || 0;
        if (Number.isFinite(o.expectedSeq) && seq !== Number(o.expectedSeq)) return undefined;
        if (from && cur && cur !== from) return undefined;
        return applyTurn(st);
      }).catch(() => null);
      return Boolean(res && res.committed);
    }

    // Chat: ek hi message id par retry (duplicate nahi), fail par saaf toast.
    function gwSendChatMessage(targetRef, payload, label) {
      let msgRef = null;
      const send = (attempt) => {
        try { if (!msgRef) msgRef = push(targetRef); } catch (e) { msgRef = null; }
        if (!msgRef) return;
        set(msgRef, payload).catch((err) => {
          if (attempt < 2) {
            setTimeout(() => send(attempt + 1), 900 * (attempt + 1));
            return;
          }
          console.warn("GameWise chat send failed", label || "", err && (err.code || err.message));
          try { showToast("Message not sent. Check your connection and try again."); } catch (e) {}
        });
      };
      send(0);
    }

    async function launchMatchedRoomWithRoster(roomId, roomData) {
      // v62.1: players-watcher aur status-watcher dono launch kar sakte the — double
      // enterGameRoom = duplicate state listeners = turn double-advance / freeze.
      const arenaOpen = document.getElementById("arenaContainer");
      if (gwEnteredRoomId === roomId && currentRoomId === roomId && arenaOpen && !arenaOpen.classList.contains("hidden")) {
        return;
      }
      gwClearAiFallback();
      gwEnteredRoomId = roomId;
      gwLaunchToken += 1;
      const myLaunchToken = gwLaunchToken;
      clearTimeout(matchTimeout);
      clearInterval(countdownInterval);
      if (activeRoomWatchRef) { off(activeRoomWatchRef); activeRoomWatchRef = null; }
      if (activeLobbyPlayersWatchRef) { off(activeLobbyPlayersWatchRef); activeLobbyPlayersWatchRef = null; }
      activeLobbyWaitRef = null;

      const capLimit = getGameCapacity(activeGameObj);
      const rosterArr = Array.isArray(roomData && roomData.roster) && roomData.roster.length
        ? roomData.roster
        : GameWiseMasterAI.buildHybridRoster(Object.values((roomData && roomData.players) || {}), capLimit).roster;
      const realSeatCount = rosterArr.filter(r => r && !r.isAI).length;
      const aiSeatCount = rosterArr.filter(r => r && r.isAI).length;
      // v77: a seat is "ready" when it holds a real player OR the Master AI fallback seat.
      if (realSeatCount < 1 || (realSeatCount + aiSeatCount) < capLimit) {
        gwEnteredRoomId = "";
        try { showToast(`Waiting for players (${realSeatCount + aiSeatCount}/${capLimit})...`); } catch (e) {}
        return;
      }
      GameWiseMasterAI.setActiveRoster(rosterArr);

      const mySeat = rosterArr.find(r => r.uid === currentUserUid || (r.deviceId && r.deviceId === deviceId));
      if (mySeat && mySeat.slot) myRole = mySeat.slot;

      const others = rosterArr.filter(r => r.slot !== myRole);
      const firstRealOpp = others.find(r => !r.isAI);
      const oppUid = (firstRealOpp && firstRealOpp.uid) || (others[0] && others[0].uid) || "";
      const oppName = rosterArr.length > 2
        ? GameWiseMasterAI.getRosterSummaryLabel()
        : ((others[0] && others[0].name) || "Player");
      if (myLaunchToken !== gwLaunchToken) return; // koi naya launch jeet gaya
      enterGameRoom(roomId, oppUid, oppName, false);
    }

    async function setupRoomHost(roomId, isPrivateCode) {
      myRole = "p1";
      isBotMatch = false;
      currentRoomId = roomId;
      const capLimit = getGameCapacity(activeGameObj);

      document.getElementById("gameModal").classList.remove("hidden");
      document.getElementById("matchmakingOverlay").classList.remove("hidden");
      document.getElementById("arenaContainer").classList.add("hidden");
      document.getElementById("activeGameTitle").innerText = activeGameObj.title;
      document.getElementById("matchStatusText").innerText = "Connecting Zero-Lag Match...";
      document.getElementById("opponentBadge").innerText = `Waiting (1/${capLimit})...`;
      document.getElementById("waitRoomCodeDisplay").innerText = `Room Code: ${roomId.replace("GW_", "")}`;

      const roomRef = ref(db, `game_rooms/${roomId}`);
      await set(roomRef, {
        gameId: activeGameObj.id,
        gameTitle: activeGameObj.title,
        gameCategory: activeGameObj.category || "Arcade",
        gameOrientation: activeGameObj.orientation || "auto",
        gameMaxPlayers: capLimit,
        gameType: activeGameObj.type || "builtin",
        gameUrl: activeGameObj.url || "",
        gameCode: activeGameObj.code || "",
        gameIconData: activeGameObj.iconData || "",
        gameAuthor: activeGameObj.author || "GameWise",
        player1Uid: currentUserUid,
        player1: playerName,
        player2Uid: "",
        player2: "",
        players: {
          [currentUserUid]: { uid: currentUserUid, deviceId: deviceId, name: playerName, role: "p1", isAI: false, ts: Date.now() }
        },
        status: "waiting",
        seats: { p1: currentUserUid },
        createdAt: Date.now(),
        state: {
          board: ["", "", "", "", "", "", "", "", ""],
          turn: "p1",
          turnRole: "p1",
          turnSeq: 1,
          turnUid: currentUserUid,
          turnDeviceId: deviceId,
          turnHolderName: playerName,
          turnUpdatedAt: Date.now(),
          winner: "",
          p1Score: 0,
          p2Score: 0,
          p3Score: 0,
          p4Score: 0
        }
      });
      onDisconnect(ref(db, `game_rooms/${roomId}/players/${currentUserUid}`)).remove().catch(() => {});

      gwLobbyHumansCache = [{ uid: currentUserUid, deviceId, name: playerName, role: "p1", isAI: false }];
      renderLobbyWaitingRoster(gwLobbyHumansCache, capLimit);

      // v77: asli players ko thoda head start, phir Master AI khaali seat le leta hai.
      // Private invite-code room me dost ko zyada waqt milta hai (30s), random match me 15s.
      clearInterval(countdownInterval);
      clearTimeout(matchTimeout);
      gwArmAiFallback({
        waitMs: isPrivateCode ? 30000 : GW_AI_SEARCH_MS,
        label: isPrivateCode
          ? "Waiting for your friend to join"
          : (capLimit > 2 ? `Searching for ${capLimit} real players` : "Searching for a real opponent")
      });

      // Live lobby player count watcher: starts the moment every seat holds a real player.
      let hostAutoLaunching = false;
      if (activeLobbyPlayersWatchRef) off(activeLobbyPlayersWatchRef);
      activeLobbyPlayersWatchRef = ref(db, `game_rooms/${roomId}/players`);
      onValue(activeLobbyPlayersWatchRef, async (pSnap) => {
        const list = [];
        if (pSnap && pSnap.exists()) {
          pSnap.forEach(c => {
            const v = c.val();
            if (v && v.uid && !v.isAI) list.push(v);
          });
        }
        gwLobbyHumansCache = list.slice();
        renderLobbyWaitingRoster(list, capLimit);
        document.getElementById("opponentBadge").innerText = `Waiting (${list.length}/${capLimit})...`;
        if (!gwAiFallbackDeadline) {
          document.getElementById("waitCountdownText").innerText = list.length >= capLimit
            ? "All real players ready — starting..."
            : (capLimit > 2
              ? `Searching for ${capLimit} real players (${list.length}/${capLimit})...`
              : "Searching for a real opponent...");
        }

        if (!hostAutoLaunching && list.length >= capLimit) {
          hostAutoLaunching = true;
          clearTimeout(matchTimeout);
          clearInterval(countdownInterval);
          const built = GameWiseMasterAI.buildHybridRoster(list, capLimit);
          await update(ref(db, `game_rooms/${roomId}`), {
            roster: built.roster,
            humanCount: built.humanCount,
            aiCount: 0,
            status: "matched"
          }).catch(() => {});
          const fullSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
          await launchMatchedRoomWithRoster(roomId, (fullSnap && fullSnap.exists()) ? fullSnap.val() : { players: list, roster: built.roster });
          return;
        }
      });

      const roomStatusRef = ref(db, `game_rooms/${roomId}/status`);
      activeRoomWatchRef = roomStatusRef;
      onValue(roomStatusRef, async (sSnap) => {
        if (sSnap.val() === "matched") {
          const fullSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
          const rData = (fullSnap && fullSnap.exists()) ? fullSnap.val() : {};
          await launchMatchedRoomWithRoster(roomId, rData);
        }
      });
    }

    async function joinExistingRoom(roomId, hostUid, hostName, preloadedRoomData = null) {
      isBotMatch = false;
      currentRoomId = roomId;

      let roomData = preloadedRoomData;
      if (!roomData) {
        // v101: shard create hone ke turant baad host ka room write thoda late aa sakta hai.
        // Pehle single read fail hone par joiner apna alag room host kar leta tha — is liye
        // ab 3 short retries hain, taaki simultaneous players ek hi room me milein.
        for (let attempt = 0; attempt < 7 && !roomData; attempt++) {
          const snap = await Promise.race([
            get(ref(db, `game_rooms/${roomId}`)).catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve("__timeout__"), 4500))
          ]);
          if (snap === "__timeout__") {
            if (attempt === 6) {
              showToast("Could not connect to the room. Try again.");
              return false;
            }
          } else if (snap && snap.exists()) {
            roomData = snap.val();
          }
          if (!roomData) await new Promise((resolve) => setTimeout(resolve, 350));
        }
        if (!roomData) {
          showToast("Could not connect to the room. Try again.");
          return false;
        }
      }
      if (!roomData || roomData.status === "closed") {
        showToast("This room has closed. Create a new one.");
        return false;
      }
      if (roomData) {
        activeGameObj = resolveGameObjectFromRoomData(roomData, activeGameObj && activeGameObj.id);
        if (!hostUid && roomData.player1Uid) hostUid = roomData.player1Uid;
        if ((!hostName || hostName === "Player") && roomData.player1) hostName = roomData.player1;
      }

      const myUid = (auth.currentUser && auth.currentUser.uid) || currentUserUid;
      if (myUid) currentUserUid = myUid;

      const capLimit = getGameCapacity(activeGameObj);
      const existingHumans = [];
      if (roomData && roomData.players && typeof roomData.players === "object") {
        Object.values(roomData.players).forEach(pl => {
          if (pl && pl.uid && !pl.isAI) existingHumans.push(pl);
        });
      }
      // Hard Exact-Capacity Guard: NEVER cram extra players beyond the game's required seat count!
      if (capLimit <= 1) return false;

      // v62.1: seat claim is now an atomic transaction. Pehle do joiners ek hi slot
      // (p2) le lete the -> dono ko "mera turn" lagta tha aur board diverge ho jata tha.
      const claimEntry = { uid: currentUserUid, deviceId, name: playerName, isAI: false };
      const claim = await gwClaimSeat(roomId, claimEntry, capLimit, (roomData && roomData.player1Uid) || hostUid || "");
      let assignedRole = claim && claim.slot ? claim.slot : "";
      if (!assignedRole && claim && claim.error) {
        // Database rules ne `seats` block kiya ho to legacy pick (crash nahi).
        const takenRoles = new Set(["p1"]);
        Object.values((roomData && roomData.players) || {}).forEach(pl => {
          if (pl && pl.uid && pl.uid !== myUid && pl.role) takenRoles.add(String(pl.role));
        });
        for (let s = 2; s <= capLimit; s++) {
          if (!takenRoles.has(`p${s}`)) { assignedRole = `p${s}`; break; }
        }
      }
      if (!assignedRole) {
        showToast(`This room is full (${capLimit}/${capLimit} players). Create a new one.`);
        return false;
      }
      myRole = assignedRole;

      document.getElementById("gameModal").classList.remove("hidden");
      document.getElementById("activeGameTitle").innerText = activeGameObj.title;

      const myRoomPlayerRef = ref(db, `game_rooms/${roomId}/players/${currentUserUid}`);
      const hostPlayerUid = (roomData && roomData.player1Uid) || hostUid || "";
      const hostPlayerName = (roomData && roomData.player1) || hostName || "Host";

      const myEntry = {
        uid: currentUserUid,
        deviceId: deviceId,
        name: playerName,
        role: myRole,
        isAI: false,
        ts: Date.now()
      };
      const allHumansNow = [...existingHumans.filter(h => h.uid !== currentUserUid), myEntry];
      const isDuoOrFull = (capLimit <= 2 && allHumansNow.length >= 2) || (allHumansNow.length >= capLimit);
      const shouldStartImmediately = isDuoOrFull || (roomData.status === "matched");

      const multiUpdates = {
        [`players/${currentUserUid}`]: myEntry
      };
      if (myRole === "p2") {
        multiUpdates.player2Uid = currentUserUid;
        multiUpdates.player2 = playerName;
      }
      if (hostPlayerUid && (!roomData || !roomData.players || !roomData.players[hostPlayerUid])) {
        multiUpdates[`players/${hostPlayerUid}`] = {
          uid: hostPlayerUid,
          name: hostPlayerName,
          role: "p1",
          isAI: false,
          ts: Date.now()
        };
      }
      if (shouldStartImmediately) {
        const built = GameWiseMasterAI.buildHybridRoster(allHumansNow, capLimit);
        multiUpdates.roster = built.roster;
        multiUpdates.humanCount = built.humanCount;
        multiUpdates.aiCount = built.aiCount;
        multiUpdates.status = "matched";
      }

      await update(ref(db, `game_rooms/${roomId}`), multiUpdates).catch(async () => {
        await set(myRoomPlayerRef, myEntry).catch(() => {});
      });
      onDisconnect(myRoomPlayerRef).remove().catch(() => {});

      if (shouldStartImmediately) {
        const latestSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
        await launchMatchedRoomWithRoster(roomId, (latestSnap && latestSnap.exists()) ? latestSnap.val() : roomData);
        return true;
      }

      // For 3P/4P rooms still waiting for more real players (e.g., 2/4 or 3/4), show live lobby until full or Host fills with Master AI
      document.getElementById("matchmakingOverlay").classList.remove("hidden");
      document.getElementById("arenaContainer").classList.add("hidden");
      document.getElementById("waitRoomCodeDisplay").innerText = `Room Code: ${roomId.replace("GW_", "")}`;
      const startBtn = document.getElementById("waitStartWithAiBtn");
      if (startBtn) startBtn.classList.remove("hidden");
      gwLobbyHumansCache = allHumansNow.slice();
      renderLobbyWaitingRoster(allHumansNow, capLimit);
      // v77: host khaali seats AI se bhar dega; agar room shuru hi na ho to is player ka
      // apna AI 22s baad match le leta hai (spinner par atka nahi rehta).
      gwArmAiFallback({
        waitMs: GW_AI_ROOM_ADOPT_MS,
        label: `Waiting for the room to start (${allHumansNow.length}/${capLimit})`
      });

      if (activeLobbyPlayersWatchRef) off(activeLobbyPlayersWatchRef);
      activeLobbyPlayersWatchRef = ref(db, `game_rooms/${roomId}/players`);
      onValue(activeLobbyPlayersWatchRef, (pSnap) => {
        const list = [];
        if (pSnap && pSnap.exists()) {
          pSnap.forEach(c => {
            const v = c.val();
            if (v && v.uid && !v.isAI) list.push(v);
          });
        }
        gwLobbyHumansCache = list.slice();
        renderLobbyWaitingRoster(list, capLimit);
        if (!gwAiFallbackDeadline) {
          document.getElementById("waitCountdownText").innerText = `Joined! ${list.length}/${capLimit} real players ready — waiting for the rest...`;
        }
      });

      const roomStatusRef = ref(db, `game_rooms/${roomId}/status`);
      activeRoomWatchRef = roomStatusRef;
      onValue(roomStatusRef, async (sSnap) => {
        if (sSnap.val() === "matched") {
          if (startBtn) startBtn.classList.add("hidden");
          const fullSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
          await launchMatchedRoomWithRoster(roomId, (fullSnap && fullSnap.exists()) ? fullSnap.val() : roomData);
        }
      });
      return true;
    }

    let gwLaunchingBotNow = false;
    // ==================== v77 PROFESSIONAL AI FALLBACK ====================
    // 1) Sirf khaali seat hi AI ko milti hai — real players kabhi replace nahi hote.
    // 2) 3P/4P room me agar doosre real players already hain, host sirf bachi hui seats
    //    AI se bharti hai aur poore room ko saath start karti hai.
    // 3) Warna player ka apna local match Master AI ke saath turant shuru ho jata hai
    //    (Firebase room ki zaroorat nahi = zero lag, zero divergence).
    window.playWithSmartBotNow = async function(opts) {
      const auto = Boolean(opts && opts.auto);
      if (gwLaunchingBotNow) return;
      const modalEl = document.getElementById("gameModal");
      const arenaEl = document.getElementById("arenaContainer");
      if (!modalEl || modalEl.classList.contains("hidden")) return;
      if (arenaEl && !arenaEl.classList.contains("hidden")) return;
      if (!activeGameObj) return;
      const capLimit = getGameCapacity(activeGameObj);
      if (capLimit <= 1) return;
      if (!currentUserUid) {
        try { showToast("⏳ Connecting to server... Try again in a second."); } catch (e) {}
        return;
      }

      gwLaunchingBotNow = true;
      gwClearAiFallback();
      clearTimeout(matchTimeout);
      clearInterval(countdownInterval);

      const roomId = currentRoomId;
      const isHost = Boolean(roomId) && myRole === "p1";
      const otherHumans = (gwLobbyHumansCache || [])
        .filter(p => p && p.uid && !p.isAI && p.uid !== currentUserUid);

      // Case A: 3P/4P room already has another real player — host fills only the empty seats
      // and starts the room for everyone, so no real opponent is ever swapped for a bot.
      if (otherHumans.length >= 1 && capLimit > 2 && roomId) {
        if (!isHost) {
          gwLaunchingBotNow = false;
          gwArmAiFallback({
            waitMs: 8000,
            label: `Waiting for the host to fill empty seats (${otherHumans.length + 1}/${capLimit})`
          });
          return;
        }
        const liveHumans = [
          { uid: currentUserUid, deviceId, name: playerName, role: "p1", isAI: false },
          ...otherHumans
        ];
        const built = GameWiseMasterAI.buildHybridRoster(liveHumans, capLimit, true);
        try {
          await update(ref(db, `game_rooms/${roomId}`), {
            roster: built.roster,
            humanCount: built.humanCount,
            aiCount: built.aiCount,
            aiFallback: true,
            status: "matched"
          });
        } catch (e) {}
        gwLaunchingBotNow = false;
        const fullSnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
        await launchMatchedRoomWithRoster(roomId, (fullSnap && fullSnap.exists())
          ? fullSnap.val()
          : { players: liveHumans, roster: built.roster });
        return;
      }

      // Case B: player is alone in the queue — start their own match against our Master AI.
      const built = GameWiseMasterAI.buildHybridRoster(
        [{ uid: currentUserUid, deviceId, name: playerName, role: "p1", isAI: false }],
        capLimit,
        true
      );
      const botSeat = built.roster.find(r => r && r.isAI) || null;
      const botName = (botSeat && botSeat.name)
        || (GameWiseMasterAI.activeAgent && GameWiseMasterAI.activeAgent.name)
        || "GameWise AI";

      if (activeLobbyPlayersWatchRef) { off(activeLobbyPlayersWatchRef); activeLobbyPlayersWatchRef = null; }
      if (activeRoomWatchRef) { off(activeRoomWatchRef); activeRoomWatchRef = null; }
      if (activeShardRef) { remove(activeShardRef).catch(() => {}); activeShardRef = null; }
      if (roomId && isHost) {
        remove(ref(db, `game_rooms/${roomId}`)).catch(() => {});
      } else if (roomId) {
        remove(ref(db, `game_rooms/${roomId}/players/${currentUserUid}`)).catch(() => {});
      }

      myRole = "p1";
      gwLaunchingBotNow = false;
      currentRoomId = null;
      enterGameRoom("BOT_" + Math.random().toString(36).slice(2, 10), (botSeat && botSeat.uid) || "", botName, true);
      try {
        showToast(auto
          ? `🤖 No real player joined — ${botName} is ready. Good luck!`
          : `🤖 Match started vs ${botName}.`);
      } catch (e) {}
    };


    // ==================== ANIMATED WIN / LOSE POPUP & AUTO-RETURN TO HOME SCREEN ====================
    let matchAutoExitTimer = null;
    let matchAutoExitCountdown = null;
    let currentResultShownKey = "";
    let activeRoomPlayersRef = null;
    let activeRoomResultRef = null;
    let peakRoomPlayersCount = 1;

    function clearMatchResultTimers() {
      if (matchAutoExitTimer) { clearTimeout(matchAutoExitTimer); matchAutoExitTimer = null; }
      if (matchAutoExitCountdown) { clearInterval(matchAutoExitCountdown); matchAutoExitCountdown = null; }
    }

    function showMatchResultAnimation(outcome, winnerDisplayName = "") {
      const overlay = document.getElementById("matchResultOverlay");
      const card = document.getElementById("matchResultCard");
      const iconEl = document.getElementById("matchResultIcon");
      const headEl = document.getElementById("matchResultHeading");
      const subEl = document.getElementById("matchResultSubtext");
      const timerEl = document.getElementById("matchAutoExitText");
      const confettiBox = document.getElementById("matchConfettiLayer");
      if (!overlay || !card) return;

      clearMatchResultTimers();
      card.classList.remove("animate-win-popup", "animate-lose-popup");
      void card.offsetWidth;
      confettiBox.innerHTML = "";

      if (outcome === "win") {
        card.classList.add("animate-win-popup");
        card.style.borderColor = "rgba(16, 185, 129, 0.55)";
        iconEl.innerText = "🏆";
        headEl.innerText = "🎉 You Won!";
        headEl.className = "text-2xl sm:text-3xl font-extrabold text-emerald-400";
        subEl.innerText = `Awesome victory, ${playerName}!`;
        const colors = ["#34d399", "#38bdf8", "#fbbf24", "#f472b6", "#a78bfa"];
        let pieces = "";
        for (let c = 0; c < 22; c++) {
          const left = Math.floor(Math.random() * 96);
          const delay = (Math.random() * 1.2).toFixed(2);
          const col = colors[c % colors.length];
          pieces += `<span class="confetti-piece" style="left:${left}%;top:-10px;background:${col};animation-delay:${delay}s;"></span>`;
        }
        confettiBox.innerHTML = pieces;
      } else if (outcome === "lose") {
        card.classList.add("animate-lose-popup");
        card.style.borderColor = "rgba(244, 63, 94, 0.55)";
        iconEl.innerText = "💔";
        headEl.innerText = "😢 You Lost!";
        headEl.className = "text-2xl sm:text-3xl font-extrabold text-rose-400";
        subEl.innerText = winnerDisplayName ? `${winnerDisplayName} won this round!` : "Better luck next time!";
      } else {
        card.classList.add("animate-win-popup");
        card.style.borderColor = "rgba(251, 191, 36, 0.55)";
        iconEl.innerText = "🤝";
        headEl.innerText = "Match Draw!";
        headEl.className = "text-2xl sm:text-3xl font-extrabold text-amber-400";
        subEl.innerText = "Well played by everyone!";
      }

      settleActiveChallengeBid(outcome);
      if (outcome === "win" && typeof recordWeeklyLeaderboardWin === "function") recordWeeklyLeaderboardWin();
      overlay.classList.remove("hidden");
      let secsLeft = 6;
      timerEl.innerText = `Returning to Home Screen in ${secsLeft}s...`;
      matchAutoExitCountdown = setInterval(() => {
        secsLeft--;
        if (secsLeft > 0) {
          timerEl.innerText = `Returning to Home Screen in ${secsLeft}s...`;
        } else {
          clearInterval(matchAutoExitCountdown);
          matchAutoExitCountdown = null;
        }
      }, 1000);

      matchAutoExitTimer = setTimeout(() => {
        window.closeGameModal();
        window.switchTab("arcade");
      }, 6000);
    }

    function freezeActiveGameIframe(shouldFreeze) {
      const frame = document.getElementById("customPlayFrame");
      if (frame) frame.style.pointerEvents = shouldFreeze ? "none" : "auto";
    }

    async function resolveAuthoritativeLiveOutcome(proposedWinnerUid, proposedWinnerName, proposedIsDraw) {
      if (isBotMatch || !currentRoomId) {
        return { winnerUid: proposedWinnerUid, winnerName: proposedWinnerName, isDraw: Boolean(proposedIsDraw) };
      }
      try {
        const [stSnap, plSnap] = await Promise.all([
          get(ref(db, `game_rooms/${currentRoomId}/state`)),
          get(ref(db, `game_rooms/${currentRoomId}/players`))
        ]);
        const st = (stSnap && stSnap.exists()) ? stSnap.val() : null;
        const plObj = (plSnap && plSnap.exists()) ? plSnap.val() : null;
        if (st && plObj) {
          const playersList = Object.values(plObj).filter(p => p && p.uid && p.role);
          const scored = playersList.map(p => ({
            uid: p.uid,
            name: p.name || "Player",
            role: p.role,
            score: Number(st[`${p.role}Score`] || 0)
          }));
          const maxScore = scored.reduce((mx, x) => Math.max(mx, x.score), 0);
          // When the game uses live synced scores (e.g. Dots & Boxes, Arcade, Score Battles),
          // decide the single true winner strictly from the real synced Firebase scores!
          if (scored.length >= 2 && maxScore > 0) {
            scored.sort((a, b) => b.score - a.score);
            if (scored[0].score > scored[1].score) {
              return { winnerUid: scored[0].uid, winnerName: scored[0].name, isDraw: false };
            } else {
              return { winnerUid: "", winnerName: "", isDraw: true };
            }
          }
        }
      } catch (e) {}
      return { winnerUid: proposedWinnerUid, winnerName: proposedWinnerName, isDraw: Boolean(proposedIsDraw) };
    }

    async function handleMatchOutcomeTriggered(winnerUid, winnerName, isDraw = false) {
      // STRICT LOCK: Once a round's result is locked/shown, NEVER allow a second result to flip Win <-> Lose!
      if (currentResultShownKey) return;

      if (!isBotMatch && currentRoomId) {
        const roomAtCall = currentRoomId;
        const resolved = await resolveAuthoritativeLiveOutcome(winnerUid, winnerName, isDraw);
        if (currentResultShownKey || currentRoomId !== roomAtCall) return;

        const resultRef = ref(db, `game_rooms/${roomAtCall}/matchResult`);
        let finalRes = null;
        try {
          const tx = await runTransaction(resultRef, (existing) => {
            // Atomic first-writer-wins: if a locked result already exists, DO NOT overwrite it!
            if (existing && (existing.locked || existing.ts)) return;
            return {
              locked: true,
              winnerUid: resolved.isDraw ? "" : (resolved.winnerUid || ""),
              winnerName: resolved.isDraw ? "" : (resolved.winnerName || ""),
              isDraw: Boolean(resolved.isDraw),
              reportedBy: currentUserUid || "",
              ts: Date.now()
            };
          });
          if (tx && tx.snapshot && tx.snapshot.exists()) {
            finalRes = tx.snapshot.val();
          }
        } catch (e) {}

        if (!finalRes) {
          const fallbackSnap = await get(resultRef).catch(() => null);
          if (fallbackSnap && fallbackSnap.exists()) {
            finalRes = fallbackSnap.val();
          } else {
            finalRes = {
              locked: true,
              winnerUid: resolved.isDraw ? "" : (resolved.winnerUid || ""),
              winnerName: resolved.isDraw ? "" : (resolved.winnerName || ""),
              isDraw: Boolean(resolved.isDraw)
            };
          }
        }

        const lockedKey = finalRes.isDraw ? "draw" : `win_${finalRes.winnerUid}`;
        if (currentResultShownKey) return;
        currentResultShownKey = lockedKey;
        freezeActiveGameIframe(true);

        setTimeout(() => {
          if (document.getElementById("gameModal").classList.contains("hidden")) return;
          if (currentResultShownKey !== lockedKey) return;
          if (finalRes.isDraw) {
            showMatchResultAnimation("draw", "");
          } else if (finalRes.winnerUid === currentUserUid) {
            showMatchResultAnimation("win", playerName);
          } else {
            showMatchResultAnimation("lose", finalRes.winnerName || currentOpponentName);
          }
        }, 320);
        return;
      }

      // Bot / Solo match local outcome
      const resultKey = isDraw ? "draw" : `win_${winnerUid}`;
      currentResultShownKey = resultKey;
      freezeActiveGameIframe(true);

      setTimeout(() => {
        if (document.getElementById("gameModal").classList.contains("hidden")) return;
        if (currentResultShownKey !== resultKey) return;
        if (isDraw) {
          showMatchResultAnimation("draw", "");
        } else if (winnerUid === currentUserUid) {
          showMatchResultAnimation("win", playerName);
        } else {
          showMatchResultAnimation("lose", winnerName || currentOpponentName);
        }
      }, 320);
    }

    window.requestMatchRematch = async function() {
      clearMatchResultTimers();
      currentResultShownKey = "";
      freezeActiveGameIframe(false);
      window.__gwMatchEnteredAt = Date.now();
      const overlay = document.getElementById("matchResultOverlay");
      if (overlay) {
        overlay.style.opacity = "0";
        setTimeout(() => {
          overlay.classList.add("hidden");
          overlay.style.opacity = "";
        }, 210);
      }
      if (!isBotMatch && currentRoomId) {
        await remove(ref(db, `game_rooms/${currentRoomId}/matchResult`)).catch(() => {});
        if (activeGameObj && activeGameObj.id === "tictactoe") {
          await set(ref(db, `game_rooms/${currentRoomId}/state`), {
            board: Array(9).fill(""),
            turn: "p1",
            winner: "",
            p1Score: 0,
            p2Score: 0
          }).catch(() => {});
        } else if (activeGameObj && activeGameObj.id === "target") {
          await update(ref(db, `game_rooms/${currentRoomId}/state`), {
            p1Score: 0,
            p2Score: 0
          }).catch(() => {});
        } else {
          await update(ref(db, `game_rooms/${currentRoomId}/state`), {
            turn: "p1",
            turnRole: "p1",
            p1Score: 0,
            p2Score: 0,
            p3Score: 0,
            p4Score: 0
          }).catch(() => {});
        }
      }
      if (activeGameObj) {
        setTimeout(() => {
          if (activeGameObj && !document.getElementById("gameModal").classList.contains("hidden")) {
            loadSyncedPlayableGame(activeGameObj, currentRoomId, currentOpponentName, isBotMatch);
          }
        }, 120);
      }
    };

    function enterGameRoom(roomId, oppUid, oppName, botFlag) {
      gwClearAiFallback();
      if (botFlag) refundUnmatchedChallengeIfNeeded();
      if (typeof recordDailyGamePlayStreak === "function") recordDailyGamePlayStreak();
      if (typeof setMyActiveGamePresence === "function") setMyActiveGamePresence(activeGameObj ? activeGameObj.id : "");
      window.__gwMatchEnteredAt = Date.now();
      currentRoomId = roomId;
      currentOpponentUid = oppUid;
      currentOpponentName = oppName;
      isBotMatch = botFlag;

      document.getElementById("matchmakingOverlay").classList.add("hidden");
      document.getElementById("arenaContainer").classList.remove("hidden");
      if (activeGameObj && activeGameObj.title) {
        document.getElementById("activeGameTitle").innerText = activeGameObj.title;
      }
      const isSoloRun = (getGameCapacity(activeGameObj) === 1);
      if (isSoloRun && typeof window.showOfflineGameAdIfConfigured === "function") {
        window.showOfflineGameAdIfConfigured();
      }
      document.getElementById("opponentBadge").innerText = isSoloRun ? `${playerName} (Solo)` : `${playerName} vs ${oppName}`;
      document.getElementById("matchStatusText").innerText = isSoloRun
        ? "⚡ Solo Mode (1 Player)"
        : (botFlag ? `🤖 Master AI (${GameWiseMasterAI.getRosterSummaryLabel() || "1v1"})` : `● Live Synced • ${GameWiseMasterAI.getRosterSummaryLabel() || "Live"} • #${roomId.replace("GW_", "")}`);

      const addFriendBtn = document.getElementById("roomAddFriendBtn");
      addFriendBtn.innerHTML = `➕ <span data-i18n="btnAddFriend">${escapeHTML(t("btnAddFriend"))}</span>`;
      if (!botFlag && oppUid && oppUid !== currentUserUid && !myFriendsMap[oppUid]) {
        addFriendBtn.classList.remove("hidden");
        addFriendBtn.disabled = false;
      } else if (!botFlag && roomId && !oppUid) {
        // Fallback: fetch opponent UID directly from room node if shard omitted it
        get(ref(db, `game_rooms/${roomId}`)).then((snap) => {
          if (!snap.exists()) return;
          const rd = snap.val();
          const resolvedOppUid = rd.player1Uid === currentUserUid ? rd.player2Uid : rd.player1Uid;
          const resolvedOppName = rd.player1Uid === currentUserUid ? rd.player2 : rd.player1;
          if (resolvedOppUid && resolvedOppUid !== currentUserUid) {
            currentOpponentUid = resolvedOppUid;
            if (resolvedOppName) {
              currentOpponentName = resolvedOppName;
              document.getElementById("opponentBadge").innerText = `${playerName} vs ${resolvedOppName}`;
            }
            if (!myFriendsMap[resolvedOppUid]) {
              addFriendBtn.classList.remove("hidden");
              addFriendBtn.disabled = false;
            }
          }
        }).catch(() => {});
      } else {
        addFriendBtn.classList.add("hidden");
      }

      resetFloatingChatState();
      if (currentRoomRef) off(currentRoomRef);
      if (botFlag) {
        currentRoomRef = null;
        const box = document.getElementById("roomChatMessages");
        if (box) {
          box.innerHTML = `
            <div class="text-center text-[10px] text-slate-200/80">Connected with <b>${escapeHTML(oppName)}</b> (GameWise AI)!</div>
            <div class="bg-slate-900/75 text-white border border-white/10 px-2.5 py-1.5 rounded-xl w-fit max-w-[88%] break-words"><b class="text-sky-300">${escapeHTML(oppName)}:</b> Good luck! Ready for a fun match? 🎮</div>
          `;
          box.scrollTop = box.scrollHeight;
        }
      } else {
        currentRoomRef = ref(db, `game_rooms/${roomId}/chat`);
        onValue(currentRoomRef, (snap) => {
          const box = document.getElementById("roomChatMessages");
          const msgs = [`<div class="text-center text-[10px] text-slate-200/80">Connected with <b>${escapeHTML(oppName)}</b>!</div>`];
          let totalMsgs = 0;
          let lastMsg = null;
          if (snap.exists()) {
            snap.forEach(c => {
              const m = c.val();
              if (!m) return;
              totalMsgs++;
              lastMsg = m;
              const isMe = m.uid === currentUserUid;
              msgs.push(`<div class="${isMe ? 'bg-indigo-600/85 text-white ml-auto' : 'bg-slate-900/75 text-white border border-white/10'} px-2.5 py-1.5 rounded-xl w-fit max-w-[88%] break-words">${isMe ? '' : `<b class="text-sky-300">${escapeHTML(m.user)}:</b> `}${cleanText(m.text)}</div>`);
            });
          }
          if (box) {
            box.innerHTML = msgs.join("");
            box.scrollTop = box.scrollHeight;
          }
          if (totalMsgs > floatingChatSeenCount) {
            const delta = totalMsgs - floatingChatSeenCount;
            if (!floatingChatOpen && lastMsg && lastMsg.uid !== currentUserUid) {
              floatingChatUnreadCount += delta;
              updateFloatingChatUnreadUI();
              showFloatingChatPeek(`${lastMsg.user}: ${lastMsg.text}`);
            }
            floatingChatSeenCount = totalMsgs;
          }
        });
      }

      clearMatchResultTimers();
      currentResultShownKey = "";
      freezeActiveGameIframe(false);
      peakRoomPlayersCount = 1;
      const enteredRoomAt = Date.now();
      const resOverlay = document.getElementById("matchResultOverlay");
      if (resOverlay) resOverlay.classList.add("hidden");

      if (activeRoomResultRef) off(activeRoomResultRef);
      if (activeRoomPlayersRef) off(activeRoomPlayersRef);

      if (!botFlag && roomId) {
        activeRoomResultRef = ref(db, `game_rooms/${roomId}/matchResult`);
        onValue(activeRoomResultRef, (snap) => {
          if (!snap.exists()) {
            currentResultShownKey = "";
            freezeActiveGameIframe(false);
            if (resOverlay) resOverlay.classList.add("hidden");
            return;
          }
          const res = snap.val();
          const key = res.isDraw ? "draw" : `win_${res.winnerUid}`;
          // Strict Single-Render Lock: once this round's result is shown, NEVER flip it!
          if (currentResultShownKey) return;
          currentResultShownKey = key;
          freezeActiveGameIframe(true);
          if (res.isDraw) {
            showMatchResultAnimation("draw", "");
          } else if (res.winnerUid === currentUserUid) {
            showMatchResultAnimation("win", playerName);
          } else {
            showMatchResultAnimation("lose", res.winnerName || oppName);
          }
        });

        activeRoomPlayersRef = ref(db, `game_rooms/${roomId}/players`);
        onValue(activeRoomPlayersRef, (snap) => {
          const modalHidden = document.getElementById("gameModal").classList.contains("hidden");
          if (modalHidden || isBotMatch || currentRoomId !== roomId) return;

          const activeList = [];
          if (snap.exists()) {
            snap.forEach(c => {
              const p = c.val();
              if (p && p.uid) activeList.push(p);
            });
          }

          // Re-register self in `players/` if initial snapshot arrived before write settled
          if (currentUserUid && !activeList.some(p => p.uid === currentUserUid)) {
            set(ref(db, `game_rooms/${roomId}/players/${currentUserUid}`), {
              uid: currentUserUid,
              name: playerName,
              role: myRole,
              ts: Date.now()
            }).catch(() => {});
            return;
          }

          if (activeList.length > peakRoomPlayersCount) {
            peakRoomPlayersCount = activeList.length;
          }

          const others = activeList.filter(p => p.uid !== currentUserUid);
          if (activeList.length >= 2) {
            if (gwActiveChallengeBid && gwActiveChallengeBid.roomId === roomId) {
              gwActiveChallengeBid.opponentJoined = true;
            }
            const namesSummary = others.map(o => o.name || "Player").join(", ");
            const bidTag = (gwActiveChallengeBid && gwActiveChallengeBid.roomId === roomId && !gwActiveChallengeBid.settled) ? ` • Pot ${gwActiveChallengeBid.potCoins}` : "";
            document.getElementById("opponentBadge").innerText = `${playerName} vs ${namesSummary}`;
            document.getElementById("matchStatusText").innerText = `● ${activeList.length} Players Live • #${roomId.replace("GW_", "")}${bidTag}`;
          } else if (peakRoomPlayersCount >= 2 && activeList.length === 1 && activeList[0].uid === currentUserUid && (Date.now() - enteredRoomAt > 6500)) {
            setTimeout(async () => {
              if (document.getElementById("gameModal").classList.contains("hidden") || isBotMatch || currentRoomId !== roomId) return;
              const roomVerifySnap = await get(ref(db, `game_rooms/${roomId}`)).catch(() => null);
              if (!roomVerifySnap || !roomVerifySnap.exists()) return;
              const rFull = roomVerifySnap.val();
              const pObj = (rFull && rFull.players) || {};
              const liveUids = Object.values(pObj).filter(x => x && x.uid).map(x => x.uid);
              if (liveUids.length === 1 && liveUids[0] === currentUserUid && peakRoomPlayersCount >= 2) {
                if (gwActiveChallengeBid && gwActiveChallengeBid.roomId === roomId && !gwActiveChallengeBid.settled) {
                  settleActiveChallengeBid("win");
                } else {
                  showToast("🏠 Opponent left the room — returning to Home Screen...");
                }
                window.closeGameModal();
                window.switchTab("arcade");
              }
            }, 2200);
          }
        });
      }

      loadSyncedPlayableGame(activeGameObj, roomId, oppName, botFlag);
    }

    // ==================== TRANSPARENT FLOATING CORNER CHAT (3s AUTO-COLLAPSE) ====================
    let floatingChatOpen = false;
    let floatingChatAutoHideTimer = null;
    let floatingChatPeekTimer = null;
    let floatingChatUnreadCount = 0;
    let floatingChatSeenCount = 0;
    let arenaLandscapeForced = false;

    function updateFloatingChatUnreadUI() {
      const badge = document.getElementById("floatingChatUnreadBadge");
      if (!badge) return;
      if (floatingChatUnreadCount > 0 && !floatingChatOpen) {
        badge.innerText = floatingChatUnreadCount > 9 ? "9+" : String(floatingChatUnreadCount);
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    }

    function showFloatingChatPeek(textStr) {
      const peek = document.getElementById("floatingChatPeekBubble");
      if (!peek || floatingChatOpen) return;
      peek.innerText = String(textStr || "").slice(0, 60);
      peek.classList.remove("hidden");
      clearTimeout(floatingChatPeekTimer);
      floatingChatPeekTimer = setTimeout(() => {
        peek.classList.add("hidden");
      }, 2600);
    }

    function resetFloatingChatState() {
      clearTimeout(floatingChatAutoHideTimer);
      clearTimeout(floatingChatPeekTimer);
      floatingChatOpen = false;
      floatingChatUnreadCount = 0;
      floatingChatSeenCount = 0;
      const box = document.getElementById("floatingChatBox");
      const btn = document.getElementById("floatingChatToggleBtn");
      const peek = document.getElementById("floatingChatPeekBubble");
      if (box) box.classList.add("hidden");
      if (btn) btn.classList.remove("hidden");
      if (peek) peek.classList.add("hidden");
      updateFloatingChatUnreadUI();
    }

    window.resetFloatingChatAutoHide = function() {
      if (!floatingChatOpen) return;
      clearTimeout(floatingChatAutoHideTimer);
      const inp = document.getElementById("roomChatInput");
      const isTyping = Boolean(inp && (document.activeElement === inp || inp.value.trim().length > 0));
      const delayMs = isTyping ? 9000 : 4000;
      floatingChatAutoHideTimer = setTimeout(() => {
        const curInp = document.getElementById("roomChatInput");
        if (curInp && curInp.value.trim().length > 0 && document.activeElement === curInp) {
          window.resetFloatingChatAutoHide();
          return;
        }
        window.collapseFloatingChat();
      }, delayMs);
    };

    window.openFloatingChatBox = function() {
      floatingChatOpen = true;
      floatingChatUnreadCount = 0;
      updateFloatingChatUnreadUI();
      const box = document.getElementById("floatingChatBox");
      const btn = document.getElementById("floatingChatToggleBtn");
      const peek = document.getElementById("floatingChatPeekBubble");
      const msgs = document.getElementById("roomChatMessages");
      if (peek) peek.classList.add("hidden");
      if (btn) btn.classList.add("hidden");
      if (box) box.classList.remove("hidden");
      if (msgs) msgs.scrollTop = msgs.scrollHeight;
      window.resetFloatingChatAutoHide();
    };

    window.collapseFloatingChat = function() {
      clearTimeout(floatingChatAutoHideTimer);
      floatingChatOpen = false;
      const box = document.getElementById("floatingChatBox");
      const btn = document.getElementById("floatingChatToggleBtn");
      const inp = document.getElementById("roomChatInput");
      if (inp && document.activeElement === inp) inp.blur();
      if (box) box.classList.add("hidden");
      if (btn) btn.classList.remove("hidden");
      updateFloatingChatUnreadUI();
    };

    function applyArenaOrientationLayout() {
      const wrap = document.getElementById("customPlayFrameWrap");
      const frame = document.getElementById("customPlayFrame");
      if (!wrap || !frame) return;
      const rect = wrap.getBoundingClientRect();
      const vw = Math.max(1, Math.floor(rect.width || window.innerWidth));
      const vh = Math.max(1, Math.floor(rect.height || window.innerHeight));

      frame.style.position = "";
      frame.style.top = "";
      frame.style.left = "";
      frame.style.transform = "";
      frame.style.transformOrigin = "";

      if (arenaLandscapeForced && vh > vw) {
        frame.style.position = "absolute";
        frame.style.top = "50%";
        frame.style.left = "50%";
        frame.style.width = `${vh}px`;
        frame.style.height = `${vw}px`;
        frame.style.transformOrigin = "center center";
        frame.style.transform = "translate(-50%, -50%) rotate(90deg)";
      } else {
        frame.style.width = "100%";
        frame.style.height = "100%";
      }
    }

    window.toggleArenaLandscapeMode = function() {
      arenaLandscapeForced = !arenaLandscapeForced;
      const btn = document.getElementById("arenaLandscapeToggleBtn");
      if (btn) {
        btn.innerText = arenaLandscapeForced ? "📱" : "📺";
        btn.className = arenaLandscapeForced
          ? "bg-indigo-600 text-white border border-indigo-400 text-[11px] font-bold px-2 py-1.5 rounded-lg transition cursor-pointer"
          : "bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-bold px-2 py-1.5 rounded-lg transition cursor-pointer";
      }
      tryLockDeviceOrientation(arenaLandscapeForced ? "landscape" : "auto");
      applyArenaOrientationLayout();
      showToast(arenaLandscapeForced ? "📺 Landscape Mode Enabled" : "📱 Normal Mode Enabled");
    };

    const aiChatReplies = [
      "Nice move! 🔥",
      "Haha, great play! Let's keep going 🎮",
      "You're good at this! ⚡",
      "Your turn soon, stay sharp! 😄",
      "GG! Enjoying this match 🏆"
    ];
    window.sendRoomChat = function(e) {
      e.preventDefault();
      const inp = document.getElementById("roomChatInput");
      const rawTxt = inp.value.trim();
      if (!rawTxt) {
        window.resetFloatingChatAutoHide();
        return;
      }
      const modRes = moderateOutgoingChatText(rawTxt);
      if (!modRes.allowed) { inp.value = ""; return; }
      const txt = modRes.text;
      if (isBotMatch) {
        const box = document.getElementById("roomChatMessages");
        if (box) {
          box.insertAdjacentHTML("beforeend", `<div class="bg-indigo-600/85 text-white ml-auto px-2.5 py-1.5 rounded-xl w-fit max-w-[88%] break-words">${cleanText(txt)}</div>`);
          box.scrollTop = box.scrollHeight;
          const reply = aiChatReplies[Math.floor(Math.random() * aiChatReplies.length)];
          const botLabel = currentOpponentName || "GameWise AI";
          setTimeout(() => {
            if (!isBotMatch) return;
            const b = document.getElementById("roomChatMessages");
            if (b) {
              b.insertAdjacentHTML("beforeend", `<div class="bg-slate-900/75 text-white border border-white/10 px-2.5 py-1.5 rounded-xl w-fit max-w-[88%] break-words"><b class="text-sky-300">${escapeHTML(botLabel)}:</b> ${escapeHTML(reply)}</div>`);
              b.scrollTop = b.scrollHeight;
            }
            if (!floatingChatOpen) {
              floatingChatUnreadCount += 1;
              updateFloatingChatUnreadUI();
              showFloatingChatPeek(`${botLabel}: ${reply}`);
            }
          }, 750);
        }
        inp.value = "";
        window.resetFloatingChatAutoHide();
        return;
      }
      if (!currentRoomRef) {
        window.resetFloatingChatAutoHide();
        return;
      }
      gwSendChatMessage(currentRoomRef, { uid: currentUserUid, user: playerName, text: txt, ts: Date.now() }, "room");
      inp.value = "";
      window.resetFloatingChatAutoHide();
    };

    window.closeGameModal = function() {
      matchmakingEpoch++;
      gwDetachReferee();
      gwEnteredRoomId = "";
      clearTimeout(matchTimeout);
      clearInterval(countdownInterval);
      gwClearAiFallback();
      gwLobbyHumansCache = [];
      clearMatchResultTimers();
      if (typeof window.clearHiddenTurnPause === "function") window.clearHiddenTurnPause();
      if (botPaceTimer) { clearInterval(botPaceTimer); botPaceTimer = null; }
      if (activeLobbyWaitRef) {
        remove(activeLobbyWaitRef).catch(() => {});
        activeLobbyWaitRef = null;
      }
      if (activeShardRef) {
        remove(activeShardRef).catch(() => {});
        activeShardRef = null;
      }
      if (activeRoomWatchRef) { off(activeRoomWatchRef); activeRoomWatchRef = null; }
      if (activeLobbyPlayersWatchRef) { off(activeLobbyPlayersWatchRef); activeLobbyPlayersWatchRef = null; }
      gwLaunchingBotNow = false;
      const waitBtn = document.getElementById("waitStartWithAiBtn");
      if (waitBtn) {
        waitBtn.classList.add("hidden"); // v74: AI fallback stays off
        waitBtn.disabled = false;
      }
      if (activeRoomResultRef) { off(activeRoomResultRef); activeRoomResultRef = null; }
      if (activeRoomPlayersRef) { off(activeRoomPlayersRef); activeRoomPlayersRef = null; }
      if (currentRoomRef) { off(currentRoomRef); currentRoomRef = null; }
      if (currentGameStateRef) { off(currentGameStateRef); currentGameStateRef = null; }
      if (currentCustomSyncRef) { off(currentCustomSyncRef); currentCustomSyncRef = null; }

      if (!isBotMatch && currentRoomId && currentUserUid) {
        const leavingRoomId = currentRoomId;
        const leavingUid = currentUserUid;
        remove(ref(db, `game_rooms/${leavingRoomId}/players/${leavingUid}`)).then(async () => {
          const remSnap = await get(ref(db, `game_rooms/${leavingRoomId}/players`)).catch(() => null);
          if (!remSnap || !remSnap.exists()) {
            remove(ref(db, `game_rooms/${leavingRoomId}`)).catch(() => {});
          }
        }).catch(() => {});
      }

      resetFloatingChatState();
      arenaLandscapeForced = false;
      tryLockDeviceOrientation("auto");
      const arenaOrientBtn = document.getElementById("arenaLandscapeToggleBtn");
      if (arenaOrientBtn) {
        arenaOrientBtn.classList.add("hidden");
        arenaOrientBtn.innerText = "📺";
      }
      if (typeof setMyActiveGamePresence === "function") setMyActiveGamePresence("");
      refundUnmatchedChallengeIfNeeded();
      gwActiveChallengeBid = null;
      GameWiseMasterAI.reset();
      currentRoomId = null;
      peakRoomPlayersCount = 1;
      currentResultShownKey = "";
      freezeActiveGameIframe(false);
      const resOverlay = document.getElementById("matchResultOverlay");
      if (resOverlay) resOverlay.classList.add("hidden");

      const arenaEl = document.getElementById("arenaContainer");
      if (arenaEl) {
        arenaEl.classList.add("hidden");
      }
      const stageEl = document.getElementById("gameStage");
      if (stageEl) {
        stageEl.innerHTML = "";
      }
      const customFrame = document.getElementById("customPlayFrame");
      if (customFrame) {
        customFrame.removeAttribute("srcdoc");
        customFrame.removeAttribute("src");
      }
      document.getElementById("gameModal").classList.add("hidden");
      window.switchTab("arcade");
    };

    // ==================== INTELLIGENT AI BOT & ZERO-LAG GAME ENGINES ====================
    function chooseSmartBotMove(board, botSym, humanSym) {
      const lines = [
        [0,1,2],[3,4,5],[6,7,8],
        [0,3,6],[1,4,7],[2,5,8],
        [0,4,8],[2,4,6]
      ];
      const emptyIndices = board.map((v, idx) => (v === "" ? idx : null)).filter(v => v !== null);
      if (!emptyIndices.length) return -1;

      const hasWon = (b, sym) => lines.some(w => w.every(k => b[k] === sym));
      function minimax(b, depth, isMax) {
        if (hasWon(b, botSym)) return 10 - depth;
        if (hasWon(b, humanSym)) return depth - 10;
        if (!b.includes("")) return 0;
        let best = isMax ? -100 : 100;
        for (let i = 0; i < 9; i++) {
          if (b[i] === "") {
            b[i] = isMax ? botSym : humanSym;
            const sc = minimax(b, depth + 1, !isMax);
            b[i] = "";
            best = isMax ? Math.max(best, sc) : Math.min(best, sc);
          }
        }
        return best;
      }

      let bestScore = -100;
      let bestMoves = [];
      for (const idx of emptyIndices) {
        const test = [...board];
        test[idx] = botSym;
        const sc = minimax(test, 0, false);
        if (sc > bestScore) {
          bestScore = sc;
          bestMoves = [idx];
        } else if (sc === bestScore) {
          bestMoves.push(idx);
        }
      }
      return bestMoves[Math.floor(Math.random() * bestMoves.length)];
    }

    function loadSyncedPlayableGame(game, roomId, opponentName, botFlag) {
      if (botPaceTimer) { clearInterval(botPaceTimer); botPaceTimer = null; }
      const stage = document.getElementById("gameStage");
      if (currentGameStateRef) off(currentGameStateRef);
      if (currentCustomSyncRef) off(currentCustomSyncRef);

      const arenaOrientBtn = document.getElementById("arenaLandscapeToggleBtn");
      if (arenaOrientBtn) {
        arenaOrientBtn.classList.toggle("hidden", game.type !== "custom");
      }

      if (game.type === "custom") {
        const isTurnBased = GameWiseMasterAI.isTurnBasedCategory(game);
        arenaLandscapeForced = (game.orientation === "landscape");
        if (arenaOrientBtn) {
          arenaOrientBtn.innerText = arenaLandscapeForced ? "📱" : "📺";
          arenaOrientBtn.className = arenaLandscapeForced
            ? "bg-indigo-600 text-white border border-indigo-400 text-[11px] font-bold px-2 py-1.5 rounded-lg transition cursor-pointer"
            : "bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-bold px-2 py-1.5 rounded-lg transition cursor-pointer";
        }
        stage.innerHTML = `
          <div class="w-full h-full flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl text-xs font-bold no-select shrink-0">
              <span id="customMyScoreWrap" class="text-emerald-400 truncate transition-all duration-200">${escapeHTML(playerName)}: <b id="customMyScore">0</b></span>
              <span id="arenaTurnFlowPill" class="${(getGameCapacity(game) === 1 || !isTurnBased) ? 'hidden ' : ''}text-[10px] sm:text-xs font-extrabold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 shrink-0 transition-all duration-200">🟢 Your Turn</span>
              <span id="customOppScoreWrap" class="${getGameCapacity(game) === 1 ? 'hidden ' : ''}text-rose-400 truncate transition-all duration-200">${escapeHTML(opponentName)}: <b id="customOppScore">0</b></span>
            </div>
            <div id="arenaMultiRosterBar" class="${(GameWiseMasterAI.activeRoster && GameWiseMasterAI.activeRoster.length > 2) ? 'grid' : 'hidden'} ${GameWiseMasterAI.activeRoster && GameWiseMasterAI.activeRoster.length === 3 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'} gap-1.5 no-select shrink-0"></div>
            <div id="customPlayFrameWrap" class="relative flex-1 w-full h-full min-h-[340px] rounded-xl border border-slate-800 bg-[#090d16] overflow-hidden gpu-layer">
              <iframe id="customPlayFrame" sandbox="${(game.url && (() => { try { return new URL(game.url, window.location.href).origin !== window.location.origin; } catch(e) { return false; } })()) ? 'allow-scripts allow-same-origin allow-pointer-lock allow-forms' : 'allow-scripts allow-pointer-lock allow-forms'}" allow="fullscreen; autoplay; gamepad; accelerometer; gyroscope" allowfullscreen style="background:#090d16;opacity:0;transition:opacity 0.24s cubic-bezier(0.22,1,0.36,1);" class="w-full h-full border-0 block gpu-layer"></iframe>
              <div id="customRemoteTurnGuard" class="hidden pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center justify-end px-3 no-select">
                <div class="bg-slate-900/95 border border-rose-500/50 text-rose-200 px-3.5 py-2 rounded-2xl shadow-xl flex items-center gap-2.5 text-xs font-extrabold">
                  <span class="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping"></span>
                  <span id="customRemoteTurnGuardText">Waiting for Opponent's Turn...</span>
                </div>
              </div>

            </div>
          </div>
        `;
        const f = document.getElementById("customPlayFrame");
        function renderArenaRosterPills(activeSlotName = "p1", scoresObj = {}) {
          const bar = document.getElementById("arenaMultiRosterBar");
          if (!bar || !GameWiseMasterAI.activeRoster || GameWiseMasterAI.activeRoster.length <= 2) return;
          bar.innerHTML = GameWiseMasterAI.activeRoster.map(seat => {
            const isActive = seat.slot === activeSlotName;
            const sc = Number(scoresObj[`${seat.slot}Score`]) || 0;
            const badge = seat.isAI ? "🤖" : (seat.slot === myRole ? "⭐" : "👤");
            return `<div class="px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center justify-between gap-1 transition ${isActive ? 'bg-indigo-600/30 border-sky-400 text-white shadow-sm' : 'bg-slate-900/80 border-slate-800 text-slate-300'}"><span class="truncate">${badge} ${escapeHTML(seat.name)}</span><span class="text-sky-300 font-extrabold shrink-0">${sc}</span></div>`;
          }).join("");
        }
        renderArenaRosterPills("p1", {});
        requestAnimationFrame(applyArenaOrientationLayout);
        const revealCustomFrame = () => {
          if (f) f.style.opacity = "1";
        };
        if (f) {
          f.addEventListener("load", () => {
            requestAnimationFrame(() => requestAnimationFrame(revealCustomFrame));
          }, { once: true });
          setTimeout(revealCustomFrame, 360);
        }
        if (game.url) {
          f.src = game.url;
        } else {
          f.srcdoc = buildOptimizedGameSrcdoc(game.code);
        }

        if (botFlag) {
          const isSoloMode = (getGameCapacity(game) === 1);
          if (!isSoloMode) {
            GameWiseMasterAI.updateTurnBanner("player", opponentName);
          }
          const pushMasterCtx = () => {
            try {
              if (f && f.contentWindow) {
                f.contentWindow.postMessage({
                  gwType: "GW_SDK_CONTEXT",
                  context: GameWiseMasterAI.buildContextPayload()
                }, "*");
              }
            } catch (e) {}
          };
          pushMasterCtx();
          if (f) {
            f.addEventListener("load", pushMasterCtx, { once: true });
          }
          if (botPaceTimer) clearInterval(botPaceTimer);
          if (isSoloMode) return;
          const idealPacing = GameWiseMasterAI.computeIdealTurnPacing(game);
          botPaceTimer = setInterval(() => {
            const modalClosed = document.getElementById("gameModal").classList.contains("hidden");
            if (modalClosed || !isBotMatch) {
              clearInterval(botPaceTimer);
              return;
            }
            if (f && f.contentWindow) {
              f.contentWindow.postMessage({
                gwType: "GW_REMOTE_MOVE",
                payload: {
                  type: "AI_TURN",
                  aiName: opponentName,
                  turnStepDelayMs: idealPacing.turnStepDelayMs,
                  ts: Date.now()
                }
              }, "*");
            }
          }, Math.max(950, idealPacing.turnStepDelayMs));
        } else {
          const pushHumanCtx = () => {
            try {
              if (f && f.contentWindow) {
                f.contentWindow.postMessage({
                  gwType: "GW_SDK_CONTEXT",
                  context: GameWiseMasterAI.buildContextPayload(false, currentOpponentUid, opponentName)
                }, "*");
              }
            } catch (e) {}
          };
          pushHumanCtx();
          if (f) {
            f.addEventListener("load", pushHumanCtx, { once: true });
          }
          // Re-push human context periodically for the first 3s in case iframe finished loading slightly later
          setTimeout(pushHumanCtx, 450);
          setTimeout(pushHumanCtx, 1400);

          let currentSyncedTurnRole = "p1";
          let currentSyncedTurnSeq = 1;
          let hiddenTurnPauseTimer = null;
          let turnAdvanceScheduled = false;

          window.clearHiddenTurnPause = function() {
            if (hiddenTurnPauseTimer) {
              clearTimeout(hiddenTurnPauseTimer);
              hiddenTurnPauseTimer = null;
            }
            turnAdvanceScheduled = false;
          };

          window.advanceDeviceTurnToNextPlayer = async function(immediate = false) {
            if (isBotMatch || !currentGameStateRef || !currentRoomId) return;
            if (currentSyncedTurnRole !== myRole) return;
            if (turnAdvanceScheduled && !immediate) return;

            const expectedSeq = currentSyncedTurnSeq;
            const executeShift = async () => {
              hiddenTurnPauseTimer = null;
              turnAdvanceScheduled = false;
              if (isBotMatch || !currentGameStateRef || !currentRoomId) return;
              if (currentSyncedTurnRole !== myRole) return;
              // v62.1: ek hi CAS advance. GW_MOVE aur GW_PLAYER_TURN_COMPLETED dono
              // fire hone par pehle turn do baar aage badh jata tha (turn skip).
              await gwAdvanceTurn({
                expectedSeq: expectedSeq,
                from: currentSyncedTurnRole,
                next: gwNextSeat(currentSyncedTurnRole),
                reason: immediate ? "move" : "turn-complete"
              });
            };

            if (immediate) {
              window.clearHiddenTurnPause();
              await executeShift();
            } else {
              turnAdvanceScheduled = true;
              hiddenTurnPauseTimer = setTimeout(executeShift, 1350);
            }
          };

          function applyDeviceTurnUiState(isMyTurnNow, holderLabel) {
            const guard = document.getElementById("customRemoteTurnGuard");
            const guardTxt = document.getElementById("customRemoteTurnGuardText");
            GameWiseMasterAI.updateTurnBanner(isMyTurnNow ? "player" : "opponent", holderLabel || opponentName);
            // Non-blocking turn indicator: never freeze or lock player taps in Custom Rooms or Live Matches!
            if (guard) guard.classList.add("hidden");
            if (guardTxt && !isMyTurnNow) {
              guardTxt.innerText = `🔴 ${holderLabel || opponentName}'s Turn`;
            }
          }

          applyDeviceTurnUiState(myRole === "p1", myRole === "p1" ? playerName : opponentName);
          currentGameStateRef = ref(db, `game_rooms/${roomId}/state`);
          onValue(currentGameStateRef, (snap) => {
            if (snap.exists()) {
              const st = snap.val();
              gwTurnStateCache = st;
              if (!gwRefereeArmed) { gwRefereeArmed = true; gwAttachReferee(); }
              const allScores = [
                { r: "p1", v: Number(st.p1Score) || 0 },
                { r: "p2", v: Number(st.p2Score) || 0 },
                { r: "p3", v: Number(st.p3Score) || 0 },
                { r: "p4", v: Number(st.p4Score) || 0 }
              ].filter(x => x.r !== myRole);
              const oppSc = allScores.reduce((mx, cur) => Math.max(mx, cur.v), 0);
              const oppEl = document.getElementById("customOppScore");
              if (oppEl) oppEl.innerText = oppSc;

              const activeSlot = String(st.turnRole || st.turn || "p1");
              if (typeof st.turnSeq === "number" && st.turnSeq !== currentSyncedTurnSeq) {
                currentSyncedTurnSeq = st.turnSeq;
                window.clearHiddenTurnPause();
              }
              if (/^p[1-4]$/.test(activeSlot)) {
                if (activeSlot !== currentSyncedTurnRole) window.clearHiddenTurnPause();
                currentSyncedTurnRole = activeSlot;
                const isMyT = gwIsMyTurn(st, activeSlot);
                const seatInfo = GameWiseMasterAI.getRosterSlot(activeSlot);
                const isAiSlotTurn = Boolean(st.turnIsAI || (seatInfo && seatInfo.isAI));
                const holderName = isMyT ? playerName : ((seatInfo && seatInfo.name) || st.turnHolderName || opponentName);
                renderArenaRosterPills(activeSlot, st);
                if (isAiSlotTurn) {
                  GameWiseMasterAI.updateTurnBanner("ai", holderName);
                  const guard = document.getElementById("customRemoteTurnGuard");
                  const guardTxt = document.getElementById("customRemoteTurnGuardText");
                  if (guardTxt) guardTxt.innerText = `🤖 ${holderName} (Master AI) is playing...`;
                  if (guard) guard.classList.remove("hidden");
                } else {
                  applyDeviceTurnUiState(isMyT, holderName);
                }
                if (f && f.contentWindow) {
                  // v101: pehle opponent ka move frame me replay hone do, uske baad turn do.
                  // Warna input unlock move aane se pehle ho jata tha aur ghalat symbol banta tha.
                  clearTimeout(window.__gwFrameTurnSyncTimer);
                  window.__gwFrameTurnSyncTimer = setTimeout(() => {
                    const latest = gwTurnStateCache;
                    if (!latest || !f || !f.contentWindow) return;
                    const latestSlot = gwSlotOfState(latest);
                    if (latestSlot && latestSlot !== activeSlot) return;
                    f.contentWindow.postMessage({
                      gwType: "GW_TURN_CHANGE",
                      turn: isAiSlotTurn ? "ai" : (isMyT ? "player" : "opponent"),
                      roleTurn: activeSlot,
                      isAiSeat: isAiSlotTurn,
                      turnDeviceId: st.turnDeviceId || "",
                      turnHolderName: holderName,
                      _fromRemote: true
                    }, "*");
                  }, 170);
                }
                // In Hybrid matches (2R+2AI or 3R+1AI), Host (p1) drives each AI seat calmly and advances to next seat
                if (isAiSlotTurn && myRole === "p1" && !window.__gwHybridAiTurnBusy) {
                  window.__gwHybridAiTurnBusy = true;
                  const capturedSeq = currentSyncedTurnSeq;
                  const hybridPace = GameWiseMasterAI.computeIdealTurnPacing(activeGameObj);
                  setTimeout(() => {
                    if (f && f.contentWindow && currentSyncedTurnSeq === capturedSeq) {
                      f.contentWindow.postMessage({
                        gwType: "GW_REMOTE_MOVE",
                        payload: { type: "AI_TURN", aiName: holderName, slot: activeSlot, ts: Date.now() }
                      }, "*");
                    }
                    setTimeout(async () => {
                      window.__gwHybridAiTurnBusy = false;
                      if (currentSyncedTurnSeq === capturedSeq && currentSyncedTurnRole === activeSlot && currentGameStateRef) {
                        const rList = GameWiseMasterAI.activeRoster || [];
                        if (rList.length >= 2) {
                          const idx = Math.max(0, rList.findIndex(x => x.slot === activeSlot));
                          const nxt = rList[(idx + 1) % rList.length];
                          await update(currentGameStateRef, {
                            turn: nxt.slot,
                            turnRole: nxt.slot,
                            turnSeq: capturedSeq + 1,
                            turnIsAI: Boolean(nxt.isAI),
                            turnUid: nxt.uid || "",
                            turnDeviceId: nxt.deviceId || "",
                            turnHolderName: nxt.name || opponentName,
                            turnUpdatedAt: Date.now()
                          }).catch(() => {});
                        }
                      }
                    }, Math.max(1200, hybridPace.turnStepDelayMs));
                  }, Math.max(550, hybridPace.aiThinkMs));
                }
              }
              if (f && f.contentWindow) {
                f.contentWindow.postMessage({ gwType: "GW_REMOTE_SCORE", score: oppSc }, "*");
              }
            }
          });

          const roomJoinedAtTs = Date.now() - 3000;
          const processedMoveKeys = new Set();
          currentCustomSyncRef = query(ref(db, `game_rooms/${roomId}/moves`), limitToLast(25));
          onValue(currentCustomSyncRef, (snap) => {
            if (snap.exists()) {
              snap.forEach(c => {
                const mv = c.val();
                if (!mv || processedMoveKeys.has(c.key)) return;
                if (Number(mv.ts || 0) < roomJoinedAtTs) return;
                processedMoveKeys.add(c.key);
                if (!(mv.payload && mv.payload.__gwMirrorTap)) {
                  // Referee ke liye: move commit hua par turn advance nahi hua?
                  gwLastMoveInfo = { ts: Number(mv.ts) || 0, role: String(mv.senderRole || ""), key: c.key };
                }
                if (mv.senderUid !== currentUserUid && mv.senderRole !== myRole) {
                  if (f && f.contentWindow) {
                    f.contentWindow.postMessage({ gwType: "GW_REMOTE_MOVE", payload: mv.payload }, "*");
                  }
                }
              });
            }
          });
        }
        return;
      }

      if (game.id === "tictactoe") {
        const mySymbol = myRole === "p1" ? "❌" : "⭕";
        const oppSymbol = myRole === "p1" ? "⭕" : "❌";

        stage.innerHTML = `
          <div class="text-center space-y-3 no-select">
            <div class="inline-flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1 rounded-full text-xs">
              <span>You: <b>${mySymbol}</b></span>
              <span class="text-slate-600">|</span>
              <span>${escapeHTML(opponentName)}: <b>${oppSymbol}</b></span>
            </div>
            <p id="tttStatus" class="text-sm font-extrabold text-sky-400">Syncing...</p>
            <div id="tttGrid" class="grid grid-cols-3 gap-2.5 w-64 h-64 mx-auto"></div>
            <button type="button" id="tttRestartBtn" class="text-xs bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-slate-300 cursor-pointer">${escapeHTML(t("rematch"))}</button>
          </div>
        `;

        const grid = document.getElementById("tttGrid");
        const statusEl = document.getElementById("tttStatus");
        let localState = { board: Array(9).fill(""), turn: "p1", winner: "" };

        function renderSyncedTTT() {
          const b = localState.board || Array(9).fill("");
          grid.innerHTML = b.map((cell, i) => `
            <button type="button" onclick="playSyncedTTT(${i})" class="bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-xl text-3xl font-extrabold flex items-center justify-center transition active:scale-95 cursor-pointer">${cell || ""}</button>
          `).join("");

          if (localState.winner) {
            if (localState.winner === "draw") {
              statusEl.innerText = t("matchDraw");
              statusEl.className = "text-sm font-extrabold text-amber-400";
            } else if (localState.winner === myRole) {
              statusEl.innerText = t("youWon");
              statusEl.className = "text-sm font-extrabold text-emerald-400";
            } else {
              statusEl.innerText = `😢 ${escapeHTML(opponentName)} Won!`;
              statusEl.className = "text-sm font-extrabold text-rose-400";
            }
          } else if (localState.turn === myRole) {
            statusEl.innerText = `${t("yourTurn")} (${mySymbol})`;
            statusEl.className = "text-sm font-extrabold text-emerald-400";
          } else {
            statusEl.innerText = botFlag ? `🔴 AI Turn (${oppSymbol})` : `🔴 ${escapeHTML(opponentName)} Turn (${oppSymbol})`;
            statusEl.className = "text-sm font-extrabold text-rose-400";
          }
        }

        function checkTTTWinner(b, sym) {
          return [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]].some(w => w.every(idx => b[idx] === sym));
        }

        if (botFlag) {
          renderSyncedTTT();
          window.playSyncedTTT = function(i) {
            if (localState.board[i] || localState.winner || localState.turn !== "p1") return;
            localState.board[i] = "❌";
            if (checkTTTWinner(localState.board, "❌")) {
              localState.winner = "p1";
              renderSyncedTTT();
              handleMatchOutcomeTriggered(currentUserUid, playerName, false);
              return;
            } else if (!localState.board.includes("")) {
              localState.winner = "draw";
              renderSyncedTTT();
              handleMatchOutcomeTriggered("", "", true);
              return;
            } else {
              localState.turn = "p2";
            }
            renderSyncedTTT();

            if (!localState.winner && localState.turn === "p2") {
              setTimeout(() => {
                const pick = chooseSmartBotMove(localState.board, "⭕", "❌");
                if (pick !== -1) {
                  localState.board[pick] = "⭕";
                  if (checkTTTWinner(localState.board, "⭕")) {
                    localState.winner = "p2";
                    renderSyncedTTT();
                    handleMatchOutcomeTriggered("bot_uid", opponentName, false);
                    return;
                  } else if (!localState.board.includes("")) {
                    localState.winner = "draw";
                    renderSyncedTTT();
                    handleMatchOutcomeTriggered("", "", true);
                    return;
                  } else {
                    localState.turn = "p1";
                  }
                  renderSyncedTTT();
                }
              }, 850);
            }
          };
          document.getElementById("tttRestartBtn").onclick = () => {
            localState = { board: Array(9).fill(""), turn: "p1", winner: "" };
            renderSyncedTTT();
          };
        } else {
          currentGameStateRef = ref(db, `game_rooms/${roomId}/state`);
          onValue(currentGameStateRef, (snap) => {
            if (snap.exists()) {
              const data = snap.val();
              const normalizedBoard = Array(9).fill("");
              if (data.board) {
                for (let k = 0; k < 9; k++) normalizedBoard[k] = data.board[k] || "";
              }
              localState = {
                board: normalizedBoard,
                turn: data.turn || "p1",
                winner: data.winner || ""
              };
              renderSyncedTTT();
            }
          });

          window.playSyncedTTT = async function(i) {
            if (localState.board[i] || localState.winner || localState.turn !== myRole) return;
            let winnerVal = "";
            let playable = false;
            // v62.1: move atomic hai — turn aur khaali cell transaction ke andar
            // verify hote hain, is liye dono players ek saath nahi khel sakte.
            await runTransaction(currentGameStateRef, (st) => {
              if (!st || typeof st !== "object") return st;
              if (st.winner) return undefined;
              if (String(st.turn || "p1") !== myRole) return undefined;
              const b = Array.isArray(st.board) ? st.board.slice() : Array(9).fill("");
              if (b[i]) return undefined;
              b[i] = mySymbol;
              if (checkTTTWinner(b, mySymbol)) winnerVal = myRole;
              else if (!b.includes("")) winnerVal = "draw";
              st.board = b;
              st.turn = myRole === "p1" ? "p2" : "p1";
              st.winner = winnerVal;
              st.turnSeq = (Number(st.turnSeq) || 0) + 1;
              st.turnUpdatedAt = Date.now();
              playable = true;
              return st;
            }).catch(() => null);
            if (!playable) return;
            if (winnerVal === myRole) {
              handleMatchOutcomeTriggered(currentUserUid, playerName, false);
            } else if (winnerVal === "draw") {
              handleMatchOutcomeTriggered("", "", true);
            }
          };

          document.getElementById("tttRestartBtn").onclick = async () => {
            await set(currentGameStateRef, {
              board: Array(9).fill(""),
              turn: "p1",
              winner: "",
              p1Score: 0,
              p2Score: 0
            });
          };
        }
      } else {
        let myScore = 0;
        let botScore = 0;
        let lastDotPos = { top: 40, left: 45 };

        stage.innerHTML = `
          <div class="text-center space-y-3 w-full max-w-sm no-select">
            <div class="flex justify-between text-xs font-bold bg-slate-900 border border-slate-800 px-4 py-2.5 rounded-xl">
              <span class="text-emerald-400">You: <b id="tScore">0</b></span>
              <span class="text-pink-400">${escapeHTML(opponentName)}: <b id="oppScore">0</b></span>
            </div>
            <div class="relative w-full h-64 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <button type="button" id="targetDot" onclick="hitSyncedTarget()" class="absolute w-12 h-12 rounded-full bg-emerald-500 shadow-lg font-bold text-slate-950 transition-all active:scale-90 cursor-pointer" style="top:40%;left:45%">🎯</button>
            </div>
          </div>
        `;

        if (!botFlag) {
          currentGameStateRef = ref(db, `game_rooms/${roomId}/state`);
          onValue(currentGameStateRef, (snap) => {
            if (snap.exists()) {
              const st = snap.val();
              const oppSc = myRole === "p1" ? (st.p2Score || 0) : (st.p1Score || 0);
              document.getElementById("oppScore").innerText = oppSc;
            }
          });
        } else {
          if (botPaceTimer) clearInterval(botPaceTimer);
          // Adaptive AI pacing so real players enjoy a competitive, balanced match
          botPaceTimer = setInterval(() => {
            const modalClosed = document.getElementById("gameModal").classList.contains("hidden");
            if (modalClosed || !isBotMatch) {
              clearInterval(botPaceTimer);
              return;
            }
            const competitiveTarget = Math.max(botScore + 1, myScore + (Math.random() < 0.4 ? 1 : 0));
            if (botScore < competitiveTarget && Math.random() < 0.82) {
              botScore++;
              const oppEl = document.getElementById("oppScore");
              if (oppEl) oppEl.innerText = botScore;
              if (botScore >= 15) {
                clearInterval(botPaceTimer);
                handleMatchOutcomeTriggered("bot_uid", opponentName, false);
              }
            }
          }, 950);
        }

        window.hitSyncedTarget = function() {
          myScore++;
          document.getElementById("tScore").innerText = myScore;
          const dot = document.getElementById("targetDot");
          let nextTop = Math.floor(12 + Math.random() * 70);
          let nextLeft = Math.floor(12 + Math.random() * 72);
          if (Math.hypot(nextTop - lastDotPos.top, nextLeft - lastDotPos.left) < 22) {
            nextTop = ((nextTop + 28) % 68) + 12;
            nextLeft = ((nextLeft + 30) % 68) + 12;
          }
          lastDotPos = { top: nextTop, left: nextLeft };
          dot.style.top = nextTop + "%";
          dot.style.left = nextLeft + "%";

          if (!botFlag && currentGameStateRef) {
            const field = myRole === "p1" ? "p1Score" : "p2Score";
            update(currentGameStateRef, { [field]: myScore });
          }
          if (myScore >= 15) {
            handleMatchOutcomeTriggered(currentUserUid, playerName, false);
          }
        };
      }
    }

    // ==================== GLOBAL & HINDI CHAT (24H AUTO-DELETE) + GOLDEN ADMIN STATUS ====================
    const CHAT_EXPIRE_MS = 24 * 60 * 60 * 1000; // 24 hours auto-delete window
    let currentChatListenerRef = null;
    let chatAutoPurgeInterval = null;

    function purgeExpiredChatMessages(roomKey) {
      if (!roomKey) return;
      get(ref(db, `lounge_chat/${roomKey}`)).then((snap) => {
        if (!snap || !snap.exists()) return;
        const now = Date.now();
        snap.forEach(child => {
          const m = child.val();
          const msgTs = Number(m && m.ts) || 0;
          if (!m || !msgTs || (now - msgTs >= CHAT_EXPIRE_MS)) {
            remove(ref(db, `lounge_chat/${roomKey}/${child.key}`)).catch(() => {});
          }
        });
      }).catch(() => {});
    }

    function scheduleGlobalChatAutoPurge() {
      if (chatAutoPurgeInterval) return;
      purgeExpiredChatMessages("hindi");
      purgeExpiredChatMessages("global");
      chatAutoPurgeInterval = setInterval(() => {
        purgeExpiredChatMessages("hindi");
        purgeExpiredChatMessages("global");
      }, 10 * 60 * 1000);
    }

    function listenToLoungeChat() {
      scheduleGlobalChatAutoPurge();
      if (currentChatListenerRef) off(currentChatListenerRef);
      currentChatListenerRef = query(ref(db, `lounge_chat/${currentChatRoom}`), limitToLast(60));
      onValue(currentChatListenerRef, (snap) => {
        const box = document.getElementById("loungeMessages");
        if (!snap.exists()) {
          box.innerHTML = `<p class="text-center text-xs text-slate-500 mt-10">No messages yet. Say Hi! 👋</p>`;
          return;
        }
        const now = Date.now();
        const html = [];
        snap.forEach(child => {
          const m = child.val();
          if (!m) return;
          const msgTs = Number(m.ts) || 0;
          // Auto-delete any message older than 24 hours from Global & Hindi chat
          if (!msgTs || (now - msgTs >= CHAT_EXPIRE_MS)) {
            remove(ref(db, `lounge_chat/${currentChatRoom}/${child.key}`)).catch(() => {});
            return;
          }
          const isMe = m.uid === currentUserUid;
          const badgeHtml = getPublicRoleBadgeHtml("", m.roleBadge || "", Boolean(m.isVerifiedBadge), true);
          const liveP = (latestOnlineList || []).find(x => x && x.uid === m.uid);
          const isFr = Boolean(myFriendsMap[m.uid]);
          const senderAv = sanitizeSafeAvatarUrl((liveP && liveP.avatarUrl) || m.avatarUrl || "");
          const hideAv = Boolean(liveP && liveP.hideProfileFromStrangers === true && !isFr && !isMe);
          const showAv = Boolean(senderAv && !hideAv);
          const initChar = escapeHTML((String(m.user || "P").trim().charAt(0) || "P").toUpperCase());
          const avatarCircleBtn = m.uid ? `
            <button type="button" onclick="openChatProfileRing(event, this)" data-uid="${escapeHTML(m.uid)}" data-name="${escapeHTML(m.user || "Player")}" data-avatar="${escapeHTML(senderAv)}" data-role="${escapeHTML(m.roleBadge || "player")}" data-verified="${m.isVerifiedBadge ? '1' : '0'}" title="View Profile" class="w-7 h-7 rounded-full p-[1.5px] bg-gradient-to-tr from-sky-400/80 via-indigo-400/80 to-fuchsia-400/80 shrink-0 cursor-pointer hover:scale-105 active:scale-95 transition-transform">
              <div class="w-full h-full rounded-full bg-slate-900 text-white text-[10px] font-black flex items-center justify-center overflow-hidden">
                ${showAv ? `<img src="${escapeHTML(senderAv)}" alt="" class="w-full h-full object-cover" />` : initChar}
              </div>
            </button>
          ` : '';
          html.push(`
            <div class="flex items-end gap-2 ${isMe ? 'justify-end' : 'justify-start'}">
              ${!isMe ? avatarCircleBtn : ''}
              <div class="flex flex-col ${isMe ? 'items-end' : 'items-start'} max-w-[78%]">
                <div class="flex items-center gap-1.5 mb-0.5">
                  <span class="text-[10px] ${m.roleBadge === 'admin' ? 'text-amber-300 font-bold' : 'text-slate-400'} flex items-center gap-0.5">${escapeHTML(m.user || "Player")} ${badgeHtml}</span>
                  ${!isMe && m.uid && !isFr ? `<button type="button" onclick="sendFriendRequest('${escapeHTML(m.uid)}', '${escapeHTML(m.user)}')" class="text-[9px] text-pink-400 hover:underline">+Add</button>` : ''}
                </div>
                <div class="px-3 py-2 rounded-2xl w-fit max-w-full text-xs break-words ${isMe ? 'bg-indigo-600 text-white rounded-br-none' : 'bg-slate-800 text-slate-100 rounded-bl-none'}">
                  ${cleanText(m.text)}
                </div>
              </div>
              ${isMe ? avatarCircleBtn : ''}
            </div>
          `);
        });
        if (!html.length) {
          box.innerHTML = `<p class="text-center text-xs text-slate-500 mt-10">No active messages in the last 24h. Say Hi! 👋</p>`;
          return;
        }
        box.innerHTML = html.join("");
        box.scrollTop = box.scrollHeight;
      });
    }

    window.switchChatRoom = function(room) {
      currentChatRoom = room;
      document.getElementById("chat-btn-hindi").className = room === "hindi"
        ? "text-xs font-bold px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 transition cursor-pointer"
        : "text-xs font-bold px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 transition cursor-pointer";
      document.getElementById("chat-btn-global").className = room === "global"
        ? "text-xs font-bold px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 transition cursor-pointer"
        : "text-xs font-bold px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 transition cursor-pointer";
      listenToLoungeChat();
    };

    window.sendLoungeMessage = function(e) {
      e.preventDefault();
      const input = document.getElementById("loungeInput");
      const rawText = input.value.trim();
      if (!rawText || !currentUserUid) return;
      const modRes = moderateOutgoingChatText(rawText);
      if (!modRes.allowed) { input.value = ""; return; }
      const text = modRes.text;
      const myRoleB = isOwnerVerified ? "admin" : ((devGoogleProfile && devGoogleProfile.email) ? "dev" : "player");
      const myVerB = isOwnerVerified || Boolean(devGoogleProfile && devGoogleProfile.email && isEmailVerifiedDeveloper(devGoogleProfile.email));
      push(ref(db, `lounge_chat/${currentChatRoom}`), {
        uid: currentUserUid,
        user: playerName,
        avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
        roleBadge: myRoleB,
        isVerifiedBadge: myVerB,
        text: text,
        ts: Date.now()
      });
      input.value = "";
    };

    window.sendQuickText = function(txt) {
      if (!currentUserUid) return;
      const myRoleB = isOwnerVerified ? "admin" : ((devGoogleProfile && devGoogleProfile.email) ? "dev" : "player");
      const myVerB = isOwnerVerified || Boolean(devGoogleProfile && devGoogleProfile.email && isEmailVerifiedDeveloper(devGoogleProfile.email));
      push(ref(db, `lounge_chat/${currentChatRoom}`), {
        uid: currentUserUid,
        user: playerName,
        avatarUrl: sanitizeSafeAvatarUrl(gwPlayerAvatarUrl),
        roleBadge: myRoleB,
        isVerifiedBadge: myVerB,
        text: txt,
        ts: Date.now()
      });
    };

    function renderStatuses(items) {
      const container = document.getElementById("statusList");
      const fallback = [
        { user: "Admin Verified", isAdmin: true, authorEmail: OWNER_EMAIL, text: "Welcome to GameWise. Pick a game and jump into a match." }
      ];
      const rawList = items.length ? items : fallback;
      // Pin Golden Admin Status cards first so Admin posts always stand out!
      const isAdminStatus = (s) => Boolean(
        s && (s.isAdmin === true || String(s.authorEmail || "").toLowerCase() === OWNER_EMAIL || s.user === "Arvind_Owner" || s.user === "Admin Verified")
      );
      const displayList = [...rawList].sort((a, b) => Number(isAdminStatus(b)) - Number(isAdminStatus(a)));
      const colors = ["gw-status-card", "gw-status-card", "gw-status-card"];

      container.innerHTML = displayList.map((s, idx) => {
        if (isAdminStatus(s)) {
          return `
            <div class="shrink-0 w-56 rounded-2xl p-3.5 gw-admin-status-card flex flex-col justify-between">
              <div class="space-y-1.5">
                <div class="flex items-center justify-between gap-1">
                  <span class="inline-flex items-center gap-1 text-[10px] font-extrabold bg-slate-950/90 text-amber-300 px-2.5 py-0.5 rounded-full shadow-sm">
                    ${escapeHTML(s.user === "Arvind_Owner" ? "Admin Verified" : (s.user || "Admin Verified"))} <span class="gw-verified-tick gw-verified-tick-gold">✓</span>
                  </span>
                  <span class="text-[9px] font-black uppercase tracking-wider text-slate-900/80">ADMIN</span>
                </div>
                <p class="text-xs font-extrabold text-slate-950 leading-snug break-words">${cleanText(s.text)}</p>
              </div>
            </div>
          `;
        }
        return `
          <div class="shrink-0 w-48 rounded-2xl p-3.5 ${colors[idx % colors.length]} flex flex-col justify-between">
            <div>
              <span class="text-[10px] font-extrabold bg-black/30 text-white gw-force-white px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                @${escapeHTML(s.user)} ${getPublicRoleBadgeHtml(s.authorEmail || "", s.roleBadge || "", Boolean(s.isVerifiedBadge), true)}
              </span>
              <p class="text-xs font-semibold text-white gw-force-white mt-2 leading-snug break-words">${cleanText(s.text)}</p>
            </div>
          </div>
        `;
      }).join("");
    }

    window.openStatusModal = () => document.getElementById("statusModal").classList.remove("hidden");
    window.closeStatusModal = () => document.getElementById("statusModal").classList.add("hidden");

    window.addNewStatus = function() {
      const val = document.getElementById("statusInput").value.trim();
      if (!val || !currentUserUid) return;
      const myRoleB = isOwnerVerified ? "admin" : ((devGoogleProfile && devGoogleProfile.email) ? "dev" : "player");
      const myVerB = isOwnerVerified || Boolean(devGoogleProfile && devGoogleProfile.email && isEmailVerifiedDeveloper(devGoogleProfile.email));
      push(ref(db, "statuses"), {
        user: isOwnerVerified ? (devGoogleProfile?.name || "Admin Verified") : playerName,
        isAdmin: Boolean(isOwnerVerified),
        authorEmail: (devGoogleProfile && devGoogleProfile.email) || "",
        roleBadge: myRoleB,
        isVerifiedBadge: myVerB,
        text: val,
        ts: Date.now()
      });
      document.getElementById("statusInput").value = "";
      closeStatusModal();
      showToast(isOwnerVerified ? "Admin status posted live." : "Status posted live.");
    };

    // ==================== GMAIL-PROTECTED DEVELOPER STUDIO ====================
    window.toggleDevInputType = function() {
      const type = document.getElementById("devSubmitType").value;
      document.getElementById("devUrlBox").classList.toggle("hidden", type !== "url");
      document.getElementById("devCodeBox").classList.toggle("hidden", type !== "code");
    };

    let lastVerifiedHostedSdkUrl = "";
    const GAMEWISE_SDK_TAG = "<" + 'script src="https://anmolmandal294-eng.github.io/Gamewise-/gamewise-sdk.js"><' + "/script>";

    function hasGameWiseSdkInCode(htmlStr) {
      const s = String(htmlStr || "");
      return /gamewise-sdk\.js|GameWiseSDK|GameWiseSync/i.test(s);
    }

    function updateStudioSdkBadge() {
      const badge = document.getElementById("studioSdkStatusBadge");
      if (!badge) return;
      const type = document.getElementById("devSubmitType").value;
      if (type === "code") {
        const ok = hasGameWiseSdkInCode(document.getElementById("devGameCode").value);
        badge.innerText = ok ? "✅ SDK v3.5 Integrated" : "⚡ Auto-SDK will inject on Upload";
        badge.className = ok ? "text-[10px] font-extrabold text-emerald-400 shrink-0 ml-2" : "text-[10px] font-extrabold text-sky-300 shrink-0 ml-2";
      } else {
        const urlVal = document.getElementById("devGameUrl").value.trim();
        const ok = Boolean(urlVal && lastVerifiedHostedSdkUrl === urlVal);
        badge.innerText = ok ? "✅ Hosted SDK v3.5 Verified" : "🤖 Auto-AI Ready (Preview Optional)";
        badge.className = ok ? "text-[10px] font-extrabold text-emerald-400 shrink-0 ml-2" : "text-[10px] font-extrabold text-sky-300 shrink-0 ml-2";
      }
    }

    window.copyGameWiseSdkSnippet = function() {
      const tag = "<" + 'script src="https://anmolmandal294-eng.github.io/Gamewise-/gamewise-sdk.js"><' + "/script>";
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(tag).then(() => {
          showToast("📋 GameWise SDK script tag copied! Paste inside head.");
        }).catch(() => showToast("📋 Copy: " + tag));
      } else {
        showToast("📋 Copy: " + tag);
      }
    };

    window.autoInjectGameWiseSDK = function() {
      const codeEl = document.getElementById("devGameCode");
      if (!codeEl) return;
      let raw = codeEl.value.trim();
      if (!raw) {
        showToast("Paste your HTML game code first.");
        return;
      }
      if (hasGameWiseSdkInCode(raw)) {
        updateStudioSdkBadge();
        showToast("The GameWise SDK is already included.");
        return;
      }
      if (/<head[^>]*>/i.test(raw)) {
        raw = raw.replace(/<head[^>]*>/i, function(match) { return match + "\n  " + GAMEWISE_SDK_TAG; });
      } else if (/<html[^>]*>/i.test(raw)) {
        raw = raw.replace(/<html[^>]*>/i, function(match) { return match + "<head>\n  " + GAMEWISE_SDK_TAG + "\n</head>"; });
      } else {
        raw = "<!DOCTYPE html>\n<html>\n<head>\n  " + GAMEWISE_SDK_TAG + "\n</head>\n<body>\n" + raw + "\n</body>\n</html>";
      }
      codeEl.value = raw;
      updateCodeSizeCounter();
      updateStudioSdkBadge();
      showToast("⚡ GameWise SDK v2.0 auto-injected successfully!");
    };

    document.getElementById("devGameCode").addEventListener("input", updateStudioSdkBadge);
    document.getElementById("devGameUrl").addEventListener("input", updateStudioSdkBadge);

    window.submitDeveloperGame = function(e) {
      e.preventDefault();
      if (!devGoogleProfile || !devGoogleProfile.email || !String(devGoogleProfile.email).toLowerCase().endsWith("@gmail.com")) {
        showToast("🔒 Verified @gmail.com login required to submit games!");
        return;
      }
      if (!currentUserUid) return;

      const titleInput = document.getElementById("devGameTitle");
      const title = (titleInput && titleInput.value.trim()) || "";
      if (!title) {
        showToast("Enter a game title first.");
        if (titleInput) titleInput.focus();
        return;
      }
      const orientEl = document.getElementById("devGameOrientation");
      const orientation = (orientEl && orientEl.value) || "auto";
      const catEl = document.getElementById("devGameCategory");
      const category = (catEl && catEl.value) || "Arcade";
      const type = document.getElementById("devSubmitType").value;
      const url = document.getElementById("devGameUrl").value.trim();
      let code = document.getElementById("devGameCode").value.trim();

      if (type === "url") {
        if (!url.startsWith("https://")) {
          showToast("⚠️ Valid HTTPS URL required!");
          return;
        }
      }
      if (type === "code") {
        if (!code || new Blob([code]).size > 600 * 1024) {
          showToast("⚠️ Valid HTML code required (max 600 KB).");
          return;
        }
        // Automatically integrate GameWise SDK v3.5 if developer didn't include it yet
        if (!hasGameWiseSdkInCode(code)) {
          if (/<head[^>]*>/i.test(code)) {
            code = code.replace(/<head[^>]*>/i, function(m) { return m + "\n  " + GAMEWISE_SDK_TAG; });
          } else if (/<html[^>]*>/i.test(code)) {
            code = code.replace(/<html[^>]*>/i, function(m) { return m + "<head>\n  " + GAMEWISE_SDK_TAG + "\n</head>"; });
          } else {
            code = "<!DOCTYPE html>\n<html>\n<head>\n  " + GAMEWISE_SDK_TAG + "\n</head>\n<body>\n" + code + "\n</body>\n</html>";
          }
          document.getElementById("devGameCode").value = code;
          updateCodeSizeCounter();
          updateStudioSdkBadge();
        }
      }

      const newItem = {
        title,
        category,
        orientation,
        maxPlayers: getGameCapacity({ title, category, orientation, code, maxPlayers: document.getElementById("devGameMaxPlayers")?.value }),
        author: isOwnerVerified ? "Admin Verified" : (devGoogleProfile.name || playerName),
        authorEmail: devGoogleProfile.email,
        authorUid: devGoogleProfile.uid || currentUserUid || "",
        verifiedGmail: true,
        iconData: selectedStudioIconData || "",
        url: type === "url" ? url : "",
        code: type === "code" ? code : "",
        ts: Date.now()
      };

      push(ref(db, "pending_games"), newItem).then((createdRef) => {
        const existsAlready = pendingGamesList.some(item => item.key === createdRef.key);
        if (!existsAlready) {
          pendingGamesList = [{ key: createdRef.key, ...newItem }, ...pendingGamesList];
          const pendingStatEl = document.getElementById("adminStatPending");
          if (pendingStatEl) pendingStatEl.innerText = pendingGamesList.length;
          renderApprovalQueue(pendingGamesList);
          refreshDeveloperProfileWindow();
          updateDeveloperAndOwnerUI();
        }
        document.getElementById("devGameTitle").value = "";
        document.getElementById("devGameUrl").value = "";
        clearStudioIconSelection();
        showToast("Game submitted. It is now waiting for approval.");
      }).catch((err) => {
        console.error("pending_games push error:", err);
        showToast(`⚠️ Submit error (${err.code || "permission"}): ${err.message}`);
      });
    };

    applyThemeMode(currentThemeMode);
    applyTranslations();
    const _cachedCards = loadCachedGameCards();
    if (_cachedCards.length) {
      communityGamesList = _cachedCards;
      approvedGamesLoaded = true;
    }
    rebuildAllLiveGames();
    if (_cachedCards.length && typeof window.__gwNotifyGamesReady === "function") {
      window.__gwNotifyGamesReady();
    }
    renderMyFriends();
    renderOnlinePlayers([]);

    let pendingGamesListenerAttached = false;
    function attachPendingGamesListener() {
      if (pendingGamesListenerAttached) return;
      if (!auth.currentUser && !currentUserUid) return;
      pendingGamesListenerAttached = true;
      onValue(ref(db, "pending_games"), (snap) => {
        const list = [];
        if (snap && snap.exists()) {
          snap.forEach(child => {
            const val = child.val();
            if (val && typeof val === "object" && !processedPendingKeys.has(child.key)) {
              list.push({
                key: child.key,
                title: String(val.title || "Untitled Game"),
                category: String(val.category || "Arcade"),
                orientation: String(val.orientation || "auto"),
                maxPlayers: Number(val.maxPlayers) || 2,
                author: String(val.author || "Developer"),
                authorEmail: String(val.authorEmail || ""),
                authorUid: String(val.authorUid || ""),
                iconData: String(val.iconData || ""),
                url: String(val.url || ""),
                code: String(val.code || ""),
                ts: Number(val.ts) || 0
              });
            }
          });
        }
        list.sort((a, b) => b.ts - a.ts);
        pendingGamesList = list;
        const pendingStatEl = document.getElementById("adminStatPending");
        if (pendingStatEl) pendingStatEl.innerText = list.length;
        renderApprovalQueue(list);
        refreshDeveloperProfileWindow();
        updateDeveloperAndOwnerUI();
      }, (err) => {
        console.error("pending_games read error:", err);
        if (isOwnerVerified) {
          showToast("⚠️ Could not submit game right now. Please try again.");
        }
      });
    }

    // ==================== GAME ICON ENGINE (1:1 FULL FIT, ZERO CROPPING, AUTO-COMPRESS <= 32 KB) ====================
    const MAX_RAW_ICON_BYTES = 500 * 1024;     // 500 KB max input file size
    const MAX_STORED_ICON_BYTES = 32 * 1024;   // <= 32 KB compact cloud payload

    function compressIconFileToDataUrl(file) {
      return new Promise((resolve, reject) => {
        if (!file) return reject(new Error("No file"));
        if (file.size > MAX_RAW_ICON_BYTES) {
          return reject(new Error("Icons must be 500 KB or smaller. Choose a smaller image."));
        }
        const reader = new FileReader();
        reader.onload = function(ev) {
          const img = new Image();
          img.onload = function() {
            const sizes = [224, 176, 144];
            let bestUrl = "";

            for (let sIdx = 0; sIdx < sizes.length; sIdx++) {
              const targetSize = sizes[sIdx];
              const canvas = document.createElement("canvas");
              canvas.width = targetSize;
              canvas.height = targetSize;
              const ctx = canvas.getContext("2d");
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = "high";
              ctx.clearRect(0, 0, targetSize, targetSize);

              // Preserve 100% of original icon inside 1:1 square with small safe padding (zero edge clipping!)
              const pad = Math.round(targetSize * 0.03);
              const usable = targetSize - pad * 2;
              const ratio = Math.min(usable / img.width, usable / img.height);
              const drawW = Math.max(1, Math.round(img.width * ratio));
              const drawH = Math.max(1, Math.round(img.height * ratio));
              const offsetX = Math.floor((targetSize - drawW) / 2);
              const offsetY = Math.floor((targetSize - drawH) / 2);

              // Test WebP support first (preserves clean transparency!)
              ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
              let mime = "image/webp";
              let testUrl = canvas.toDataURL("image/webp", 0.86);
              if (!testUrl.startsWith("data:image/webp")) {
                // Clean dark slate backdrop for JPEG fallback so transparent PNGs never turn harsh pitch black
                ctx.fillStyle = "#0f172a";
                ctx.fillRect(0, 0, targetSize, targetSize);
                ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
                mime = "image/jpeg";
                testUrl = canvas.toDataURL(mime, 0.86);
              }

              let quality = 0.86;
              while (new Blob([testUrl]).size > MAX_STORED_ICON_BYTES && quality > 0.42) {
                quality = Number((quality - 0.09).toFixed(2));
                testUrl = canvas.toDataURL(mime, quality);
              }

              bestUrl = testUrl;
              if (new Blob([bestUrl]).size <= MAX_STORED_ICON_BYTES) {
                return resolve(bestUrl);
              }
            }

            if (bestUrl && new Blob([bestUrl]).size <= MAX_STORED_ICON_BYTES) {
              return resolve(bestUrl);
            }
            return reject(new Error("This icon is still over 32 KB after compression. Try a simpler image."));
          };
          img.onerror = () => reject(new Error("Invalid image file."));
          img.src = ev.target.result;
        };
        reader.onerror = () => reject(new Error("File read failed."));
        reader.readAsDataURL(file);
      });
    }

    window.handleStudioIconUpload = async function(event) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try {
        document.getElementById("devIconStatusText").innerText = "Processing & optimizing icon...";
        const compressed = await compressIconFileToDataUrl(file);
        const uploaded = await uploadCompressedIconToCloudinary(compressed);
        selectedStudioIconData = uploaded.url;
        const kb = (new Blob([compressed]).size / 1024).toFixed(1);
        document.getElementById("devIconPreviewBox").innerHTML = `<img src="${escapeHTML(uploaded.url)}" alt="Icon" class="w-full h-full object-contain bg-slate-950 p-0.5 rounded-xl" />`;
        document.getElementById("devIconStatusText").innerText = uploaded.viaCloudinary
          ? `✅ Icon optimized & ready (${kb} KB)`
          : `Icon ready (${kb} KB compressed fallback)`;
        showToast(`🖼️ Icon ready (${kb} KB)`);
      } catch (err) {
        event.target.value = "";
        showToast(`⚠️ ${err.message}`);
      }
    };

    window.clearStudioIconSelection = function() {
      selectedStudioIconData = "";
      const inp = document.getElementById("devIconFileInput");
      if (inp) inp.value = "";
      document.getElementById("devIconPreviewBox").innerHTML = "🕹️";
      document.getElementById("devIconStatusText").innerText = "Default icon active (0 KB)";
    };

    window.openEditGameIconModal = function(pathType, idOrKey) {
      let item = null;
      if (pathType === "pending_games") {
        item = pendingGamesList.find(g => g.key === idOrKey);
      } else if (pathType === "approved_games") {
        item = communityGamesList.find(g => g.id === idOrKey);
      } else if (pathType === "rejected_games") {
        item = rejectedGamesMap[idOrKey] ? { key: idOrKey, ...rejectedGamesMap[idOrKey] } : null;
      }
      if (!item) return;
      editingIconContext = { pathType, idOrKey, newIconData: item.iconData || "" };
      document.getElementById("editIconGameLabel").innerText = `Game: ${item.title}`;
      document.getElementById("editModalIconPreview").innerHTML = item.iconData
        ? `<img src="${escapeHTML(item.iconData)}" alt="Icon" class="w-full h-full object-contain bg-slate-950 p-0.5 rounded-xl" />`
        : "🕹️";
      document.getElementById("editModalIconMeta").innerText = item.iconData
        ? `Current icon: ${(new Blob([item.iconData]).size / 1024).toFixed(1)} KB`
        : "No custom icon yet (Max 500 KB)";
      document.getElementById("devIconEditModal").classList.remove("hidden");
    };

    window.closeDevIconEditModal = function() {
      document.getElementById("devIconEditModal").classList.add("hidden");
      editingIconContext = { pathType: "", idOrKey: "", newIconData: "" };
    };

    window.handleEditModalIconFile = async function(event) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try {
        document.getElementById("editModalIconMeta").innerText = "Optimizing icon...";
        const compressed = await compressIconFileToDataUrl(file);
        const uploaded = await uploadCompressedIconToCloudinary(compressed);
        editingIconContext.newIconData = uploaded.url;
        const kb = (new Blob([compressed]).size / 1024).toFixed(1);
        document.getElementById("editModalIconPreview").innerHTML = `<img src="${escapeHTML(uploaded.url)}" alt="New Icon" class="w-full h-full object-contain bg-slate-950 p-0.5 rounded-xl" />`;
        document.getElementById("editModalIconMeta").innerText = uploaded.viaCloudinary
          ? `✅ Icon ready — Save Icon dabayein!`
          : `New icon ready (${kb} KB • Save Icon dabayein)`;
      } catch (err) {
        event.target.value = "";
        showToast(`⚠️ ${err.message}`);
      }
    };

    window.saveEditedGameIcon = async function() {
      const { pathType, idOrKey, newIconData } = editingIconContext;
      if (!pathType || !idOrKey || !newIconData) {
        showToast("Select a new icon first.");
        return;
      }
      try {
        if (pathType === "rejected_games" && rejectedGamesMap[idOrKey] && rejectedGamesMap[idOrKey].rejectType === "icon") {
          const resubItem = { ...rejectedGamesMap[idOrKey], iconData: newIconData, iconUpdatedAt: Date.now(), ts: Date.now() };
          delete resubItem.rejectType;
          delete resubItem.iconRejected;
          delete resubItem.gameRejected;
          delete resubItem.adminFeedback;
          delete resubItem.rejectedAt;
          await push(ref(db, "pending_games"), resubItem);
          await remove(ref(db, `rejected_games/${idOrKey}`));
          delete rejectedGamesMap[idOrKey];
          refreshDeveloperProfileWindow();
          closeDevIconEditModal();
          showToast("✅ Icon updated & game re-submitted to Admin for approval!");
          return;
        }
        await update(ref(db, `${pathType}/${idOrKey}`), {
          iconData: newIconData,
          iconUpdatedAt: Date.now()
        });
        if (pathType === "rejected_games" && rejectedGamesMap[idOrKey]) {
          rejectedGamesMap[idOrKey].iconData = newIconData;
        } else if (pathType === "pending_games") {
          pendingGamesList = pendingGamesList.map(g => g.key === idOrKey ? { ...g, iconData: newIconData } : g);
        } else if (pathType === "approved_games") {
          communityGamesList = communityGamesList.map(g => g.id === idOrKey ? { ...g, iconData: newIconData } : g);
          allLiveGames = allLiveGames.map(g => g.id === idOrKey ? { ...g, iconData: newIconData } : g);
          rebuildAllLiveGames();
        }
        refreshDeveloperProfileWindow();
        closeDevIconEditModal();
        showToast("Game icon updated.");
      } catch (err) {
        showToast(`⚠️ Icon update error: ${err.message}`);
      }
    };

    onValue(ref(db, "rejected_games"), (snap) => {
      rejectedGamesMap = snap && snap.exists() ? snap.val() : {};
      refreshDeveloperProfileWindow();
    }, () => {});

    attachPendingGamesListener();


    // ==================== ZERO-LOAD SELF-HEALING APP WATCHDOG ====================
    (function initGameWiseWatchdog() {
      let gwWatchdogErrorCount = 0;
      window.GameWiseWatchdog = {
        getStatus: () => ({ healthy: true, caughtErrors: gwWatchdogErrorCount, version: "v60" })
      };

      function healStuckUiState() {
        try {
          const curtain = document.getElementById("gwBootCurtain");
          if (document.body.classList.contains("gw-booting")) {
            document.body.classList.remove("gw-booting");
          }
          if (curtain && curtain.style.display !== "none") {
            curtain.style.display = "none";
          }
          const guard = document.getElementById("customRemoteTurnGuard");
          if (guard && !guard.classList.contains("hidden")) {
            guard.classList.add("hidden");
          }
        } catch (e) {}
      }

      window.addEventListener("error", (ev) => {
        gwWatchdogErrorCount++;
        healStuckUiState();
      });
      window.addEventListener("unhandledrejection", (ev) => {
        gwWatchdogErrorCount++;
        healStuckUiState();
      });
      setInterval(healStuckUiState, 5000);
    })();




    // ==================== NATIVE APP PINCH-ZOOM & GESTURE LOCK ====================
    (function initNativeZoomLock() {
      document.addEventListener("gesturestart", function(e) {
        e.preventDefault();
      }, { passive: false });
      document.addEventListener("touchmove", function(e) {
        if (e.touches && e.touches.length > 1) {
          const lb = document.getElementById("gwDpLightboxModal");
          if (lb && !lb.classList.contains("hidden")) return;
          e.preventDefault();
        }
      }, { passive: false });
    })();

    // ==================== PRIVACY POLICY & ZERO-DB SEPARATE SUPPORT FORM ====================
    // Separate support destination (never uses owner's main admin Gmail)
    const GW_SUPPORT_EMAIL = "";
    const GW_SUPPORT_FORM_URL = "https://docs.google.com/forms/d/e/1FAIpQLSda0cSJqux4HOjNjmNarKbTzJeOLYwA3XQ9Hj0b-z288IrRlA/viewform";

    window.openPrivacyPolicyModal = function() {
      const m = document.getElementById("gwPrivacyPolicyModal");
      if (m) m.classList.remove("hidden");
    };
    window.closePrivacyPolicyModal = function() {
      const m = document.getElementById("gwPrivacyPolicyModal");
      if (m) m.classList.add("hidden");
    };
    window.openSupportModal = function() {
      const fr = document.getElementById("gwSupportGoogleFormFrame");
      if (fr && !fr.getAttribute("src")) {
        fr.setAttribute("src", fr.getAttribute("data-src") || GW_SUPPORT_FORM_URL);
      }
      const m = document.getElementById("gwSupportModal");
      if (m) m.classList.remove("hidden");
    };
    window.closeSupportModal = function() {
      const m = document.getElementById("gwSupportModal");
      if (m) m.classList.add("hidden");
    };
    window.submitSupportForm = function(e) {
      if (e && e.preventDefault) e.preventDefault();
      const cat = (document.getElementById("gwSupportCategory") || {}).value || "Bug Report";
      const nm = ((document.getElementById("gwSupportName") || {}).value || (typeof playerName === "string" ? playerName : "Player")).trim();
      const msg = ((document.getElementById("gwSupportMessage") || {}).value || "").trim();
      if (!msg) { showToast("Please describe your problem first."); return; }

      if (GW_SUPPORT_FORM_URL) {
        window.open(GW_SUPPORT_FORM_URL, "_blank", "noopener,noreferrer");
        window.closeSupportModal();
        showToast("Opening support form...");
        return;
      }
      if (GW_SUPPORT_EMAIL) {
        const subject = encodeURIComponent(`[GameWise Support] ${cat} - ${nm}`);
        const body = encodeURIComponent(`Player: ${nm}
Category: ${cat}

Message:
${msg}
`);
        window.location.href = `mailto:${GW_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
        window.closeSupportModal();
        showToast("Opening your email app to send support request.");
        return;
      }
      showToast("Support destination will be active once configured.");
    };

    // ==================== FULL-SCREEN SETTINGS & PREFERENCES CONTROLLER ====================
    let gwSfxEnabled = safeGetStorage("gw_sfx_enabled_v1") !== "0";
    let gwHapticsEnabled = safeGetStorage("gw_haptics_enabled_v1") !== "0";
    let gwShowOnlineStatus = safeGetStorage("gw_show_online_v1") !== "0";
    let gwLowDataCalls = safeGetStorage("gw_low_data_calls_v1") !== "0";
    let gwLiteMode = safeGetStorage("gw_lite_mode_v1") === "1";

    if (gwLiteMode) document.body.classList.add("gw-lite-mode");
    window.GW_LOW_DATA_CALLS = gwLowDataCalls;

    window.syncSettingsUI = function() {
      const setSw = (id, on) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle("on", Boolean(on));
      };
      setSw("setSwSfx", gwSfxEnabled);
      setSw("setSwHaptics", gwHapticsEnabled);
      setSw("setSwHideStrangers", typeof gwPrivacyHideProfileFromStrangers !== "undefined" ? gwPrivacyHideProfileFromStrangers : false);
      setSw("setSwOnlineStatus", gwShowOnlineStatus);
      setSw("setSwFriendReqs", typeof gwPrivacyBlockFriendReqs !== "undefined" ? !gwPrivacyBlockFriendReqs : true);
      setSw("setSwNotifs", typeof gwNotificationsEnabled !== "undefined" ? gwNotificationsEnabled : true);
      setSw("setSwLowData", gwLowDataCalls);
      setSw("setSwLiteMode", gwLiteMode);

      const thSel = document.getElementById("settingsThemeSelect");
      if (thSel) thSel.value = safeGetStorage("gw_theme_mode") || "dark";
      const lgSel = document.getElementById("settingsLangSelect");
      if (lgSel && typeof currentLang !== "undefined") lgSel.value = currentLang;
    };

    window.openSettingsModal = function() {
      window.syncSettingsUI();
      const m = document.getElementById("gwSettingsModal");
      if (m) m.classList.remove("hidden");
    };

    window.closeSettingsModal = function() {
      const m = document.getElementById("gwSettingsModal");
      if (m) m.classList.add("hidden");
    };

    window.toggleSettingSfx = function() {
      gwSfxEnabled = !gwSfxEnabled;
      safeSetStorage("gw_sfx_enabled_v1", gwSfxEnabled ? "1" : "0");
      window.syncSettingsUI();
      showToast(gwSfxEnabled ? "Sound effects enabled" : "Sound effects muted");
    };

    window.toggleSettingHaptics = function() {
      gwHapticsEnabled = !gwHapticsEnabled;
      safeSetStorage("gw_haptics_enabled_v1", gwHapticsEnabled ? "1" : "0");
      if (gwHapticsEnabled && navigator.vibrate) { try { navigator.vibrate(14); } catch (e) {} }
      window.syncSettingsUI();
      showToast(gwHapticsEnabled ? "Touch vibration enabled" : "Touch vibration disabled");
    };

    window.toggleSettingOnlineVisibility = function() {
      gwShowOnlineStatus = !gwShowOnlineStatus;
      safeSetStorage("gw_show_online_v1", gwShowOnlineStatus ? "1" : "0");
      window.syncSettingsUI();
      if (deviceId && currentUserUid) {
        update(ref(db, `presence/${deviceId}`), { online: gwShowOnlineStatus, ts: Date.now() }).catch(() => {});
      }
      showToast(gwShowOnlineStatus ? "Online status visible" : "Ghost Mode enabled");
    };

    window.toggleSettingLowDataCalls = function() {
      gwLowDataCalls = !gwLowDataCalls;
      window.GW_LOW_DATA_CALLS = gwLowDataCalls;
      safeSetStorage("gw_low_data_calls_v1", gwLowDataCalls ? "1" : "0");
      window.syncSettingsUI();
      showToast(gwLowDataCalls ? "Low-data call mode enabled" : "Standard call quality enabled");
    };

    window.toggleSettingLiteMode = function() {
      gwLiteMode = !gwLiteMode;
      safeSetStorage("gw_lite_mode_v1", gwLiteMode ? "1" : "0");
      document.body.classList.toggle("gw-lite-mode", gwLiteMode);
      window.syncSettingsUI();
      showToast(gwLiteMode ? "Lite Performance Mode ON" : "Lite Performance Mode OFF");
    };

    window.openBlockedPlayersManager = function() {
      const listEl = document.getElementById("gwBlockedPlayersList");
      const m = document.getElementById("gwBlockedPlayersModal");
      if (!listEl || !m) return;
      const entries = Object.keys(blockedUsersMap || {}).filter(k => blockedUsersMap[k]);
      if (!entries.length) {
        listEl.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">No blocked players.</p>`;
      } else {
        listEl.innerHTML = entries.map(uid => {
          const f = (myFriendsMap && myFriendsMap[uid]) || {};
          const nm = f.name || uid.slice(0, 10);
          return `
            <div class="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-3 py-2">
              <span class="text-xs font-bold text-white truncate">${escapeHTML(nm)}</span>
              <button type="button" onclick="unblockPlayerFromSettings('${escapeHTML(uid)}')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-extrabold px-2.5 py-1 rounded-lg cursor-pointer">Unblock</button>
            </div>
          `;
        }).join("");
      }
      m.classList.remove("hidden");
    };

    window.closeBlockedPlayersManager = function() {
      const m = document.getElementById("gwBlockedPlayersModal");
      if (m) m.classList.add("hidden");
    };

    window.unblockPlayerFromSettings = async function(uid) {
      if (!uid || !currentUserUid) return;
      delete blockedUsersMap[uid];
      await remove(ref(db, `blocked_users/${currentUserUid}/${uid}`)).catch(() => {});
      if (myFriendsMap && myFriendsMap[uid]) {
        myFriendsMap[uid].blocked = false;
        await update(ref(db, `friends/${currentUserUid}/${uid}`), { blocked: false }).catch(() => {});
      }
      window.openBlockedPlayersManager();
      showToast("Player unblocked");
    };


    // ==================== GAMEWISE GEMS (COMING SOON) & LOCAL FILTER CAMERA ====================
    window.openGemsComingSoonModal = function() {
      const m = document.getElementById("gwGemsComingSoonModal");
      if (m) m.classList.remove("hidden");
    };
    window.closeGemsComingSoonModal = function() {
      const m = document.getElementById("gwGemsComingSoonModal");
      if (m) m.classList.add("hidden");
    };

    let gwCamStream = null;
    let gwCamFacing = "user";
    let gwCamFilter = "none";
    let gwCamFrame = "none";
    let gwCapturedDataUrl = "";

    function getCamCssFilter(key) {
      if (key === "glow") return "brightness(1.1) contrast(1.04) saturate(1.14)";
      if (key === "warm") return "sepia(0.28) saturate(1.3) brightness(1.05)";
      if (key === "cool") return "hue-rotate(175deg) saturate(1.15) brightness(1.04)";
      if (key === "neon") return "saturate(1.55) contrast(1.14) brightness(1.05)";
      if (key === "bw") return "grayscale(1) contrast(1.15)";
      return "none";
    }

    async function startFilterCameraStream() {
      if (gwCamStream) {
        gwCamStream.getTracks().forEach(t => t.stop());
        gwCamStream = null;
      }
      const vid = document.getElementById("gwCamVideo");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast("Camera is not supported on this browser.");
        return;
      }
      try {
        gwCamStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: gwCamFacing, width: { ideal: 1080 }, height: { ideal: 1440 } },
          audio: false
        });
        if (vid) {
          vid.srcObject = gwCamStream;
          vid.style.transform = gwCamFacing === "user" ? "scaleX(-1)" : "none";
          vid.style.filter = getCamCssFilter(gwCamFilter);
          vid.play().catch(() => {});
        }
      } catch (err) {
        showToast("Camera permission is required to take photos.");
      }
    }

    window.openFilterCameraModal = function() {
      const m = document.getElementById("gwFilterCameraModal");
      if (!m) return;
      gwCapturedDataUrl = "";
      document.getElementById("gwCamVideo").classList.remove("hidden");
      document.getElementById("gwCamPreviewCanvas").classList.add("hidden");
      document.getElementById("gwCamLiveControls").classList.remove("hidden");
      document.getElementById("gwCamCaptureActions").classList.add("hidden");
      m.classList.remove("hidden");
      startFilterCameraStream();
    };

    window.closeFilterCameraModal = function() {
      if (gwCamStream) {
        gwCamStream.getTracks().forEach(t => t.stop());
        gwCamStream = null;
      }
      gwCapturedDataUrl = "";
      const c = document.getElementById("gwCamPreviewCanvas");
      if (c) { const ctx = c.getContext("2d"); if (ctx) ctx.clearRect(0, 0, c.width, c.height); }
      const m = document.getElementById("gwFilterCameraModal");
      if (m) m.classList.add("hidden");
    };

    window.flipFilterCamera = function() {
      gwCamFacing = (gwCamFacing === "user") ? "environment" : "user";
      startFilterCameraStream();
    };

    window.selectCamFilter = function(key, btn) {
      gwCamFilter = key || "none";
      const vid = document.getElementById("gwCamVideo");
      if (vid) vid.style.filter = getCamCssFilter(gwCamFilter);
      document.querySelectorAll(".gw-cam-chip").forEach(el => {
        el.className = "gw-cam-chip px-3 py-1 rounded-full text-[11px] font-bold bg-slate-800 text-slate-200 shrink-0 cursor-pointer";
      });
      if (btn) btn.className = "gw-cam-chip px-3 py-1 rounded-full text-[11px] font-extrabold bg-sky-500 text-slate-950 shrink-0 cursor-pointer";
    };

    window.selectCamFrame = function(frameKey) {
      gwCamFrame = frameKey || "none";
      const ov = document.getElementById("gwCamFrameOverlay");
      const st = document.getElementById("gwCamStickerOverlay");
      if (!ov || !st) return;
      ov.className = "pointer-events-none absolute inset-4 rounded-3xl transition-all duration-200";
      st.textContent = "";
      if (gwCamFrame === "crown") {
        ov.classList.add("border-4", "border-amber-400/80");
        st.textContent = "👑";
      } else if (gwCamFrame === "neon") {
        ov.classList.add("border-4", "border-sky-400", "shadow-[0_0_28px_rgba(56,189,248,0.65)]");
      } else if (gwCamFrame === "sparkle") {
        ov.classList.add("border-2", "border-pink-400/80");
        st.textContent = "✨ 💖 ✨";
      } else if (gwCamFrame === "pro") {
        ov.classList.add("border-4", "border-indigo-500");
        st.textContent = "GAMEWISE";
      }
    };

    window.captureFilterPhoto = function() {
      const vid = document.getElementById("gwCamVideo");
      const canvas = document.getElementById("gwCamPreviewCanvas");
      if (!vid || !canvas || !vid.videoWidth) return;
      const w = vid.videoWidth;
      const h = vid.videoHeight;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.filter = getCamCssFilter(gwCamFilter);
      if (gwCamFacing === "user") {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(vid, 0, 0, w, h);
      ctx.restore();

      // Render selected frame cleanly onto final image
      if (gwCamFrame !== "none") {
        ctx.save();
        ctx.lineWidth = Math.max(8, Math.round(w * 0.014));
        ctx.strokeStyle = gwCamFrame === "crown" ? "#fbbf24" : (gwCamFrame === "neon" ? "#38bdf8" : (gwCamFrame === "sparkle" ? "#f472b6" : "#6366f1"));
        ctx.strokeRect(20, 20, w - 40, h - 40);
        ctx.font = `bold ${Math.round(w * 0.07)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.fillStyle = "#ffffff";
        if (gwCamFrame === "crown") ctx.fillText("👑", w / 2, Math.round(h * 0.1));
        if (gwCamFrame === "sparkle") ctx.fillText("✨ 💖 ✨", w / 2, Math.round(h * 0.1));
        if (gwCamFrame === "pro") ctx.fillText("GAMEWISE", w / 2, Math.round(h * 0.94));
        ctx.restore();
      }

      gwCapturedDataUrl = canvas.toDataURL("image/png");
      vid.classList.add("hidden");
      canvas.classList.remove("hidden");
      document.getElementById("gwCamLiveControls").classList.add("hidden");
      document.getElementById("gwCamCaptureActions").classList.remove("hidden");
    };

    window.retakeFilterPhoto = function() {
      gwCapturedDataUrl = "";
      document.getElementById("gwCamVideo").classList.remove("hidden");
      document.getElementById("gwCamPreviewCanvas").classList.add("hidden");
      document.getElementById("gwCamLiveControls").classList.remove("hidden");
      document.getElementById("gwCamCaptureActions").classList.add("hidden");
    };

    window.downloadCapturedFilterPhoto = function() {
      if (!gwCapturedDataUrl) return;
      const a = document.createElement("a");
      a.href = gwCapturedDataUrl;
      a.download = `GameWise-Photo-${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast("Photo downloaded to your device");
    };
