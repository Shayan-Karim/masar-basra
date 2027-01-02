(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml } = M;
  const $ = (id) => document.getElementById(id);
  const ACTIVE = ['accepted', 'arrived', 'in_progress'];
  const STAGES = {
    accepted: { title: 'روح على الزبون', next: 'arrived', button: 'وصلت' },
    arrived: { title: 'بانتظار الزبون', next: 'in_progress', button: 'ابدأ الرحلة' },
    in_progress: { title: 'الرحلة جارية', next: 'completed', button: 'أنهِ الرحلة' }
  };

  let authMode = 'login', user, profile, driver, ride = null;
  let map, meMarker, targetMarker, position = null, watchId = null, wakeLock = null, audio = null;
  let openRides = [], seen = new Set(), rejected = new Set();
  let sending = false, loading = false, channel, reloadTimer;
  let sortedFrom = null, shownOrder = '', orderChangedAt = 0, acceptingId = null;
  const RESORT_METERS = 50; // أقل حركة تستدعي إعادة ترتيب الطلبات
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
    $('authBtn').disabled = true;
    return;
  }

  /* ---------- اختصار العنوان (للعرض فقط) ---------- */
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
    if (!position || !driver.is_online || ride || !openRides.length) return;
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
    $('bootText').textContent = message;
    $('bootSpinner').classList.add('hidden');
    $('bootRetry').classList.remove('hidden');
  }

  function show(screen) {
    hideBoot();
    ['auth', 'car', 'app'].forEach((s) => $(s + 'Screen').classList.toggle('hidden', s !== screen));
  }

  /* ---------- الدرج الجانبي ونافذة الإعدادات ---------- */
  function openDrawer() {
    $('drawer').classList.add('open');
    $('menuBtn').setAttribute('aria-expanded', 'true');
  }

  function closeDrawer() {
    $('drawer').classList.remove('open');
    $('menuBtn').setAttribute('aria-expanded', 'false');
  }

  function openSettings() {
    closeDrawer();
    $('settingsOverlay').classList.remove('hidden');
  }

  function closeSettings() {
    $('settingsOverlay').classList.add('hidden');
  }

  $('menuBtn').onclick = openDrawer;
  $('avatarBtn').onclick = openDrawer;
  $('drawerClose').onclick = closeDrawer;
  $('drawerBackdrop').onclick = closeDrawer;
  $('settingsBtn').onclick = openSettings;
  $('settingsClose').onclick = closeSettings;
  $('settingsOverlay').onclick = (e) => {
    if (e.target === $('settingsOverlay')) closeSettings();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDrawer();
      closeSettings();
    }
  });

  $('soundToggle').onchange = () => {
    prefs.sound = $('soundToggle').checked;
    localStorage.setItem('masar_sound', prefs.sound ? '1' : '0');
  };

  $('wakeToggle').onchange = () => {
    prefs.wake = $('wakeToggle').checked;
    localStorage.setItem('masar_wake', prefs.wake ? '1' : '0');
    if (!prefs.wake && wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    } else if (prefs.wake && watchId !== null) {
      keepAwake();
    }
  };

  /* ---------- الدخول والتسجيل ---------- */
  document.querySelectorAll('[data-auth]').forEach((b) => b.onclick = () => {
    authMode = b.dataset.auth;
    setTabs('auth', authMode);
    $('nameField').classList.toggle('hidden', authMode === 'login');
    $('authBtn').textContent = authMode === 'login' ? 'دخول' : 'أنشئ الحساب';
  });

  $('authForm').onsubmit = async (e) => {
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
  };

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
    const res = await db.from('drivers').select('*').eq('user_id', user.id).maybeSingle();
    if (res.error) return fail('تعذر تحميل بيانات السيارة: ' + res.error.message);
    driver = res.data;
    if (driver) return openApp();
    const tiers = await db.from('pricing_rules').select('tier_code,title_ar').eq('city', APP.city).eq('is_active', true);
    if (tiers.error) return fail('تعذر تحميل الفئات');
    $('carTier').innerHTML = tiers.data.map((t) => `<option value="${escapeHtml(t.tier_code)}">${escapeHtml(t.title_ar)}</option>`).join('');
    show('car');
  }

  $('carForm').onsubmit = async (e) => {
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
    if (!row.vehicle_model || !row.vehicle_color || !row.plate_number || !row.vehicle_tier) return toast('أكمل كل الحقول', 'error');
    $('carBtn').disabled = true;
    const { data, error } = await db.from('drivers').insert(row).select().single();
    $('carBtn').disabled = false;
    if (error) return toast('ما انحفظت البيانات: ' + error.message, 'error');
    driver = data;
    await openApp();
  };

  async function openApp() {
    show('app');
    map = L.map('map').setView(APP.center, APP.zoom);
    L.tileLayer(APP.tileUrl, { attribution: APP.tileAttribution, maxZoom: 19 }).addTo(map);
    setTimeout(() => map.invalidateSize(), 100);
    renderDriver();
    channel = db.channel('driver-' + user.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rides' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers', filter: 'user_id=eq.' + user.id }, scheduleReload)
      .subscribe();
    setInterval(reload, 10000);
    setInterval(sendLocation, APP.locationIntervalMs);
    await reload();
    if (driver.is_online) startGps();
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(reload, 500);
  }

  /* ---------- الحالة والموقع ---------- */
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
    if (profile) {
      $('drawerName').textContent = profile.full_name || 'كابتن';
      $('drawerPhone').textContent = profile.phone || '';
    }
    $('drawerModel').textContent = driver.vehicle_model || '-';
    $('drawerColor').textContent = driver.vehicle_color || '-';
    $('drawerPlate').textContent = driver.plate_number || '-';
    $('drawerTier').textContent = driver.vehicle_tier || '-';
  }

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
    if (!position || sending || !(driver.is_online || ride)) return;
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

  $('onlineBtn').onclick = async () => {
    $('onlineBtn').disabled = true;
    const ok = await setOnline(!driver.is_online);
    if (!ok) return renderDriver();
    if (driver.is_online) startGps();
    else if (!ride) stopGps();
    await reload();
  };

  /* ---------- الطلبات والرحلة النشطة ---------- */
  async function reload() {
    if (loading) return;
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

  /* ---------- أيقونات بطاقة الطلب ---------- */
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

  $('stageBtn').onclick = async () => {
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
    }
    $('stageBtn').disabled = false;
    await reload();
  };

  /* ---------- الأرباح والسجل ---------- */
  async function loadEarnings() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('rides').select('*').eq('driver_id', user.id)
        .order('created_at', { ascending: false }).range(from, from + 999);
      if (error) return toast('تعذر تحميل السجل', 'error');
      all.push(...data);
      if (data.length < 1000) break;
    }
    const done = all.filter((r) => r.status === 'completed');
    const sum = (rows) => rows.reduce((t, r) => t + Number(r.final_fare_iqd ?? r.estimated_fare_iqd ?? 0), 0);
    const today = new Date().toDateString();
    $('todayTotal').textContent = formatIQD(sum(done.filter((r) => new Date(r.created_at).toDateString() === today)));
    $('allTotal').textContent = formatIQD(sum(done));
    $('history').innerHTML = all.slice(0, 30).map((r) =>
      `<div class="card"><strong>${escapeHtml(shortAddress(r.dropoff_address))}</strong><p class="muted">${new Date(r.created_at).toLocaleString('ar-IQ')}</p><p>${formatIQD(r.final_fare_iqd ?? r.estimated_fare_iqd)} <span class="badge">${r.status === 'completed' ? 'مكتملة' : r.status === 'cancelled' ? 'ملغاة' : 'جارية'}</span></p></div>`
    ).join('') || 'بعد ما عندك رحلات.';
  }

  function switchView(view) {
    setTabs('view', view);
    $('workView').classList.toggle('hidden', view !== 'work');
    $('earnView').classList.toggle('hidden', view !== 'earn');
    if (view === 'earn') loadEarnings();
  }

  document.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => switchView(b.dataset.view));
  document.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => {
    switchView(b.dataset.go);
    closeDrawer();
  });

  async function doLogout() {
    if (ride) return toast('أنهِ الرحلة قبل تسجيل الخروج', 'error');
    if (driver && driver.is_online && !(await setOnline(false))) return;
    closeDrawer();
    closeSettings();
    stopGps();
    if (channel) db.removeChannel(channel);
    await db.auth.signOut();
    location.reload();
  }

  $('logoutBtn').onclick = doLogout;
  $('drawerLogout').onclick = doLogout;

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
