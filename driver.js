(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml } = M;
  const $ = (id) => document.getElementById(id);
  const on = (id, event, fn) => { const el = $(id); if (el) el.addEventListener(event, fn); };

  // رقم واتساب الدعم بصيغة 9647XXXXXXXXX
  const SUPPORT_WHATSAPP = '';
  const SETTINGS_KEY = 'masar_captain_settings';

  const ACTIVE = ['accepted', 'arrived', 'in_progress'];
  const STAGES = {
    accepted: { title: 'روح على الزبون', next: 'arrived', button: 'وصلت' },
    arrived: { title: 'بانتظار الزبون', next: 'in_progress', button: 'ابدأ الرحلة' },
    in_progress: { title: 'الرحلة جارية', next: 'completed', button: 'أنهِ الرحلة' }
  };
  const TIER_FALLBACK = {
    economy: 'اقتصادي',
    standard: 'عادي',
    comfort: 'مميز',
    family: 'عائلي',
    vip: 'VIP',
    women: 'نسائي'
  };

  const RESORT_METERS = 50;
  const MAX_SHOWN = 10;
  const MIN_RATE_MINUTES = 15; // لا يُحسب معدل الساعة قبل 15 دقيقة عمل فعلية
  const SIGNED_URL_TTL_MS = 50 * 60 * 1000; // تجديد رابط الصورة كل 50 دقيقة

  let authMode = 'login', user = null, profile = null, driver = null, driverPrivate = null, ride = null;
  let privateLoaded = false;
  let map = null, meMarker = null, targetMarker = null, position = null, watchId = null, wakeLock = null, audio = null;
  let openRides = [], allRides = [], seen = new Set(), rejected = new Set();
  let sending = false, loading = false, loadingPrivate = false, earningsPromise = null;
  let channel = null, reloadTimer = null, pollTimer = null, locTimer = null;
  let sortedFrom = null, shownOrder = '', orderChangedAt = 0, acceptingId = null;
  let tierTitles = { ...TIER_FALLBACK };
  let nidRevealed = false, reportPeriod = 'day';
  let selfieUrlCache = '', selfieLoadedPath = '', selfieUrlFetchedAt = 0;
  let camStream = null, camMode = 'selfie', camSessionId = 0;
  let kycSelfieBlob = null, kycIdBlob = null;
  let kycSelfiePreviewUrl = '', kycIdPreviewUrl = '';
  let renderedKey = '';
  const WAIT_SECONDS = 300, STOP_KEY = 'masar_stop_after';
  let waitTimer = null, selfCancelledId = null;

  const prefs = loadSettings();
  let gpsCheckSeq = 0, wakeWarned = false;
  renderSettings();
  applyNightMode();

  function loadSettings() {
    const defaults = { sound: true, vibrate: true, wake: true, radiusKm: 5, nav: 'google', night: false };
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
      if (saved) return { ...defaults, ...saved };
      // نقل الخيارات القديمة
      if (localStorage.getItem('masar_sound') === '0') defaults.sound = false;
      if (localStorage.getItem('masar_wake') === '0') defaults.wake = false;
    } catch (err) {
      console.warn('settings', err);
    }
    return defaults;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(prefs));
    } catch (err) {
      toast('ما انحفظت الإعدادات على هذا الجهاز', 'error');
    }
  }

  function renderSettings() {
    [['soundToggle', 'sound'], ['vibrateToggle', 'vibrate'], ['wakeToggle', 'wake'], ['nightToggle', 'night']]
      .forEach(([id, key]) => { if ($(id)) $(id).checked = prefs[key]; });
    setTabs('radius', String(prefs.radiusKm));
    setTabs('nav', prefs.nav);
  }

  function applyNightMode() {
    document.body.classList.toggle('night-driving-mode', prefs.night);
  }

  if (!db) {
    show('auth');
    toast('أضف رابط ومفتاح Supabase في ملف config.js', 'error');
    if ($('authBtn')) $('authBtn').disabled = true;
    return;
  }

  /* ---------- أدوات مساعدة ---------- */
  function shortAddress(address) {
    const original = String(address ?? '').trim();
    const parts = original.split(/[،,]/)
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .filter((part) => part &&
        !/^(العراق|جمهورية العراق|iraq)$/i.test(part) &&
        !/^[\d\s.\-]+$/.test(M.toEnglishDigits(part)) &&
        !/^(محافظة|قضاء|ناحية)(\s|$)/.test(part));
    const useful = [...new Set(parts)].slice(0, 3);
    return useful.length ? useful.join('، ') : original;
  }

  function formatTrips(n) {
    if (n === 0) return '0 رحلات';
    if (n === 1) return 'رحلة واحدة';
    if (n === 2) return 'رحلتان';
    if (n <= 10) return `${n} رحلات`;
    return `${n} رحلة`;
  }

  function formatMinutesAr(mins) {
    if (mins <= 0) return '0 دقيقة';
    if (mins === 1) return 'دقيقة واحدة';
    if (mins === 2) return 'دقيقتان';
    if (mins <= 10) return `${mins} دقائق`;
    return `${mins} دقيقة`;
  }

  function formatWorkTime(minutes, withWorkWord = false) {
    const mins = Math.round(minutes);
    if (mins <= 0) return withWorkWord ? '0 دقيقة عمل' : '0 دقيقة';
    if (mins < 60) {
      const label = formatMinutesAr(mins);
      return withWorkWord ? `${label} عمل` : label;
    }
    const h = (minutes / 60).toFixed(1);
    return withWorkWord ? `${h} ساعة عمل` : `${h} ساعة`;
  }

  function formatTableTime(minutes) {
    const mins = Math.round(minutes);
    if (mins <= 0) return '0';
    if (mins < 60) return `${mins} د`;
    return `${(minutes / 60).toFixed(1)} س`;
  }

  function maskNationalId(nid) {
    const clean = String(nid || '').trim();
    if (!clean) return 'غير مضافة';
    if (clean.length <= 4) return clean;
    return '•'.repeat(clean.length - 4) + clean.slice(-4);
  }

  function tierLabel(code) {
    return tierTitles[code] || code || '-';
  }

  function kycStatus() {
    if (!driverPrivate) return 'unsubmitted';
    return driverPrivate.kyc_status || 'unsubmitted';
  }

  function isFullyVerified() {
    return Boolean(driver && driver.is_verified === true && kycStatus() === 'approved');
  }

  /* ---------- المسافات ---------- */
  function haversine(lat1, lng1, lat2, lng2) {
    const rad = (deg) => (deg * Math.PI) / 180;
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function captainLocation() {
    if (position) return { lat: position.lat, lng: position.lng, live: true };
    if (driver && driver.current_lat != null && driver.current_lng != null) {
      return { lat: Number(driver.current_lat), lng: Number(driver.current_lng), live: false };
    }
    return null;
  }

  function distanceToPickup(from, r) {
    if (!from || r.pickup_lat == null || r.pickup_lng == null) return null;
    return haversine(from.lat, from.lng, Number(r.pickup_lat), Number(r.pickup_lng));
  }

  function distanceLabel(from, meters) {
    if (!from) return 'بانتظار تحديد موقعك';
    if (meters === null) return 'موقع الزبون غير متوفر';
    const rounded = Math.round(meters / 10) * 10;
    const text = rounded < 1000 ? rounded + ' م' : (meters / 1000).toFixed(1) + ' كم';
    return 'يبعد عنك ' + text + (from.live ? '' : ' (حسب آخر موقع محفوظ)');
  }

  // بدون موقع معروف لا يمكن الفلترة، فتظهر كل الطلبات
  function inRadius(from, r) {
    if (!prefs.radiusKm || !from) return true;
    const meters = distanceToPickup(from, r);
    return meters !== null && meters <= prefs.radiusKm * 1000;
  }

  function navUrl(lat, lng) {
    return prefs.nav === 'waze'
      ? `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`
      : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  }

  function updateNavLink() {
    if (!ride || !$('navLink')) return;
    const toDropoff = ride.status === 'in_progress';
    const lat = toDropoff ? ride.dropoff_lat : ride.pickup_lat;
    const lng = toDropoff ? ride.dropoff_lng : ride.pickup_lng;
    $('navLink').href = navUrl(lat, lng);
  }

  function sortedRides(from) {
    const newest = (a, b) => new Date(b.created_at) - new Date(a.created_at);
    return [...openRides].sort((a, b) => {
      if (!from) return newest(a, b);
      const da = distanceToPickup(from, a) ?? Number.MAX_SAFE_INTEGER;
      const db_ = distanceToPickup(from, b) ?? Number.MAX_SAFE_INTEGER;
      return da - db_ || newest(a, b);
    });
  }

  function resortOnMove() {
    if (!position || !driver || !driver.is_online || !isFullyVerified() || ride || !openRides.length) return;
    if (sortedFrom && sortedFrom.live &&
        haversine(sortedFrom.lat, sortedFrom.lng, position.lat, position.lng) < RESORT_METERS) return;
    renderRequests();
  }

  function setTabs(attr, value) {
    document.querySelectorAll('[data-' + attr + ']').forEach((b) =>
      b.classList.toggle('active', b.dataset[attr] === value));
  }

  function hideBoot() {
    const boot = $('bootScreen');
    if (boot) boot.remove();
  }

  function fail(message) {
    toast(message, 'error');
    if (!$('bootScreen')) return;
    if ($('bootText')) $('bootText').textContent = message;
    if ($('bootSpinner')) $('bootSpinner').classList.add('hidden');
    if ($('bootRetry')) $('bootRetry').classList.remove('hidden');
  }

  function show(screen) {
    hideBoot();
    ['auth', 'car', 'app'].forEach((s) => {
      const el = $(s + 'Screen');
      if (el) el.classList.toggle('hidden', s !== screen);
    });
  }

  /* ---------- عرض الصورة الشخصية + نظام الكاميرا المباشرة للتوثيق ---------- */
  function setAvatarSrc(url) {
    [
      ['profSelfie', 'profSelfieFallback'],
      ['topSelfie', 'topSelfieFallback'],
      ['drawerSelfie', 'drawerSelfieFallback']
    ].forEach(([imgId, fbId]) => {
      const img = $(imgId);
      const fb = $(fbId);
      if (!img) return;
      if (!url) {
        img.classList.add('hidden');
        if (fb) fb.classList.remove('hidden');
        return;
      }
      img.onload = () => {
        img.classList.remove('hidden');
        if (fb) fb.classList.add('hidden');
      };
      img.onerror = () => {
        img.classList.add('hidden');
        if (fb) fb.classList.remove('hidden');
      };
      img.src = url;
    });
  }

  function stopCamera() {
    camSessionId++;
    if (camStream) {
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    }
    if ($('camVideo')) $('camVideo').srcObject = null;
    if ($('camModal')) $('camModal').classList.add('hidden');
  }

  async function openCamera(mode) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return toast('متصفحك لا يدعم الكاميرا المباشرة، استخدم Chrome الحديث', 'error');
    }
    stopCamera();
    const mySession = ++camSessionId;
    camMode = mode;
    const isSelfie = mode === 'selfie';
    $('camTitle').textContent = isSelfie ? 'التقط صورة شخصية مباشرة' : 'صوّر البطاقة الوطنية مباشرة';
    $('camTip').textContent = isSelfie
      ? 'ضع وجهك داخل الإطار البيضوي بإضاءة واضحة ثم اضغط الالتقاط'
      : 'ضع الوجه الأمامي للبطاقة الوطنية داخل الإطار المستطيل بوضوح';
    $('camGuide').className = 'cam-guide ' + (isSelfie ? 'oval' : 'card-rect');
    $('camVideo').classList.toggle('mirror', isSelfie);
    $('camModal').classList.remove('hidden');
    $('camSnap').disabled = true;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: isSelfie ? 'user' : { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 960 }
        }
      });
      if (mySession !== camSessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      camStream = stream;
      $('camVideo').srcObject = camStream;
      await $('camVideo').play();
      if (mySession === camSessionId) $('camSnap').disabled = false;
    } catch (err) {
      if (mySession === camSessionId) {
        stopCamera();
        toast('يجب السماح بصلاحية الكاميرا لإكمال التوثيق الإجباري', 'error');
      }
    }
  }

  function snapFromVideo() {
    const video = $('camVideo');
    if (!video || !video.videoWidth || !video.videoHeight) return;
    $('camSnap').disabled = true;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const vw = video.videoWidth;
    const vh = video.videoHeight;

    if (camMode === 'selfie') {
      const side = Math.min(vw, vh);
      const sx = (vw - side) / 2;
      const sy = (vh - side) / 2;
      const out = Math.min(640, side);
      canvas.width = out;
      canvas.height = out;
      ctx.drawImage(video, sx, sy, side, side, 0, 0, out, out);
    } else {
      const scale = Math.min(1, 1280 / Math.max(vw, vh));
      canvas.width = Math.round(vw * scale);
      canvas.height = Math.round(vh * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }

    const capturedMode = camMode;
    canvas.toBlob((blob) => {
      stopCamera();
      if (!blob) return toast('تعذر التقاط الصورة، حاول مرة ثانية', 'error');

      if (capturedMode === 'selfie') {
        kycSelfieBlob = blob;
        if (kycSelfiePreviewUrl) URL.revokeObjectURL(kycSelfiePreviewUrl);
        kycSelfiePreviewUrl = URL.createObjectURL(blob);
        $('kycSelfiePreview').src = kycSelfiePreviewUrl;
        $('kycSelfiePreview').classList.remove('hidden');
        $('kycSelfiePlaceholder').classList.add('hidden');
        $('kycSelfieBadge').textContent = 'تم الالتقاط ✓';
        $('kycSelfieBadge').classList.remove('wait');
        $('captureSelfieBtn').textContent = 'إعادة التقاط السيلفي';
      } else {
        kycIdBlob = blob;
        if (kycIdPreviewUrl) URL.revokeObjectURL(kycIdPreviewUrl);
        kycIdPreviewUrl = URL.createObjectURL(blob);
        $('kycIdPreview').src = kycIdPreviewUrl;
        $('kycIdPreview').classList.remove('hidden');
        $('kycIdPlaceholder').classList.add('hidden');
        $('kycIdBadge').textContent = 'تم التصوير ✓';
        $('kycIdBadge').classList.remove('wait');
        $('captureIdBtn').textContent = 'إعادة تصوير البطاقة الوطنية';
      }
    }, 'image/jpeg', 0.85);
  }

  function openKycScreen() {
    const st = kycStatus();
    if (st === 'pending' || st === 'approved') {
      return toast(st === 'approved' ? 'حسابك موثّق ومقفول ضد التعديل.' : 'طلبك قيد المراجعة حالياً.');
    }
    if (driverPrivate && driverPrivate.national_id && $('kycNationalId')) {
      $('kycNationalId').value = driverPrivate.national_id;
    }
    $('kycScreen').classList.remove('hidden');
  }

  function closeKycScreen() {
    stopCamera();
    if ($('kycScreen')) $('kycScreen').classList.add('hidden');
  }

  on('captureSelfieBtn', 'click', () => openCamera('selfie'));
  on('captureIdBtn', 'click', () => openCamera('id_card'));
  on('camCancel', 'click', stopCamera);
  on('camSnap', 'click', snapFromVideo);
  on('kycClose', 'click', closeKycScreen);
  on('mainKycBtn', 'click', openKycScreen);
  on('profKycBtn', 'click', openKycScreen);

  on('kycForm', 'submit', async (e) => {
    e.preventDefault();
    const nid = M.toEnglishDigits($('kycNationalId').value.trim()).replace(/\s+/g, '');
    if (!/^\d{12}$/.test(nid)) {
      return toast('رقم البطاقة الوطنية يجب أن يتكون من 12 رقماً بالضبط', 'error');
    }
    if (!kycSelfieBlob) {
      return toast('يجب التقاط صورتك الشخصية المباشرة أولاً', 'error');
    }
    if (!kycIdBlob) {
      return toast('يجب تصوير البطاقة الوطنية مباشرة أولاً', 'error');
    }

    $('kycSubmitBtn').disabled = true;
    $('kycSubmitBtn').textContent = 'جاري رفع ملفات التوثيق...';

    try {
      const selfiePath = `${user.id}/selfie.jpg`;
      const idCardPath = `${user.id}/id_card.jpg`;

      const [upSelfie, upId] = await Promise.all([
        db.storage.from('driver-selfies').upload(selfiePath, kycSelfieBlob, {
          upsert: true,
          contentType: 'image/jpeg',
          cacheControl: '3600'
        }),
        db.storage.from('driver-selfies').upload(idCardPath, kycIdBlob, {
          upsert: true,
          contentType: 'image/jpeg',
          cacheControl: '3600'
        })
      ]);

      if (upSelfie.error) throw new Error('فشل رفع السيلفي: ' + upSelfie.error.message);
      if (upId.error) throw new Error('فشل رفع صورة البطاقة: ' + upId.error.message);

      const { data, error } = await db.from('driver_private').upsert({
        user_id: user.id,
        national_id: nid,
        selfie_path: selfiePath,
        id_card_path: idCardPath,
        kyc_status: 'pending'
      }, { onConflict: 'user_id' }).select().single();

      if (error) throw new Error(error.message);

      driverPrivate = data;
      privateLoaded = true;
      if (selfieUrlCache && selfieUrlCache.startsWith('blob:')) URL.revokeObjectURL(selfieUrlCache);
      selfieUrlCache = URL.createObjectURL(kycSelfieBlob);
      selfieLoadedPath = selfiePath;
      selfieUrlFetchedAt = Date.now();
      setAvatarSrc(selfieUrlCache);

      toast('تم إرسال التوثيق بنجاح، بانتظار مطابقة الإدارة', 'success');
      closeKycScreen();
      renderDriver();
    } catch (err) {
      toast(err.message || 'تعذر إرسال التوثيق، حاول مرة ثانية', 'error');
    } finally {
      $('kycSubmitBtn').disabled = false;
      $('kycSubmitBtn').textContent = 'إرسال للمطابقة والتوثيق';
    }
  });

  async function loadDriverPrivate() {
    if (!user || loadingPrivate) return;
    loadingPrivate = true;
    try {
      const { data, error } = await db.from('driver_private').select('*').eq('user_id', user.id).maybeSingle();
      if (error) return;
      driverPrivate = data;
      privateLoaded = true;
      renderDriver();

      const path = data && data.selfie_path ? data.selfie_path : '';
      if (!path) {
        if (selfieUrlCache && selfieUrlCache.startsWith('blob:')) URL.revokeObjectURL(selfieUrlCache);
        selfieUrlCache = '';
        selfieLoadedPath = '';
        selfieUrlFetchedAt = 0;
        setAvatarSrc('');
        return;
      }

      const needsRefresh = !selfieUrlCache ||
        selfieLoadedPath !== path ||
        (!selfieUrlCache.startsWith('blob:') && Date.now() - selfieUrlFetchedAt > SIGNED_URL_TTL_MS);

      if (needsRefresh) {
        const signed = await db.storage.from('driver-selfies').createSignedUrl(path, 3600);
        if (!signed.error && signed.data && signed.data.signedUrl) {
          if (selfieUrlCache && selfieUrlCache.startsWith('blob:')) URL.revokeObjectURL(selfieUrlCache);
          selfieUrlCache = signed.data.signedUrl;
          selfieLoadedPath = path;
          selfieUrlFetchedAt = Date.now();
          setAvatarSrc(selfieUrlCache);
        }
      }
    } finally {
      loadingPrivate = false;
    }
  }

  /* ---------- ملف الكابتن، تقرير الأرباح، والإعدادات ---------- */
  function openProfile() {
    closeDrawer();
    closeSettings();
    closeReport();
    if ($('profileScreen')) $('profileScreen').classList.remove('hidden');
    renderProfile();
    loadDriverPrivate();
    loadEarnings();
  }

  function closeProfile() {
    if ($('profileScreen')) $('profileScreen').classList.add('hidden');
    nidRevealed = false;
    renderNationalId();
  }

  function openReport() {
    if ($('reportScreen')) $('reportScreen').classList.remove('hidden');
    renderReport();
    loadEarnings();
  }

  function closeReport() {
    if ($('reportScreen')) $('reportScreen').classList.add('hidden');
  }

  function openSettings() {
    closeDrawer();
    closeReport();
    closeProfile();
    renderSettings();
    if ($('settingsOverlay')) $('settingsOverlay').classList.remove('hidden');
    checkGps(false);
  }

  function closeSettings() {
    if ($('settingsOverlay')) $('settingsOverlay').classList.add('hidden');
  }

  /* ---------- الدرج الجانبي: العمليات والمالية ---------- */
  function openDrawer() {
    closeProfile();
    closeSettings();
    closeReport();
    $('sideDrawer').classList.add('open');
    $('sideDrawer').setAttribute('aria-hidden', 'false');
    $('menuBtn').setAttribute('aria-expanded', 'true');
    renderDrawer();
    loadEarnings();
    loadDriverPrivate();
    refreshWallet();
  }

  function closeDrawer() {
    if (!$('sideDrawer')) return;
    $('sideDrawer').classList.remove('open');
    $('sideDrawer').setAttribute('aria-hidden', 'true');
    if ($('menuBtn')) $('menuBtn').setAttribute('aria-expanded', 'false');
  }

  function renderDrawer() {
    const balance = formatIQD(Number(profile?.wallet_balance_iqd ?? 0));
    if ($('drawerWalletBalance')) $('drawerWalletBalance').textContent = balance;
    if ($('walletModalBalance')) $('walletModalBalance').textContent = balance;
    if ($('drawerName')) $('drawerName').textContent = profile?.full_name || 'كابتن';
    if (!driver) return;
    const verified = isFullyVerified();
    const online = driver.is_online === true && verified;
    if ($('drawerStatus')) {
      $('drawerStatus').textContent = online ? 'متصل' : 'غير متصل';
      $('drawerStatus').classList.toggle('ok', online);
    }
    if ($('drawerKycBadge')) {
      const st = kycStatus();
      const label = verified ? 'موثّق'
        : st === 'rejected' ? 'مرفوض'
        : st === 'pending' || st === 'approved' ? 'قيد المطابقة' : 'مطلوب';
      $('drawerKycBadge').textContent = label;
      $('drawerKycBadge').className = 'badge ' + (verified ? 'ok' : st === 'rejected' ? 'bad' : 'wait');
    }
  }

  async function refreshWallet() {
    const { data, error } = await db.from('profiles').select('wallet_balance_iqd').eq('id', user.id).maybeSingle();
    if (error || !data || !profile) return;
    profile.wallet_balance_iqd = data.wallet_balance_iqd;
    renderDrawer();
  }

  document.addEventListener('masar:wallet', (e) => {
    if (!profile) return;
    profile.wallet_balance_iqd = e.detail;
    renderDrawer();
  });

  on('menuBtn', 'click', openDrawer);
  on('drawerBackdrop', 'click', closeDrawer);
  on('drawerClose', 'click', closeDrawer);
  on('drawerReportBtn', 'click', () => { closeDrawer(); openReport(); });
  on('drawerWalletBtn', 'click', () => {
    closeDrawer();
    if (window.openWallet) return window.openWallet();
    renderDrawer();
    $('walletModal').classList.remove('hidden');
  });
  on('walletClose', 'click', () => $('walletModal').classList.add('hidden'));
  on('drawerHistoryBtn', 'click', () => {
    closeDrawer();
    if (ride) {
      toast('عندك رحلة جارية، هذا تقرير أرباحك');
      return openReport();
    }
    switchView('earn');
    $('history').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  on('drawerKycBtn', 'click', () => {
    closeDrawer();
    const st = kycStatus();
    if (st === 'pending' || st === 'approved') openProfile();
    else openKycScreen();
  });
  on('drawerSupportBtn', 'click', () => { closeDrawer(); openSupport(); });

  on('avatarBtn', 'click', openProfile);
  on('profileClose', 'click', closeProfile);
  on('reportBack', 'click', closeReport);
  on('settingsBtn', 'click', openSettings);
  on('settingsClose', 'click', closeSettings);

  on('nidToggle', 'click', () => {
    nidRevealed = !nidRevealed;
    renderNationalId();
  });

  /* ---------- فحص GPS ---------- */
  function showGps(cls, label) {
    const badge = $('gpsBadge');
    if (!badge) return;
    badge.className = 'badge ' + cls;
    badge.textContent = label;
  }

  function checkGps(notify) {
    const seq = ++gpsCheckSeq;
    const failed = () => {
      if (seq !== gpsCheckSeq) return;
      showGps('bad', 'ضعيف');
      if (notify) toast('تعذر الوصول للموقع، فعّل GPS واسمح للمتصفح', 'error');
    };
    if (!navigator.geolocation) return failed();
    showGps('', 'جاري الفحص...');
    navigator.geolocation.getCurrentPosition((p) => {
      if (seq !== gpsCheckSeq) return;
      const meters = Math.round(p.coords.accuracy);
      if (meters <= 20) showGps('ok', 'ممتاز');
      else if (meters <= 50) showGps('wait', 'جيد');
      else showGps('bad', 'ضعيف');
      if (notify) toast(`دقة الموقع: ${meters} متر`);
    }, failed, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  }

  on('supportRow', 'click', openSupport);
  on('gpsRow', 'click', () => checkGps(true));
  on('termsRow', 'click', () => $('termsModal').classList.remove('hidden'));
  on('termsClose', 'click', () => $('termsModal').classList.add('hidden'));

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('sideDrawer') && $('sideDrawer').classList.contains('open')) return closeDrawer();
    if ($('walletModal') && !$('walletModal').classList.contains('hidden')) return $('walletModal').classList.add('hidden');
    if ($('camModal') && !$('camModal').classList.contains('hidden')) return stopCamera();
    if ($('problemModal') && !$('problemModal').classList.contains('hidden')) return $('problemModal').classList.add('hidden');
    if ($('termsModal') && !$('termsModal').classList.contains('hidden')) return $('termsModal').classList.add('hidden');
    if ($('kycScreen') && !$('kycScreen').classList.contains('hidden')) return closeKycScreen();
    if ($('settingsOverlay') && !$('settingsOverlay').classList.contains('hidden')) return closeSettings();
    if ($('reportScreen') && !$('reportScreen').classList.contains('hidden')) return closeReport();
    if ($('profileScreen') && !$('profileScreen').classList.contains('hidden')) closeProfile();
  });

  [['soundToggle', 'sound'], ['vibrateToggle', 'vibrate'], ['wakeToggle', 'wake'], ['nightToggle', 'night']]
    .forEach(([id, key]) => on(id, 'change', () => {
      prefs[key] = $(id).checked;
      saveSettings();
      if (key === 'night') applyNightMode();
      if (key === 'wake') {
        if (!prefs.wake && wakeLock) {
          wakeLock.release().catch(() => {});
          wakeLock = null;
        } else if (watchId !== null) {
          keepAwake();
        }
      }
    }));

  document.querySelectorAll('[data-radius]').forEach((b) => {
    b.onclick = () => {
      prefs.radiusKm = Number(b.dataset.radius);
      saveSettings();
      renderSettings();
      if (driver) renderRequests();
    };
  });

  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = () => {
      prefs.nav = b.dataset.nav;
      saveSettings();
      renderSettings();
      updateNavLink();
    };
  });

  /* ---------- الدخول والتسجيل ---------- */
  document.querySelectorAll('[data-auth]').forEach((b) => {
    b.onclick = () => {
      authMode = b.dataset.auth;
      setTabs('auth', authMode);
      $('nameField').classList.toggle('hidden', authMode === 'login');
      $('authBtn').textContent = authMode === 'login' ? 'دخول' : 'أنشئ الحساب';
    };
  });

  on('authForm', 'submit', async (e) => {
    e.preventDefault();
    const email = M.phoneToEmail($('phone').value);
    const phone = M.normalizePhone($('phone').value);
    const password = $('password').value;
    const name = $('fullName').value.trim();
    if (!email) return toast('اكتب رقم عراقي صحيح يبدأ بـ 07', 'error');
    if (authMode === 'signup' && name.length < 2) return toast('اكتب اسمك من فضلك', 'error');

    $('authBtn').disabled = true;
    try {
      const { data, error } = authMode === 'login'
        ? await db.auth.signInWithPassword({ email, password })
        : await db.auth.signUp({ email, password, options: { data: { full_name: name, phone, role: 'driver' } } });
      if (error) {
        toast(authMode === 'login' ? 'تعذر الدخول، تأكد من الرقم وكلمة المرور' : 'تعذر التسجيل: ' + error.message, 'error');
        return;
      }
      if (!data.session) {
        toast('أوقف خيار Confirm Email من إعدادات Supabase', 'error');
        return;
      }
      await start(data.session.user);
    } catch (err) {
      fail('صار خطأ بالاتصال، حاول مرة ثانية');
    } finally {
      $('authBtn').disabled = false;
    }
  });

  async function loadTiers() {
    const tiers = await db.from('pricing_rules').select('tier_code,title_ar').eq('city', APP.city).eq('is_active', true);
    if (!tiers.error && Array.isArray(tiers.data)) {
      tiers.data.forEach((t) => { tierTitles[t.tier_code] = t.title_ar; });
    }
    return tiers;
  }

  async function start(sessionUser) {
    user = sessionUser;
    let { data, error } = await db.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (!error && !data) {
      const meta = user.user_metadata || {};
      ({ data, error } = await db.from('profiles')
        .insert({ id: user.id, full_name: meta.full_name, phone: meta.phone, role: 'driver' })
        .select().single());
    }
    if (error) return fail('تعذر تحميل الحساب: ' + error.message);
    profile = data;
    if (profile.is_active === false || profile.role !== 'driver') {
      await db.auth.signOut();
      show('auth');
      return toast(profile.is_active === false ? 'حسابك موقوف، راجع الإدارة' : 'هذا الحساب ليس حساب كابتن', 'error');
    }
    const [res, tiers] = await Promise.all([
      db.from('drivers').select('*').eq('user_id', user.id).maybeSingle(),
      loadTiers()
    ]);
    if (res.error) return fail('تعذر تحميل بيانات السيارة: ' + res.error.message);
    driver = res.data;
    if (driver) return openApp();
    if (tiers.error) return fail('تعذر تحميل الفئات');
    $('carTier').innerHTML = tiers.data.map((t) => `<option value="${escapeHtml(t.tier_code)}">${escapeHtml(t.title_ar)}</option>`).join('');
    show('car');
  }

  on('carForm', 'submit', async (e) => {
    e.preventDefault();
    const row = {
      user_id: user.id,
      vehicle_model: $('carModel').value.trim(),
      vehicle_color: $('carColor').value.trim(),
      plate_number: M.toEnglishDigits($('carPlate').value.trim()),
      vehicle_tier: $('carTier').value,
      is_verified: false,
      is_online: false
    };
    if (!row.vehicle_model || !row.vehicle_color || !row.plate_number || !row.vehicle_tier) {
      return toast('أكمل كل الحقول المطلوبة', 'error');
    }
    $('carBtn').disabled = true;
    try {
      const { data, error } = await db.from('drivers').insert(row).select().single();
      if (error) return toast('ما انحفظت البيانات: ' + error.message, 'error');
      driver = data;
      await openApp();
      openKycScreen();
    } catch (err) {
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
    } finally {
      $('carBtn').disabled = false;
    }
  });

  async function openApp() {
    show('app');
    if (!map) {
      map = L.map('map').setView(APP.center, APP.zoom);
      L.tileLayer(APP.tileUrl, { attribution: APP.tileAttribution, maxZoom: 19 }).addTo(map);
    }
    setTimeout(() => map && map.invalidateSize(), 100);
    await loadDriverPrivate();
    renderDriver();
    window.masarDriverReady = true;
    document.dispatchEvent(new CustomEvent('masar:driver-ready'));
    if (!channel) {
      channel = db.channel('driver-' + user.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rides' }, scheduleReload)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers', filter: 'user_id=eq.' + user.id }, scheduleReload)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_private', filter: 'user_id=eq.' + user.id }, loadDriverPrivate)
        .subscribe();
    }
    if (!pollTimer) pollTimer = setInterval(reload, 10000);
    if (!locTimer) locTimer = setInterval(sendLocation, APP.locationIntervalMs);
    await reload();
    loadEarnings();
    if (driver.is_online && isFullyVerified()) startGps();
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(reload, 500);
  }

  /* ---------- عرض حالة التوثيق وملف الكابتن ---------- */
  function renderKycBanners() {
    if (!privateLoaded) return;
    const st = kycStatus();
    const reason = driverPrivate && driverPrivate.kyc_reject_reason ? driverPrivate.kyc_reject_reason : '';

    const configs = {
      unsubmitted: {
        cls: 'kyc-banner',
        title: 'التوثيق الإجباري غير مكتمل',
        desc: 'التقط صورتك الشخصية وصورة البطاقة الوطنية بالكاميرا المباشرة لتفعيل استقبال الطلبات.',
        showBtn: true,
        btnText: 'ابدأ التوثيق بالكاميرا الآن',
        showMain: true,
        showProf: true
      },
      pending: {
        cls: 'kyc-banner pending',
        title: 'طلب التوثيق قيد المطابقة',
        desc: 'تم استلام صورتك الشخصية والبطاقة الوطنية وقفلها مؤقتاً. الإدارة تطابق البيانات الآن.',
        showBtn: false,
        btnText: '',
        showMain: true,
        showProf: true
      },
      rejected: {
        cls: 'kyc-banner rejected',
        title: 'تم رفض التوثيق — أعد التصوير',
        desc: reason ? ('سبب الرفض: ' + reason) : 'الصورة أو البطاقة غير واضحة أو غير مطابقة، أعد الالتقاط بإضاءة جيدة.',
        showBtn: true,
        btnText: 'إعادة التوثيق بالكاميرا',
        showMain: true,
        showProf: true
      },
      approved: {
        cls: 'kyc-banner approved',
        title: 'الهوية والصورة موثّقة ومقفولة ✓',
        desc: 'تمت مطابقة صورتك مع البطاقة الوطنية ولا يمكن تعديلها لمنع التلاعب.',
        showBtn: false,
        btnText: '',
        showMain: false,
        showProf: true
      }
    };

    const cfg = configs[st] || configs.unsubmitted;

    if ($('mainKycBanner')) {
      $('mainKycBanner').className = cfg.cls + (cfg.showMain ? '' : ' hidden');
      $('mainKycTitle').textContent = cfg.title;
      $('mainKycDesc').textContent = cfg.desc;
      $('mainKycBtn').classList.toggle('hidden', !cfg.showBtn);
      $('mainKycBtn').textContent = cfg.btnText;
    }

    if ($('profKycBanner')) {
      $('profKycBanner').className = cfg.cls + (cfg.showProf ? '' : ' hidden');
      $('profKycTitle').textContent = cfg.title;
      $('profKycDesc').textContent = cfg.desc;
      $('profKycBtn').classList.toggle('hidden', !cfg.showBtn);
      $('profKycBtn').textContent = cfg.btnText;
    }
  }

  function renderNationalId() {
    const nid = driverPrivate && driverPrivate.national_id ? driverPrivate.national_id : '';
    const toggle = $('nidToggle');
    if ($('profNid')) $('profNid').textContent = nid ? (nidRevealed ? nid : maskNationalId(nid)) : 'غير مضافة';
    if (toggle) {
      toggle.classList.toggle('hidden', !nid);
      toggle.setAttribute('aria-pressed', nidRevealed ? 'true' : 'false');
      toggle.setAttribute('aria-label', nidRevealed ? 'إخفاء رقم الهوية' : 'إظهار رقم الهوية');
    }
  }

  function renderProfile() {
    if (!driver) return;
    const verified = isFullyVerified();
    const online = driver.is_online === true && verified;
    const st = kycStatus();

    if (profile) {
      if ($('profName')) $('profName').textContent = profile.full_name || 'كابتن';
      if ($('profPhone')) $('profPhone').textContent = profile.phone || '';
    }
    renderNationalId();
    renderKycBanners();

    const ratingVal = Number(driver.rating_avg ?? driver.rating ?? 0);
    if ($('profRating')) {
      $('profRating').textContent = ratingVal > 0 ? `★ ${ratingVal.toFixed(1)}` : '★ لا يوجد تقييم';
      $('profRating').classList.toggle('wait', !(ratingVal > 0));
    }

    const doneCount = allRides.filter((r) => r.status === 'completed').length;
    if ($('profTrips')) $('profTrips').textContent = formatTrips(doneCount);
    if ($('profCode')) $('profCode').textContent = '#' + (driver.captain_code || user.id.slice(0, 6).toUpperCase());

    if ($('profDot')) $('profDot').classList.toggle('online', online);
    if ($('profCheck')) $('profCheck').classList.toggle('hidden', !verified);

    if ($('profModel')) $('profModel').textContent = driver.vehicle_model || '-';
    if ($('profColor')) $('profColor').textContent = driver.vehicle_color || '-';
    if ($('profTier')) $('profTier').textContent = tierLabel(driver.vehicle_tier);
    if ($('plateNumber')) $('plateNumber').textContent = driver.plate_number || '-';

    if ($('docsStatus')) {
      const labels = {
        approved: 'موثّق (مطابقة مكتملة)',
        pending: 'قيد مطابقة الإدارة',
        rejected: 'مرفوض — أعد التوثيق',
        unsubmitted: 'غير موثّق'
      };
      $('docsStatus').textContent = verified ? labels.approved : (labels[st] || 'بانتظار المراجعة');
      $('docsStatus').classList.toggle('wait', !verified);
    }

    renderDrawer();
  }

  function renderDriver() {
    if (!driver) return;
    const verified = isFullyVerified();
    const online = driver.is_online === true && verified;
    const st = kycStatus();

    const topLabel = verified ? 'موثّق' : (st === 'pending' ? 'قيد المطابقة' : 'يلزم التوثيق');
    $('verifyText').textContent = topLabel;
    $('verifyBadge').classList.toggle('wait', !verified);
    $('avatarBtn').classList.toggle('online', online);
    $('avatarBtn').setAttribute('aria-label', online ? 'حسابي، متصل' : 'حسابي، غير متصل');
    $('onlineBtn').disabled = !verified;
    $('onlineBtn').textContent = online ? 'متصل، اضغط للتوقف' : 'ابدأ استقبال الطلبات';
    $('onlineBtn').className = 'btn btn-block ' + (online ? 'btn-danger' : 'btn-primary');
    $('onlineHint').textContent = online
      ? 'خلّي التطبيق مفتوح والشاشة شغّالة حتى يوصل موقعك.'
      : (!verified ? 'أكمل التوثيق الإجباري وانتظر موافقة الإدارة لبدء استقبال الطلبات.' : '');
    syncRideUi();
    renderProfile();
  }

  /* ---------- الصوت وGPS ---------- */
  function beep() {
    if (prefs.vibrate && navigator.vibrate) navigator.vibrate([200, 100, 200]);
    if (!prefs.sound || !audio) return;
    [0, 0.3, 0.6].forEach((delay) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.3;
      osc.connect(gain).connect(audio.destination);
      osc.start(audio.currentTime + delay);
      osc.stop(audio.currentTime + delay + 0.2);
    });
  }

  document.addEventListener('pointerdown', () => {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!audio && Ctx) audio = new Ctx();
    if (audio && audio.state === 'suspended') audio.resume();
  });

  async function keepAwake() {
    if (!prefs.wake || document.hidden || (wakeLock && !wakeLock.released)) return;
    if (!('wakeLock' in navigator)) {
      if (!wakeWarned) toast('متصفحك لا يدعم إبقاء الشاشة مضاءة');
      wakeWarned = true;
      return;
    }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      if (!prefs.wake || watchId === null) {
        wakeLock.release().catch(() => {});
        wakeLock = null;
      }
    } catch (err) {
      toast('خلّي الشاشة مفتوحة يدوياً');
    }
  }

  function startGps() {
    if (watchId !== null) return;
    if (!navigator.geolocation) return toast('جهازك لا يدعم تحديد الموقع', 'error');
    watchId = navigator.geolocation.watchPosition((p) => {
      const first = !position;
      position = { lat: p.coords.latitude, lng: p.coords.longitude };
      const at = [position.lat, position.lng];
      if (meMarker) meMarker.setLatLng(at);
      else meMarker = L.circleMarker(at, { radius: 11, color: '#0F172A', weight: 4, fillColor: '#FFB800', fillOpacity: 1 }).addTo(map);
      if (first) {
        map.setView(at, 15);
        sendLocation();
      }
      resortOnMove();
    }, () => {
      position = null;
      toast('ما نگدر نحصل موقعك، فعّل GPS واسمح للمتصفح', 'error');
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
    keepAwake();
  }

  function stopGps() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    position = null;
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
  }

  async function sendLocation() {
    if (!position || sending || !driver || !((driver.is_online && isFullyVerified()) || ride)) return;
    sending = true;
    try {
      const { lat, lng } = position;
      const jobs = [db.from('drivers').update({ current_lat: lat, current_lng: lng, updated_at: new Date().toISOString() }).eq('user_id', user.id)];
      if (ride) jobs.push(db.from('rides').update({ driver_lat: lat, driver_lng: lng }).eq('id', ride.id).in('status', ACTIVE));
      const results = await Promise.all(jobs);
      if (results.some((r) => r.error)) toast('ما انرسل موقعك، تأكد من الإنترنت', 'error');
    } catch (err) {
      toast('ما انرسل موقعك، تأكد من الإنترنت', 'error');
    } finally {
      sending = false;
    }
  }

  async function setOnline(value) {
    if (value && !isFullyVerified()) {
      toast('أكمل توثيق الهوية والسيلفي أولاً', 'error');
      return false;
    }
    const { data, error } = await db.from('drivers')
      .update({ is_online: value, updated_at: new Date().toISOString() })
      .eq('user_id', user.id).select().single();
    if (error) {
      toast('ما تغيّرت الحالة: ' + error.message, 'error');
      return false;
    }
    driver = data;
    renderDriver();
    return true;
  }

  on('onlineBtn', 'click', async () => {
    if (!driver) return;
    $('onlineBtn').disabled = true;
    try {
      const ok = await setOnline(!driver.is_online);
      if (!ok) return;
      if (driver.is_online && isFullyVerified()) startGps();
      else if (!ride) stopGps();
      await reload();
    } catch (err) {
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
    } finally {
      renderDriver();
    }
  });

  /* ---------- أثناء الرحلة: إخفاء الأزرار، الانتظار، والمشاكل ---------- */
  const readStore = (key) => { try { return localStorage.getItem(key); } catch (err) { return null; } };
  const writeStore = (key, value) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (err) {
      console.warn('storage', err);
    }
  };

  function syncRideUi() {
    const busy = Boolean(ride);
    ['onlineBtn', 'onlineHint'].forEach((id) => { if ($(id)) $(id).classList.toggle('hidden', busy); });
    const tabs = document.querySelector('.sheet > .tabs');
    if (tabs) tabs.classList.toggle('hidden', busy);
    if (busy) switchView('work');
  }

  function waitRemaining() {
    if (!ride || ride.status !== 'arrived') return WAIT_SECONDS;
    const key = 'masar_arrived_' + ride.id;
    let start = Number(readStore(key)) || ride.waitStart;
    if (!start) {
      start = Math.min(Date.parse(ride.arrived_at) || Date.now(), Date.now());
      writeStore(key, String(start));
    }
    ride.waitStart = start;
    return Math.max(0, WAIT_SECONDS - Math.floor((Date.now() - start) / 1000));
  }

  function stopWait() {
    clearInterval(waitTimer);
    waitTimer = null;
  }

  function endRideExtras(rideId) {
    stopWait();
    writeStore('masar_arrived_' + rideId, null);
    writeStore(STOP_KEY, null);
    if ($('problemModal')) $('problemModal').classList.add('hidden');
  }

  function updateWait() {
    const arrived = Boolean(ride && ride.status === 'arrived');
    const left = waitRemaining();
    const time = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    const text = left ? 'وقت الانتظار المتبقي: ' + time : 'انتهى وقت الانتظار (00:00)';
    $('waitBox').classList.toggle('hidden', !arrived);
    $('waitText').classList.toggle('hidden', !arrived);
    $('noShowBtn').classList.toggle('hidden', !arrived);
    $('waitBox').textContent = text;
    $('waitText').textContent = text;
    $('noShowBtn').disabled = !arrived || left > 0;
    if (!arrived || !left) stopWait();
  }

  function renderRideExtras() {
    if (!ride) return;
    $('stopAfter').checked = readStore(STOP_KEY) === String(ride.id);
    $('problemText').textContent = ride.status === 'arrived'
      ? 'إذا ما حضر الزبون تقدر تلغي الرحلة بعد انتهاء 5 دقائق انتظار.'
      : 'لا يمكن إلغاء الرحلة مباشرة بعد القبول. إذا واجهت ظرفاً طارئاً تواصل مع الدعم الفني لإلغائها فوراً.';
    if (ride.status === 'arrived' && !waitTimer && waitRemaining() > 0) waitTimer = setInterval(updateWait, 1000);
    updateWait();
  }

  function sendSupport(text) {
    const phone = M.normalizePhone(SUPPORT_WHATSAPP || APP.supportPhone || '');
    if (!phone) return toast('رقم الدعم غير مضاف بعد (SUPPORT_WHATSAPP)', 'error');
    window.open('https://wa.me/' + phone.slice(1) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
  }

  function captainTag() {
    const name = (profile && profile.full_name) || 'كابتن';
    const code = (driver && driver.captain_code) || (user ? user.id.slice(0, 6).toUpperCase() : '');
    return `الكابتن ${name} (#${code})`;
  }

  function openSupport() {
    sendSupport(`مرحباً، أنا ${captainTag()}، أحتاج مساعدة في تطبيق مسار.`);
  }

  function openRideSupport() {
    if (!ride) return openSupport();
    const stage = STAGES[ride.status];
    sendSupport(`مرحباً، أنا ${captainTag()}، عندي مشكلة في رحلة.\nمعرف الرحلة: ${ride.id}\nالحالة: ${stage ? stage.title : ride.status} (${ride.status})`);
  }

  on('problemBtn', 'click', () => {
    if (!ride) return;
    renderRideExtras();
    $('problemModal').classList.remove('hidden');
  });
  on('problemClose', 'click', () => $('problemModal').classList.add('hidden'));
  on('problemSupport', 'click', openRideSupport);
  on('stopAfter', 'change', () => {
    if (ride) writeStore(STOP_KEY, $('stopAfter').checked ? String(ride.id) : null);
  });

  on('noShowBtn', 'click', async () => {
    if (!ride || ride.status !== 'arrived' || waitRemaining() > 0) return;
    const rideId = ride.id;
    if (!confirm('متأكد الزبون ما حضر وتريد تلغي الرحلة؟')) return;
    $('noShowBtn').disabled = true;
    selfCancelledId = rideId;
    try {
      const { data, error } = await db.from('rides').update({ status: 'cancelled' })
        .eq('id', rideId).eq('driver_id', user.id).eq('status', 'arrived').select();
      if (error || !data || !data.length) {
        selfCancelledId = null;
        toast('ما انلغت الرحلة، تواصل مع الدعم', 'error');
        updateWait();
      } else {
        endRideExtras(rideId);
        ride = null;
        await setRide(null);
        toast('تم إلغاء الرحلة لعدم حضور الزبون', 'success');
      }
    } catch (err) {
      selfCancelledId = null;
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
      updateWait();
    }
    await reload();
  });

  /* ---------- الطلبات والرحلة النشطة ---------- */
  async function reload() {
    if (loading || !user) return;
    loading = true;
    try {
      if (!privateLoaded) await loadDriverPrivate();
      const own = await db.from('drivers').select('*').eq('user_id', user.id).single();
      if (!own.error) {
        driver = own.data;
        renderDriver();
      }
      const current = await db.from('rides').select('*').eq('driver_id', user.id)
        .in('status', ACTIVE).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (current.error) return;
      await setRide(current.data);
      if (!ride && (!driver.is_online || !isFullyVerified())) stopGps();
      openRides = [];
      if (!ride && driver.is_online && isFullyVerified()) {
        const res = await db.from('rides').select('*').eq('status', 'requested').is('driver_id', null)
          .eq('city', APP.city).eq('tier_code', driver.vehicle_tier).order('created_at', { ascending: false }).limit(100);
        if (res.error) toast('تعذر تحميل الطلبات: ' + res.error.message, 'error');
        else openRides = res.data.filter((r) => !rejected.has(r.id));
      }
      const here = captainLocation();
      const nearby = openRides.filter((r) => inRadius(here, r));
      if (nearby.some((r) => !seen.has(r.id))) beep();
      nearby.forEach((r) => seen.add(r.id));
      renderRequests();
    } finally {
      loading = false;
    }
  }

  const svg = (body, box = '0 0 24 24') =>
    `<svg viewBox="${box}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    pin: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M12 2a8 8 0 0 0-8 8c0 5 8 12 8 12s8-7 8-12a8 8 0 0 0-8-8zm0 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"/></svg>',
    flag: '<svg viewBox="0 0 16 19" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M3 0h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-2.5L8 19l-2.5-3H3a3 3 0 0 1-3-3V3a3 3 0 0 1 3-3zm5 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>',
    gauge: svg('<path d="M3 19v-6a9 9 0 0 1 18 0v6z"/><path d="M12 15l4-4M7 13h.01M12 8h.01M17 15h.01M7 15h.01"/>'),
    timer: svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4M9 2h6M18 6l1.5-1.5"/>'),
    cash: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M2 9a4 4 0 0 0 4-4M18 5a4 4 0 0 0 4 4M22 15a4 4 0 0 0-4 4M6 19a4 4 0 0 0-4-4"/>')
  };

  function renderRequests() {
    const box = $('requests');
    const from = captainLocation();
    sortedFrom = from;
    const visible = sortedRides(from).filter((r) => inRadius(from, r));
    const hiddenCount = openRides.length - visible.length;
    const list = visible.slice(0, MAX_SHOWN);
    const order = list.map((r) => r.id).join();
    if (shownOrder && order !== shownOrder) orderChangedAt = Date.now();
    shownOrder = order;

    const counter = $('requestsCount');
    counter.classList.toggle('hidden', !list.length);
    counter.textContent = (visible.length > list.length
      ? `أقرب ${list.length} من ${visible.length} طلب`
      : `عدد الطلبات: ${list.length}`) +
      (hiddenCount ? ` (${hiddenCount} أبعد من ${prefs.radiusKm} كم مخفي)` : '');

    const key = JSON.stringify([acceptingId, Boolean(ride), driver.is_online, isFullyVerified(), openRides.length, prefs.radiusKm, hiddenCount,
      list.map((r) => [r.id, distanceLabel(from, distanceToPickup(from, r))])]);
    if (key === renderedKey) return;
    renderedKey = key;

    box.innerHTML = '';
    list.forEach((r, index) => {
      const distKm = Number(r.distance_km) || 0;
      const durMin = Math.round(Number(r.duration_min) || 0);
      const card = document.createElement('article');
      card.className = 'req';
      card.innerHTML = `
        <div class="req-head">
          <span class="req-price">${formatIQD(r.estimated_fare_iqd)}</span>
          <span class="req-pill">${ICONS.pin}<span>${escapeHtml(distanceLabel(from, distanceToPickup(from, r)))}</span></span>
        </div>
        <div class="req-body">
          <p class="req-number">الطلب ${index + 1} من ${list.length}</p>
          <ul class="req-stops">
            <li class="req-from"><small>نقطة الانطلاق</small><strong>${escapeHtml(shortAddress(r.pickup_address))}</strong></li>
            <li class="req-to">${ICONS.flag}<small>الوجهة</small><strong>${escapeHtml(shortAddress(r.dropoff_address))}</strong></li>
          </ul>
          <div class="req-chips">
            <span class="req-chip">${ICONS.gauge}${distKm} كم</span>
            <span class="req-chip">${ICONS.timer}${durMin} دقيقة</span>
            <span class="req-chip">${ICONS.cash}${r.payment_method === 'wallet' ? 'محفظة' : 'نقدي'}</span>
          </div>
          <div class="req-actions">
            <button type="button" class="btn btn-primary req-accept">اقبل</button>
            <button type="button" class="btn req-reject">ارفض</button>
          </div>
        </div>`;
      const [accept, reject] = card.querySelectorAll('button');
      accept.disabled = reject.disabled = acceptingId !== null;
      const justMoved = () => {
        if (Date.now() - orderChangedAt > 700) return false;
        toast('تغيّر ترتيب الطلبات، تأكد واضغط مرة ثانية');
        return true;
      };
      accept.onclick = () => { if (!justMoved()) acceptRide(r.id); };
      reject.onclick = () => {
        if (justMoved()) return;
        rejected.add(r.id);
        openRides = openRides.filter((x) => x.id !== r.id);
        shownOrder = '';
        renderRequests();
      };
      box.appendChild(card);
    });
    if (!list.length && !ride) {
      box.textContent = !(driver.is_online && isFullyVerified()) ? 'أنت غير متصل.'
        : hiddenCount ? `ماكو طلبات ضمن ${prefs.radiusKm} كم، أكو ${hiddenCount} أبعد.` : 'ماكو طلبات هسه، ننتظر...';
    }
  }

  async function acceptRide(id) {
    if (acceptingId !== null) return;
    acceptingId = id;
    renderRequests();
    try {
      const { error } = await db.rpc('accept_ride', { p_ride_id: id });
      const check = await db.from('rides').select('*').eq('id', id).eq('driver_id', user.id).maybeSingle();
      if (error || !check.data || !ACTIVE.includes(check.data.status)) {
        const msg = error && String(error.message).includes('رصيد المحفظة')
          ? error.message : 'ما نگدر نقبلها، يمكن أخذها كابتن ثاني أو انلغت';
        toast(msg, 'error');
      } else {
        openRides = [];
        startGps();
        await setRide(check.data);
        sendLocation();
      }
    } catch (err) {
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
    } finally {
      acceptingId = null;
      renderRequests();
    }
    await reload();
  }

  async function setRide(row) {
    const previous = ride;
    ride = row;
    if (previous && (!row || row.id !== previous.id)) endRideExtras(previous.id);
    document.dispatchEvent(new CustomEvent('masar:ride', { detail: row }));
    syncRideUi();
    if (!row) {
      stopWait();
      if (previous) {
        const last = await db.from('rides').select('status').eq('id', previous.id).maybeSingle();
        if (last.data && last.data.status === 'cancelled' && previous.id !== selfCancelledId) toast('الزبون ألغى الرحلة', 'error');
        if (!driver.is_online || !isFullyVerified()) stopGps();
      }
      $('activeRide').classList.add('hidden');
      if (targetMarker) targetMarker.remove();
      targetMarker = null;
      return;
    }
    startGps();
    const stage = STAGES[row.status];
    if (!stage) return;
    const toDropoff = row.status === 'in_progress';
    const target = toDropoff ? [row.dropoff_lat, row.dropoff_lng] : [row.pickup_lat, row.pickup_lng];
    const isWallet = row.payment_method === 'wallet';
    $('activeRide').classList.remove('hidden');
    $('rideStatus').textContent = stage.title;
    $('ridePickup').textContent = shortAddress(row.pickup_address);
    $('rideDropoff').textContent = shortAddress(row.dropoff_address);
    $('rideFare').innerHTML = `<span>${escapeHtml(formatIQD(row.estimated_fare_iqd))}</span><i></i><span>${isWallet ? 'محفظة' : 'نقدي'}</span>`;
    $('walletNote').classList.toggle('hidden', !isWallet);
    $('stageText').textContent = stage.button;
    $('navText').textContent = toDropoff ? 'ملاحة للوجهة' : 'ملاحة للزبون';
    updateNavLink();
    renderRideExtras();
    if (targetMarker) targetMarker.setLatLng(target);
    else targetMarker = L.circleMarker(target, { radius: 10, color: '#fff', weight: 3, fillColor: '#00C875', fillOpacity: 1 }).addTo(map);
    if (!previous || previous.id !== row.id) {
      const rideId = row.id;
      map.setView(target, 15);
      $('customerName').textContent = '...';
      $('contactRow').classList.add('hidden');
      const { data } = await db.from('profiles').select('full_name,phone').eq('id', row.customer_id).maybeSingle();
      if (!ride || ride.id !== rideId) return;
      if (!data) {
        $('customerName').textContent = 'غير معروف';
        return;
      }
      $('customerName').textContent = data.full_name;
      const phone = M.normalizePhone(data.phone);
      if (!phone) return;
      $('callLink').href = 'tel:' + phone;
      $('waLink').href = 'https://wa.me/' + phone.slice(1);
      $('contactRow').classList.remove('hidden');
    }
  }

  on('stageBtn', 'click', async () => {
    if (!ride) return;
    const stage = STAGES[ride.status];
    if (!stage) return;
    const { next } = stage;
    if (next === 'completed' && !confirm('متأكد وصلتوا وتريد تنهي الرحلة؟')) return;
    $('stageBtn').disabled = true;
    const rideId = ride.id;
    try {
      const change = { status: next };
      if (next === 'completed') change.final_fare_iqd = ride.estimated_fare_iqd;
      const { data, error } = await db.from('rides').update(change)
        .eq('id', ride.id).eq('driver_id', user.id).eq('status', ride.status).select();
      if (error || !data || !data.length) {
        toast(error ? 'خطأ: ' + error.message : 'ما تحدثت الرحلة، تأكد من حالتها', 'error');
      } else if (next === 'completed') {
        toast('عاشت إيدك، اكتملت الرحلة', 'success');
        document.dispatchEvent(new CustomEvent('masar:ride-completed'));
        document.dispatchEvent(new CustomEvent('masar:ride-summary', {
          detail: { ...data[0], customer_name: $('customerName').textContent }
        }));
        refreshWallet();
        const stopNow = readStore(STOP_KEY) === String(rideId);
        endRideExtras(rideId);
        ride = null;
        await setRide(null);
        if (stopNow && await setOnline(false)) {
          stopGps();
          toast('تم إيقاف استقبال الطلبات كما طلبت');
        } else if (!driver.is_online || !isFullyVerified()) stopGps();
        loadEarnings();
      }
    } catch (err) {
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
    } finally {
      $('stageBtn').disabled = false;
    }
    await reload();
  });

  /* ---------- الأرباح، ساعات العمل، والتقارير ---------- */
  function rideDate(r) {
    return new Date(r.completed_at || r.created_at);
  }

  function rideMinutes(r) {
    if (r.accepted_at && r.completed_at) {
      const diff = (new Date(r.completed_at) - new Date(r.accepted_at)) / 60000;
      if (diff > 0 && diff <= 600) {
        return { minutes: Math.max(1, diff), estimated: false };
      }
    }
    return { minutes: Math.max(0, Number(r.duration_min) || 0), estimated: true };
  }

  function summarize(rows) {
    let total = 0, cash = 0, wallet = 0, net = 0, minutes = 0, hasEstimated = false;
    rows.forEach((r) => {
      const fare = Number(r.final_fare_iqd ?? r.estimated_fare_iqd ?? 0);
      const commission = Number(r.commission_iqd ?? 0);
      total += fare;
      if (r.payment_method === 'wallet') wallet += fare;
      else cash += fare;
      net += Math.max(0, fare - commission);
      const m = rideMinutes(r);
      minutes += m.minutes;
      if (m.estimated) hasEstimated = true;
    });
    const hours = minutes / 60;
    const hasHourlyRate = minutes >= MIN_RATE_MINUTES && total > 0;
    const rate = hasHourlyRate ? Math.round((total / hours) / 250) * 250 : 0;
    const avgPerTrip = rows.length > 0 ? Math.round((total / rows.length) / 250) * 250 : 0;
    return {
      trips: rows.length,
      total,
      cash,
      wallet,
      net,
      minutes,
      hours,
      rate,
      hasHourlyRate,
      avgPerTrip,
      hasEstimated
    };
  }

  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function startOfIraqiWeek(d) {
    const base = startOfDay(d);
    const offset = (base.getDay() + 1) % 7; // السبت = 0
    base.setDate(base.getDate() - offset);
    return base;
  }

  function buildPeriodData(done, period) {
    const now = new Date();
    const buckets = [];

    if (period === 'day') {
      const todayStart = startOfDay(now);
      for (let i = 0; i < 7; i++) {
        const from = new Date(todayStart);
        from.setDate(from.getDate() - i);
        const to = new Date(from);
        to.setDate(to.getDate() + 1);
        const label = i === 0 ? 'اليوم' : i === 1 ? 'أمس' : from.toLocaleDateString('ar-IQ', { weekday: 'long' });
        const rows = done.filter((r) => { const t = rideDate(r); return t >= from && t < to; });
        buckets.push({ label, stats: summarize(rows) });
      }
      return { title: 'إجمالي أرباح اليوم', current: buckets[0].stats, buckets };
    }

    if (period === 'week') {
      const weekStart = startOfIraqiWeek(now);
      for (let i = 0; i < 4; i++) {
        const from = new Date(weekStart);
        from.setDate(from.getDate() - i * 7);
        const to = new Date(from);
        to.setDate(to.getDate() + 7);
        const endDisplay = new Date(to.getTime() - 86400000);
        const label = i === 0 ? 'هذا الأسبوع' : i === 1 ? 'الأسبوع الماضي'
          : `${from.getDate()}/${from.getMonth() + 1} - ${endDisplay.getDate()}/${endDisplay.getMonth() + 1}`;
        const rows = done.filter((r) => { const t = rideDate(r); return t >= from && t < to; });
        buckets.push({ label, stats: summarize(rows) });
      }
      return { title: 'إجمالي أرباح الأسبوع', current: buckets[0].stats, buckets };
    }

    if (period === 'month') {
      for (let i = 0; i < 6; i++) {
        const from = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
        const label = i === 0 ? 'هذا الشهر' : from.toLocaleDateString('ar-IQ', { month: 'long', year: 'numeric' });
        const rows = done.filter((r) => { const t = rideDate(r); return t >= from && t < to; });
        buckets.push({ label, stats: summarize(rows) });
      }
      return { title: 'إجمالي أرباح الشهر', current: buckets[0].stats, buckets };
    }

    const years = new Set([now.getFullYear()]);
    done.forEach((r) => years.add(rideDate(r).getFullYear()));
    [...years].sort((a, b) => b - a).forEach((y) => {
      const from = new Date(y, 0, 1);
      const to = new Date(y + 1, 0, 1);
      const rows = done.filter((r) => { const t = rideDate(r); return t >= from && t < to; });
      buckets.push({ label: String(y), stats: summarize(rows) });
    });
    return { title: 'إجمالي أرباح السنة', current: buckets[0].stats, buckets };
  }

  function renderReport() {
    const done = allRides.filter((r) => r.status === 'completed');
    const data = buildPeriodData(done, reportPeriod);
    const c = data.current;

    if ($('sumLabel')) $('sumLabel').textContent = data.title;
    if ($('sumTotal')) $('sumTotal').textContent = formatIQD(c.total);
    if ($('sumRate')) {
      if (c.trips === 0) $('sumRate').textContent = 'معدل الربح: 0 د.ع / ساعة';
      else if (c.hasHourlyRate) $('sumRate').textContent = `معدل الربح: ${formatIQD(c.rate)} / ساعة`;
      else $('sumRate').textContent = `متوسط الرحلة: ${formatIQD(c.avgPerTrip)}`;
    }
    if ($('sumTrips')) $('sumTrips').textContent = formatTrips(c.trips);
    if ($('sumHours')) $('sumHours').textContent = formatWorkTime(c.minutes, true);
    if ($('hoursNote')) $('hoursNote').classList.toggle('hidden', !(c.trips > 0 && c.hasEstimated));
    if ($('sumCash')) $('sumCash').textContent = formatIQD(c.cash);
    if ($('sumWallet')) $('sumWallet').textContent = formatIQD(c.wallet);
    if ($('sumNet')) $('sumNet').textContent = formatIQD(c.net);

    if ($('periodRows')) {
      $('periodRows').innerHTML = data.buckets.map((b) => `
        <tr>
          <td>${escapeHtml(b.label)}</td>
          <td>${b.stats.trips}</td>
          <td>${formatTableTime(b.stats.minutes)}</td>
          <td>${escapeHtml(formatIQD(b.stats.total))}</td>
        </tr>`).join('');
    }
  }

  document.querySelectorAll('[data-period]').forEach((b) => {
    b.onclick = () => {
      reportPeriod = b.dataset.period;
      setTabs('period', reportPeriod);
      renderReport();
    };
  });

  async function loadEarnings() {
    if (!user) return;
    if (earningsPromise) return earningsPromise;
    earningsPromise = (async () => {
      const all = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('rides').select('*').eq('driver_id', user.id)
          .order('created_at', { ascending: false }).range(from, from + 999);
        if (error) {
          toast('تعذر تحميل السجل', 'error');
          return;
        }
        all.push(...data);
        if (data.length < 1000) break;
      }
      allRides = all;
      const done = all.filter((r) => r.status === 'completed');
      const todayStart = startOfDay(new Date());
      const todayDone = done.filter((r) => rideDate(r) >= todayStart);
      const todayStats = summarize(todayDone);
      const allStats = summarize(done);

      if ($('todayTotal')) $('todayTotal').textContent = formatIQD(todayStats.total);
      if ($('allTotal')) $('allTotal').textContent = formatIQD(allStats.total);
      if ($('drawerTodayEarn')) $('drawerTodayEarn').textContent = formatIQD(todayStats.total);
      if ($('drawerTodayHours')) $('drawerTodayHours').textContent = formatWorkTime(todayStats.minutes);
      if ($('profTrips')) $('profTrips').textContent = formatTrips(done.length);

      if ($('history')) {
        $('history').innerHTML = all.slice(0, 30).map((r) =>
          `<div class="card"><strong>${escapeHtml(shortAddress(r.dropoff_address))}</strong><p class="muted">${new Date(r.created_at).toLocaleString('ar-IQ')}</p><p>${formatIQD(r.final_fare_iqd ?? r.estimated_fare_iqd)} <span class="badge">${r.status === 'completed' ? 'مكتملة' : r.status === 'cancelled' ? 'ملغاة' : 'جارية'}</span></p></div>`
        ).join('') || 'بعد ما عندك رحلات.';
      }

      if ($('reportScreen') && !$('reportScreen').classList.contains('hidden')) {
        renderReport();
      }
    })();

    try {
      await earningsPromise;
    } finally {
      earningsPromise = null;
    }
  }

  function switchView(view) {
    setTabs('view', view);
    $('workView').classList.toggle('hidden', view !== 'work');
    $('earnView').classList.toggle('hidden', view !== 'earn');
    if (view === 'earn') loadEarnings();
  }

  document.querySelectorAll('[data-view]').forEach((b) => {
    b.onclick = () => switchView(b.dataset.view);
  });

  async function doLogout() {
    if (ride) return toast('أنهِ الرحلة قبل تسجيل الخروج', 'error');
    if (!confirm('متأكد تريد تسجيل الخروج؟')) return;
    if (driver && driver.is_online && !(await setOnline(false))) return;
    closeKycScreen();
    closeDrawer();
    closeReport();
    closeProfile();
    closeSettings();
    stopWait();
    stopGps();
    if (channel) db.removeChannel(channel);
    await db.auth.signOut();
    location.reload();
  }

  on('settingsLogout', 'click', doLogout);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !driver) return;
    if (watchId !== null) keepAwake();
    if (map) reload();
  });

  async function boot() {
    try {
      const { data, error } = await db.auth.getSession();
      if (error) throw error;
      if (data.session) await start(data.session.user);
      else show('auth');
    } catch (err) {
      fail('تعذر فحص الجلسة، تأكد من الإنترنت');
    }
  }

  boot();
})();
