(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml } = M;
  const $ = (id) => document.getElementById(id);
  const on = (id, event, fn) => { const el = $(id); if (el) el.addEventListener(event, fn); };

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

  let authMode = 'login', user, profile, driver, driverPrivate = null, ride = null;
  let map = null, meMarker = null, targetMarker = null, position = null, watchId = null, wakeLock = null, audio = null;
  let openRides = [], allRides = [], seen = new Set(), rejected = new Set();
  let sending = false, loading = false, loadingPrivate = false;
  let channel = null, reloadTimer = null, pollTimer = null, locTimer = null;
  let sortedFrom = null, shownOrder = '', orderChangedAt = 0, acceptingId = null;
  let tierTitles = { ...TIER_FALLBACK };
  let nidRevealed = false, reportPeriod = 'day', selfieUrlCache = '';
  const RESORT_METERS = 50;
  const MAX_SHOWN = 10;
  let renderedKey = '';

  const prefs = {
    sound: localStorage.getItem('masar_sound') !== '0',
    wake: localStorage.getItem('masar_wake') !== '0'
  };
  if ($('soundToggle')) $('soundToggle').checked = prefs.sound;
  if ($('wakeToggle')) $('wakeToggle').checked = prefs.wake;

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

  function maskNationalId(nid) {
    const clean = String(nid || '').trim();
    if (!clean) return 'غير مضافة';
    if (clean.length <= 4) return clean;
    return '•'.repeat(clean.length - 4) + clean.slice(-4);
  }

  function tierLabel(code) {
    return tierTitles[code] || code || '-';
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
    if (!position || !driver || !driver.is_online || ride || !openRides.length) return;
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

  /* ---------- ضغط ورفع وعرض صورة الكابتن ---------- */
  function setAvatarSrc(url) {
    [
      ['profSelfie', 'profSelfieFallback'],
      ['topSelfie', 'topSelfieFallback']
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

  function compressImage(file, maxSize = 512, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        const out = Math.min(maxSize, side);
        const canvas = document.createElement('canvas');
        canvas.width = out;
        canvas.height = out;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('تعذر ضغط الصورة'));
        }, 'image/jpeg', quality);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('صيغة الصورة غير مدعومة'));
      };
      img.src = url;
    });
  }

  async function uploadSelfieFile(file, opts = {}) {
    if (!file || !user) return null;
    let payload = file;
    let contentType = 'image/jpeg';
    try {
      payload = await compressImage(file, 512, 0.82);
    } catch (err) {
      if (file.size > 5 * 1024 * 1024) {
        toast('حجم الصورة كبير جداً، اختر صورة أصغر', 'error');
        return null;
      }
      contentType = file.type || 'image/jpeg';
    }

    const path = `${user.id}/selfie.jpg`;
    const up = await db.storage.from('driver-selfies').upload(path, payload, {
      upsert: true,
      contentType,
      cacheControl: '3600'
    });
    if (up.error) {
      toast('فشل رفع الصورة: ' + up.error.message, 'error');
      return null;
    }

    const priv = await db.from('driver_private').upsert(
      { user_id: user.id, selfie_path: path },
      { onConflict: 'user_id' }
    ).select().maybeSingle();

    if (priv.error) {
      toast('رُفعت الصورة لكن تعذر ربطها بالحساب: ' + priv.error.message, 'error');
      return null;
    }

    driverPrivate = priv.data || { ...(driverPrivate || {}), selfie_path: path };
    if (selfieUrlCache && selfieUrlCache.startsWith('blob:')) {
      URL.revokeObjectURL(selfieUrlCache);
    }
    selfieUrlCache = URL.createObjectURL(payload);
    setAvatarSrc(selfieUrlCache);
    if (!opts.silentSuccess) toast('تم تحديث صورتك بنجاح', 'success');
    return path;
  }

  async function loadDriverPrivate() {
    if (!user || loadingPrivate) return;
    loadingPrivate = true;
    try {
      const { data, error } = await db.from('driver_private').select('*').eq('user_id', user.id).maybeSingle();
      if (error) return;
      driverPrivate = data;
      renderNationalId();
      if (data && data.selfie_path && !selfieUrlCache) {
        const signed = await db.storage.from('driver-selfies').createSignedUrl(data.selfie_path, 3600);
        if (!signed.error && signed.data && signed.data.signedUrl) {
          selfieUrlCache = signed.data.signedUrl;
          setAvatarSrc(selfieUrlCache);
        }
      }
    } finally {
      loadingPrivate = false;
    }
  }

  /* ---------- ملف الكابتن، تقرير الأرباح، والإعدادات ---------- */
  function openProfile() {
    closeSettings();
    closeReport();
    if ($('profileScreen')) $('profileScreen').classList.remove('hidden');
    if ($('menuBtn')) $('menuBtn').setAttribute('aria-expanded', 'true');
    renderProfile();
    loadDriverPrivate();
    loadEarnings();
  }

  function closeProfile() {
    if ($('profileScreen')) $('profileScreen').classList.add('hidden');
    if ($('menuBtn')) $('menuBtn').setAttribute('aria-expanded', 'false');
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
    closeReport();
    closeProfile();
    if ($('settingsOverlay')) $('settingsOverlay').classList.remove('hidden');
  }

  function closeSettings() {
    if ($('settingsOverlay')) $('settingsOverlay').classList.add('hidden');
  }

  on('menuBtn', 'click', openProfile);
  on('avatarBtn', 'click', openProfile);
  on('profileClose', 'click', closeProfile);
  on('earnCard', 'click', openReport);
  on('reportBack', 'click', closeReport);
  on('settingsBtn', 'click', openSettings);
  on('settingsClose', 'click', closeSettings);
  on('settingsOverlay', 'click', (e) => {
    if (e.target === $('settingsOverlay')) closeSettings();
  });

  on('profPhotoBtn', 'click', () => {
    if ($('profPhotoInput')) $('profPhotoInput').click();
  });

  on('profPhotoInput', 'change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if ($('profPhotoBtn')) $('profPhotoBtn').disabled = true;
    await uploadSelfieFile(file);
    if ($('profPhotoBtn')) $('profPhotoBtn').disabled = false;
  });

  on('nidToggle', 'click', () => {
    nidRevealed = !nidRevealed;
    renderNationalId();
  });

  on('walletBtn', 'click', () => {
    toast('السحب والشحن الإلكتروني غير مفعّل بعد، راجع الإدارة.');
  });

  on('supportBtn', 'click', () => {
    const raw = APP.supportPhone || APP.supportWhatsapp || '';
    const phone = M.normalizePhone(raw);
    if (!phone) return toast('أضف رقم الدعم (supportPhone) في ملف config.js');
    window.open('https://wa.me/' + phone.slice(1) + '?text=' + encodeURIComponent('مرحباً، أحتاج مساعدة في حساب الكابتن - مسار'), '_blank', 'noopener');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('settingsOverlay') && !$('settingsOverlay').classList.contains('hidden')) return closeSettings();
    if ($('reportScreen') && !$('reportScreen').classList.contains('hidden')) return closeReport();
    if ($('profileScreen') && !$('profileScreen').classList.contains('hidden')) closeProfile();
  });

  on('soundToggle', 'change', () => {
    prefs.sound = $('soundToggle').checked;
    localStorage.setItem('masar_sound', prefs.sound ? '1' : '0');
  });

  on('wakeToggle', 'change', () => {
    prefs.wake = $('wakeToggle').checked;
    localStorage.setItem('masar_wake', prefs.wake ? '1' : '0');
    if (!prefs.wake && wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    } else if (prefs.wake && watchId !== null) {
      keepAwake();
    }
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
    const { data, error } = authMode === 'login'
      ? await db.auth.signInWithPassword({ email, password })
      : await db.auth.signUp({ email, password, options: { data: { full_name: name, phone, role: 'driver' } } });
    if (error || !data.session) $('authBtn').disabled = false;
    if (error) return toast(authMode === 'login' ? 'تعذر الدخول، تأكد من الرقم وكلمة المرور' : 'تعذر التسجيل: ' + error.message, 'error');
    if (!data.session) return toast('أوقف خيار Confirm Email من إعدادات Supabase', 'error');
    try {
      await start(data.session.user);
    } catch (err) {
      fail('صار خطأ بالاتصال، حاول مرة ثانية');
    }
    $('authBtn').disabled = false;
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
    const rawNid = $('carNationalId') ? M.toEnglishDigits($('carNationalId').value.trim()).replace(/\s+/g, '') : '';
    const selfieFile = $('carSelfie') && $('carSelfie').files ? $('carSelfie').files[0] : null;

    if (!row.vehicle_model || !row.vehicle_color || !row.plate_number || !row.vehicle_tier) {
      return toast('أكمل كل الحقول المطلوبة', 'error');
    }
    if (rawNid && !/^\d{8,16}$/.test(rawNid)) {
      return toast('رقم الهوية يجب أن يكون أرقاماً فقط (عادةً 12 رقماً)', 'error');
    }

    $('carBtn').disabled = true;
    const { data, error } = await db.from('drivers').insert(row).select().single();
    if (error) {
      $('carBtn').disabled = false;
      return toast('ما انحفظت البيانات: ' + error.message, 'error');
    }
    driver = data;

    if (rawNid) {
      const priv = await db.from('driver_private').upsert(
        { user_id: user.id, national_id: rawNid },
        { onConflict: 'user_id' }
      ).select().maybeSingle();
      if (priv.error) toast('تعذر حفظ رقم الهوية: ' + priv.error.message, 'error');
      else if (priv.data) driverPrivate = priv.data;
    }

    if (selfieFile) {
      await uploadSelfieFile(selfieFile, { silentSuccess: true });
    }

    $('carBtn').disabled = false;
    await openApp();
  });

  async function openApp() {
    show('app');
    if (!map) {
      map = L.map('map').setView(APP.center, APP.zoom);
      L.tileLayer(APP.tileUrl, { attribution: APP.tileAttribution, maxZoom: 19 }).addTo(map);
    }
    setTimeout(() => map && map.invalidateSize(), 100);
    renderDriver();
    if (!channel) {
      channel = db.channel('driver-' + user.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rides' }, scheduleReload)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers', filter: 'user_id=eq.' + user.id }, scheduleReload)
        .subscribe();
    }
    if (!pollTimer) pollTimer = setInterval(reload, 10000);
    if (!locTimer) locTimer = setInterval(sendLocation, APP.locationIntervalMs);
    await reload();
    loadDriverPrivate();
    loadEarnings();
    if (driver.is_online) startGps();
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(reload, 500);
  }

  /* ---------- بيانات الكابتن والملف الشخصي ---------- */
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
    const verified = driver.is_verified === true;
    const online = driver.is_online === true;

    if (profile) {
      if ($('profName')) $('profName').textContent = profile.full_name || 'كابتن';
      if ($('profPhone')) $('profPhone').textContent = profile.phone || '';
    }
    renderNationalId();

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
      $('docsStatus').textContent = verified ? 'موثّق' : 'بانتظار المراجعة';
      $('docsStatus').classList.toggle('wait', !verified);
    }

    const balance = Number(driver.wallet_balance ?? 0);
    if ($('walletBalance')) $('walletBalance').textContent = formatIQD(balance);
  }

  function renderDriver() {
    const verified = driver.is_verified === true;
    const online = driver.is_online === true;
    $('verifyText').textContent = verified ? 'موثّق' : 'بانتظار التوثيق';
    $('verifyBadge').classList.toggle('wait', !verified);
    $('avatarBtn').classList.toggle('online', online);
    $('avatarBtn').setAttribute('aria-label', online ? 'حسابي، متصل' : 'حسابي، غير متصل');
    $('onlineBtn').disabled = !verified;
    $('onlineBtn').textContent = online ? 'متصل، اضغط للتوقف' : 'ابدأ استقبال الطلبات';
    $('onlineBtn').className = 'btn btn-block ' + (online ? 'btn-danger' : 'btn-primary');
    $('onlineHint').textContent = online ? 'خلّي التطبيق مفتوح والشاشة شغّالة حتى يوصل موقعك.' : '';
    renderProfile();
  }

  /* ---------- الصوت وGPS ---------- */
  function beep() {
    if (!prefs.sound) return;
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    if (!audio) return;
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
    if (!prefs.wake) return;
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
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
    if (!position || sending || !driver || !(driver.is_online || ride)) return;
    sending = true;
    const { lat, lng } = position;
    const jobs = [db.from('drivers').update({ current_lat: lat, current_lng: lng, updated_at: new Date().toISOString() }).eq('user_id', user.id)];
    if (ride) jobs.push(db.from('rides').update({ driver_lat: lat, driver_lng: lng }).eq('id', ride.id).in('status', ACTIVE));
    const results = await Promise.all(jobs);
    if (results.some((r) => r.error)) toast('ما انرسل موقعك، تأكد من الإنترنت', 'error');
    sending = false;
  }

  async function setOnline(value) {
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
    $('onlineBtn').disabled = true;
    const ok = await setOnline(!driver.is_online);
    if (!ok) return renderDriver();
    if (driver.is_online) startGps();
    else if (!ride) stopGps();
    await reload();
  });

  /* ---------- الطلبات والرحلة النشطة ---------- */
  async function reload() {
    if (loading || !user) return;
    loading = true;
    try {
      const own = await db.from('drivers').select('*').eq('user_id', user.id).single();
      if (!own.error) {
        driver = own.data;
        renderDriver();
      }
      const current = await db.from('rides').select('*').eq('driver_id', user.id)
        .in('status', ACTIVE).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (current.error) return;
      await setRide(current.data);
      openRides = [];
      if (!ride && driver.is_online && driver.is_verified) {
        const res = await db.from('rides').select('*').eq('status', 'requested').is('driver_id', null)
          .eq('city', APP.city).eq('tier_code', driver.vehicle_tier).order('created_at', { ascending: false }).limit(100);
        if (res.error) toast('تعذر تحميل الطلبات: ' + res.error.message, 'error');
        else openRides = res.data.filter((r) => !rejected.has(r.id));
      }
      if (openRides.some((r) => !seen.has(r.id))) beep();
      openRides.forEach((r) => seen.add(r.id));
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
    const list = sortedRides(from).slice(0, MAX_SHOWN);
    const order = list.map((r) => r.id).join();
    if (shownOrder && order !== shownOrder) orderChangedAt = Date.now();
    shownOrder = order;

    const counter = $('requestsCount');
    counter.classList.toggle('hidden', !list.length);
    counter.textContent = openRides.length > list.length
      ? `أقرب ${list.length} من ${openRides.length} طلب`
      : `عدد الطلبات: ${list.length}`;

    const key = JSON.stringify([acceptingId, Boolean(ride), driver.is_online, openRides.length,
      list.map((r) => [r.id, distanceLabel(from, distanceToPickup(from, r))])]);
    if (key === renderedKey) return;
    renderedKey = key;

    box.innerHTML = '';
    list.forEach((r, index) => {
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
            <span class="req-chip">${ICONS.gauge}${Number(r.distance_km)} كم</span>
            <span class="req-chip">${ICONS.timer}${Number(r.duration_min)} دقيقة</span>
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
    if (!list.length && !ride) box.textContent = driver.is_online ? 'ماكو طلبات هسه، ننتظر...' : 'أنت غير متصل.';
  }

  async function acceptRide(id) {
    if (acceptingId !== null) return;
    acceptingId = id;
    renderRequests();
    try {
      const { error } = await db.rpc('accept_ride', { p_ride_id: id });
      const check = await db.from('rides').select('*').eq('id', id).eq('driver_id', user.id).maybeSingle();
      if (error || !check.data || !ACTIVE.includes(check.data.status)) {
        toast('ما نگدر نقبلها، يمكن أخذها كابتن ثاني أو انلغت', 'error');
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
    if (!row) {
      if (previous) {
        const last = await db.from('rides').select('status').eq('id', previous.id).maybeSingle();
        if (last.data && last.data.status === 'cancelled') toast('الزبون ألغى الرحلة', 'error');
        if (!driver.is_online) stopGps();
      }
      $('activeRide').classList.add('hidden');
      if (targetMarker) targetMarker.remove();
      targetMarker = null;
      return;
    }
    startGps();
    const stage = STAGES[row.status];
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
    $('navLink').href = `https://www.google.com/maps/dir/?api=1&destination=${target[0]},${target[1]}&travelmode=driving`;
    if (targetMarker) targetMarker.setLatLng(target);
    else targetMarker = L.circleMarker(target, { radius: 10, color: '#fff', weight: 3, fillColor: '#00C875', fillOpacity: 1 }).addTo(map);
    if (!previous || previous.id !== row.id) {
      map.setView(target, 15);
      $('customerName').textContent = '...';
      $('contactRow').classList.add('hidden');
      const { data } = await db.from('profiles').select('full_name,phone').eq('id', row.customer_id).maybeSingle();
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
    const { next } = STAGES[ride.status];
    if (next === 'completed' && !confirm('متأكد وصلتوا وتريد تنهي الرحلة؟')) return;
    $('stageBtn').disabled = true;
    const change = { status: next };
    if (next === 'completed') change.final_fare_iqd = ride.estimated_fare_iqd;
    const { data, error } = await db.from('rides').update(change)
      .eq('id', ride.id).eq('driver_id', user.id).eq('status', ride.status).select();
    if (error || !data.length) toast('ما تحدثت الرحلة، تأكد من حالتها', 'error');
    else if (next === 'completed') {
      toast('عاشت إيدك، اكتملت الرحلة', 'success');
      ride = null;
      if (!driver.is_online) stopGps();
      loadEarnings();
    }
    $('stageBtn').disabled = false;
    await reload();
  });

  /* ---------- الأرباح، ساعات العمل، والتقارير ---------- */
  function rideDate(r) {
    return new Date(r.completed_at || r.created_at);
  }

  function rideMinutes(r) {
    if (r.accepted_at && r.completed_at) {
      const diff = (new Date(r.completed_at) - new Date(r.accepted_at)) / 60000;
      if (diff >= 1 && diff <= 600) return { minutes: diff, estimated: false };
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
    const rate = hours > 0 ? Math.round(total / hours) : 0;
    return { trips: rows.length, total, cash, wallet, net, hours, rate, hasEstimated };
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
    if ($('sumRate')) $('sumRate').textContent = `معدل الربح: ${formatIQD(c.rate)} / ساعة`;
    if ($('sumTrips')) $('sumTrips').textContent = formatTrips(c.trips);
    if ($('sumHours')) $('sumHours').textContent = `${c.hours.toFixed(1)} ساعة عمل`;
    if ($('hoursNote')) $('hoursNote').classList.toggle('hidden', !(c.trips > 0 && c.hasEstimated));
    if ($('sumCash')) $('sumCash').textContent = formatIQD(c.cash);
    if ($('sumWallet')) $('sumWallet').textContent = formatIQD(c.wallet);
    if ($('sumNet')) $('sumNet').textContent = formatIQD(c.net);

    if ($('periodRows')) {
      $('periodRows').innerHTML = data.buckets.map((b) => `
        <tr>
          <td>${escapeHtml(b.label)}</td>
          <td>${b.stats.trips}</td>
          <td>${b.stats.hours.toFixed(1)}</td>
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

  on('exportBtn', 'click', () => {
    const done = allRides.filter((r) => r.status === 'completed');
    const data = buildPeriodData(done, reportPeriod);
    const lines = [
      ['الفترة', 'عدد الرحلات', 'الساعات', 'إجمالي الأرباح (د.ع)', 'نقدي (د.ع)', 'محفظة (د.ع)', 'صافي الربح (د.ع)'].join(','),
      ...data.buckets.map((b) => [
        `"${b.label.replace(/"/g, '""')}"`,
        b.stats.trips,
        b.stats.hours.toFixed(1),
        b.stats.total,
        b.stats.cash,
        b.stats.wallet,
        b.stats.net
      ].join(','))
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `masar-earnings-${reportPeriod}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  async function loadEarnings() {
    if (!user) return;
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('rides').select('*').eq('driver_id', user.id)
        .order('created_at', { ascending: false }).range(from, from + 999);
      if (error) return toast('تعذر تحميل السجل', 'error');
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
    if ($('todayEarn')) $('todayEarn').textContent = formatIQD(todayStats.total);
    if ($('todayHours')) $('todayHours').textContent = `${todayStats.hours.toFixed(1)} ساعة`;
    if ($('profTrips')) $('profTrips').textContent = formatTrips(done.length);

    if ($('history')) {
      $('history').innerHTML = all.slice(0, 30).map((r) =>
        `<div class="card"><strong>${escapeHtml(shortAddress(r.dropoff_address))}</strong><p class="muted">${new Date(r.created_at).toLocaleString('ar-IQ')}</p><p>${formatIQD(r.final_fare_iqd ?? r.estimated_fare_iqd)} <span class="badge">${r.status === 'completed' ? 'مكتملة' : r.status === 'cancelled' ? 'ملغاة' : 'جارية'}</span></p></div>`
      ).join('') || 'بعد ما عندك رحلات.';
    }

    if ($('reportScreen') && !$('reportScreen').classList.contains('hidden')) {
      renderReport();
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
    if (driver && driver.is_online && !(await setOnline(false))) return;
    closeReport();
    closeProfile();
    closeSettings();
    stopGps();
    if (channel) db.removeChannel(channel);
    await db.auth.signOut();
    location.reload();
  }

  on('logoutBtn', 'click', doLogout);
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
