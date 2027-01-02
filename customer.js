(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml } = M;
  const $ = (id) => document.getElementById(id);
  const ACTIVE = ['requested', 'accepted', 'arrived', 'in_progress'];

  let map, user, profile, authMode = 'login';
  let points = { pickup: null, dropoff: null };
  let markers = {}, routeLine, trip = null, rules = [], tier = null, payment = 'cash';
  let pickMode = null, ride = null, driverInfo = null, driverMarker;
  let rideChannel, driversChannel, driversLayer, pollTimer, driversTimer, sosTimer;
  let lastGeocode = 0, routeSeq = 0;
  const pointSeq = { pickup: 0, dropoff: 0 };

  if (!db) {
    toast('أضف رابط ومفتاح Supabase في ملف config.js', 'error');
    $('authBtn').disabled = true;
    return;
  }

  function setTabs(attr, value) {
    document.querySelectorAll('[data-' + attr + ']').forEach((b) =>
      b.classList.toggle('active', b.dataset[attr] === value));
  }

  /* ---------- الدخول ---------- */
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
      : await db.auth.signUp({ email, password, options: { data: { full_name: name, phone } } });
    $('authBtn').disabled = false;
    if (error) return toast(authMode === 'login' ? 'الرقم أو كلمة المرور غير صحيحة، أو الاتصال ضعيف' : 'تعذر إنشاء الحساب: ' + error.message, 'error');
    if (!data.session) return toast('أوقف خيار Confirm Email من إعدادات Supabase', 'error');
    await start(data.session.user);
  };

  async function loadProfile() {
    let { data, error } = await db.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (!error && !data) {
      const meta = user.user_metadata || {};
      ({ data, error } = await db.from('profiles')
        .insert({ id: user.id, full_name: meta.full_name, phone: meta.phone, role: 'customer' })
        .select().single());
    }
    if (error) toast('تعذر تحميل الحساب: ' + error.message, 'error');
    return data;
  }

  async function start(sessionUser) {
    user = sessionUser;
    profile = await loadProfile();
    if (!profile) return;
    if (profile.is_active === false) {
      await db.auth.signOut();
      return toast('حسابك موقوف، راجع الإدارة', 'error');
    }
    $('authScreen').classList.add('hidden');
    $('appScreen').classList.remove('hidden');
    initMap();
    await loadRules();
    await loadDrivers();
    driversChannel = db.channel('online-drivers')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, () => {
        clearTimeout(driversTimer);
        driversTimer = setTimeout(loadDrivers, 1500);
      }).subscribe();
    await restoreRide();
  }

  /* ---------- الخريطة والعناوين ---------- */
  function initMap() {
    map = L.map('map').setView(APP.center, APP.zoom);
    L.tileLayer(APP.tileUrl, { attribution: APP.tileAttribution, maxZoom: 19 }).addTo(map);
    driversLayer = L.layerGroup().addTo(map);
    map.on('click', async (e) => {
      if (ride || !pickMode) return;
      const kind = pickMode;
      pickMode = null;
      await choosePoint(kind, e.latlng.lat, e.latlng.lng);
    });
    setTimeout(() => map.invalidateSize(), 100);
  }

  async function geocode(path, params) {
    const wait = Math.max(0, lastGeocode + 1100 - Date.now());
    lastGeocode = Date.now() + wait;
    await new Promise((r) => setTimeout(r, wait));
    const query = new URLSearchParams({ format: 'jsonv2', 'accept-language': 'ar', ...params });
    const res = await fetch(APP.nominatimUrl + path + '?' + query);
    if (!res.ok) throw new Error('geocode');
    return res.json();
  }

  async function choosePoint(kind, lat, lng, address) {
    const seq = ++pointSeq[kind];
    points[kind] = null;
    trip = null;
    renderTiers();
    if (!address) {
      try {
        address = (await geocode('/reverse', { lat, lon: lng })).display_name;
      } catch (err) {
        address = null;
      }
      address = address || lat.toFixed(5) + ', ' + lng.toFixed(5);
    }
    if (seq !== pointSeq[kind]) return;
    points[kind] = { lat, lng, address };
    $(kind + 'Input').value = address;
    if (markers[kind]) markers[kind].remove();
    markers[kind] = L.circleMarker([lat, lng], { radius: 9, color: '#fff', weight: 3, fillOpacity: 1, fillColor: kind === 'pickup' ? '#00C875' : '#0F172A' }).addTo(map);
    map.panTo([lat, lng]);
    await buildRoute();
  }

  async function buildRoute() {
    const seq = ++routeSeq;
    if (routeLine) routeLine.remove();
    trip = null;
    renderTiers();
    const { pickup, dropoff } = points;
    if (!pickup || !dropoff) return;
    $('tripInfo').textContent = 'دا نحسب المسار...';
    try {
      const url = `${APP.osrmUrl}/${pickup.lng},${pickup.lat};${dropoff.lng},${dropoff.lat}?overview=full&geometries=geojson`;
      const json = await (await fetch(url)).json();
      if (seq !== routeSeq) return;
      if (json.code !== 'Ok') throw new Error(json.code);
      const route = json.routes[0];
      trip = { km: +(route.distance / 1000).toFixed(2), min: Math.ceil(route.duration / 60) };
      routeLine = L.geoJSON(route.geometry, { style: { color: '#00C875', weight: 6 } }).addTo(map);
      map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });
      $('tripInfo').textContent = `المسافة ${trip.km} كم، الوقت التقريبي ${trip.min} دقيقة`;
      renderTiers();
    } catch (err) {
      if (seq === routeSeq) $('tripInfo').textContent = 'ما قدرنا نحسب المسار، اختر النقطة مرة ثانية.';
    }
  }

  document.querySelectorAll('[data-search]').forEach((b) => b.onclick = async () => {
    const kind = b.dataset.search;
    const q = $(kind + 'Input').value.trim();
    const list = $('searchResults');
    if (q.length < 2) return toast('اكتب اسم المكان أولاً');
    b.disabled = true;
    try {
      const found = await geocode('/search', { q, countrycodes: 'iq', viewbox: '47.6,30.65,47.95,30.35', limit: 5 });
      list.innerHTML = '';
      found.forEach((place) => {
        const li = document.createElement('li');
        li.textContent = place.display_name;
        li.tabIndex = 0;
        li.onclick = () => {
          list.innerHTML = '';
          choosePoint(kind, Number(place.lat), Number(place.lon), place.display_name);
        };
        list.appendChild(li);
      });
      if (!found.length) toast('ما لگينا المكان، جرّب اسم ثاني أو حدده على الخريطة');
    } catch (err) {
      toast('البحث ما اشتغل، حاول بعد شوية', 'error');
    }
    b.disabled = false;
  });

  document.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => {
    pickMode = b.dataset.pick;
    toast('المس الخريطة على المكان المطلوب');
  });

  function getPosition(timeout) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('no-gps'));
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout });
    });
  }

  $('gpsBtn').onclick = async () => {
    try {
      const { coords } = await getPosition(10000);
      map.setZoom(16);
      await choosePoint('pickup', coords.latitude, coords.longitude);
    } catch (err) {
      toast('فعّل الموقع (GPS) واسمح للمتصفح باستخدامه', 'error');
    }
  };

  /* ---------- الأسعار والطلب ---------- */
  async function loadRules() {
    const { data, error } = await db.from('pricing_rules').select('*')
      .eq('city', APP.city).eq('is_active', true).order('base_fare_iqd');
    if (error) return toast('تعذر تحميل الأسعار: ' + error.message, 'error');
    rules = data;
    renderTiers();
  }

  function renderTiers() {
    const box = $('tiers');
    box.innerHTML = '';
    rules.forEach((rule) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tier' + (rule.tier_code === tier ? ' selected' : '');
      const price = trip ? formatIQD(M.calcFare(rule, trip.km, trip.min)) : 'حدد المشوار';
      btn.innerHTML = `<span><strong>${escapeHtml(rule.title_ar)}</strong><br><span class="muted">${escapeHtml(rule.subtitle_ar)}، ${Number(rule.seat_capacity)} مقاعد</span></span><span class="price">${price}</span>`;
      btn.onclick = () => { tier = rule.tier_code; renderTiers(); };
      box.appendChild(btn);
    });
    if (!rules.length) box.textContent = 'ماكو فئات متاحة حالياً.';
    $('requestBtn').disabled = !(trip && tier);
  }

  document.querySelectorAll('[data-pay]').forEach((b) => b.onclick = () => {
    payment = b.dataset.pay;
    setTabs('pay', payment);
  });

  $('requestBtn').onclick = async () => {
    const rule = rules.find((r) => r.tier_code === tier);
    if (!rule || !trip || !points.pickup || !points.dropoff) return;
    const fare = M.calcFare(rule, trip.km, trip.min);
    $('requestBtn').disabled = true;
    if (payment === 'wallet') {
      profile = await loadProfile();
      if (!profile || (profile.wallet_balance_iqd || 0) < fare) {
        $('requestBtn').disabled = false;
        return toast('رصيد المحفظة ما يكفي', 'error');
      }
    }
    const { pickup, dropoff } = points;
    const { data, error } = await db.from('rides').insert({
      customer_id: user.id, city: APP.city, tier_code: tier,
      pickup_lat: pickup.lat, pickup_lng: pickup.lng, pickup_address: pickup.address,
      dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng, dropoff_address: dropoff.address,
      distance_km: trip.km, duration_min: trip.min, estimated_fare_iqd: fare,
      payment_method: payment, status: 'requested'
    }).select().single();
    $('requestBtn').disabled = false;
    if (error) return toast('ما انرسل الطلب: ' + error.message, 'error');
    watchRide(data);
  };

  /* ---------- السائقين المتصلين ---------- */
  async function loadDrivers() {
    const { data, error } = await db.from('drivers').select('current_lat,current_lng')
      .eq('is_online', true).eq('is_verified', true);
    if (error) return;
    driversLayer.clearLayers();
    if (ride && ride.driver_id) return;
    data.filter((d) => d.current_lat != null && d.current_lng != null).forEach((d) =>
      L.circleMarker([d.current_lat, d.current_lng], { radius: 7, color: '#0F172A', weight: 2, fillColor: '#FFB800', fillOpacity: 1 }).addTo(driversLayer));
  }

  /* ---------- الرحلة الحية ---------- */
  function showPanel(name) {
    ['booking', 'ride', 'rating'].forEach((p) => $(p + 'Panel').classList.toggle('hidden', p !== name));
  }

  async function restoreRide() {
    const { data, error } = await db.from('rides').select('*').eq('customer_id', user.id)
      .in('status', ACTIVE).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) return toast('تعذر فحص رحلتك الحالية', 'error');
    if (data) watchRide(data);
  }

  function stopWatching() {
    if (rideChannel) db.removeChannel(rideChannel);
    rideChannel = null;
    clearInterval(pollTimer);
  }

  async function refreshRide() {
    if (!ride) return;
    const { data } = await db.from('rides').select('*').eq('id', ride.id).maybeSingle();
    if (data) updateRide(data);
  }

  function watchRide(row) {
    stopWatching();
    ride = row;
    driverInfo = null;
    driversLayer.clearLayers();
    rideChannel = db.channel('ride-' + row.id)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides', filter: 'id=eq.' + row.id }, (p) => updateRide(p.new))
      .subscribe((s) => { if (s === 'SUBSCRIBED') refreshRide(); });
    pollTimer = setInterval(refreshRide, 10000); // احتياط إذا انقطع Realtime
    updateRide(row);
  }

  async function updateRide(row) {
    if (!ride || row.id !== ride.id || row.updated_at < ride.updated_at) return;
    ride = row;
        if (row.status === 'completed') {
      stopWatching();
      document.dispatchEvent(new CustomEvent('masar:customer-ride', { detail: null }));
      $('finalFare').textContent = 'الأجرة: ' + formatIQD(row.final_fare_iqd ?? row.estimated_fare_iqd);
      return showPanel('rating');
    }

    if (row.status === 'cancelled') {
      toast(M.STATUS_AR.cancelled);
      return resetRide();
    }
    showPanel('ride');
    $('rideStatus').textContent = M.STATUS_AR[row.status];
    $('rideDetails').textContent = `من ${row.pickup_address} إلى ${row.dropoff_address}. الأجرة التقديرية ${formatIQD(row.estimated_fare_iqd)}`;
    $('cancelBtn').classList.toggle('hidden', row.status === 'in_progress');
    if (row.driver_lat != null && row.driver_lng != null) {
      const pos = [row.driver_lat, row.driver_lng];
      if (driverMarker) driverMarker.setLatLng(pos);
      else driverMarker = L.circleMarker(pos, { radius: 11, color: '#0F172A', weight: 4, fillColor: '#FFB800', fillOpacity: 1 }).addTo(map);
    }
    
    if (row.driver_id && (!driverInfo || driverInfo.id !== row.driver_id)) await loadDriver(row.driver_id);
    $('driverCard').classList.toggle('hidden', !row.driver_id);
    document.dispatchEvent(new CustomEvent('masar:customer-ride', { detail: row }));
  }

  async function loadDriver(id) {
    driverInfo = { id };
    driversLayer.clearLayers();
    const [p, d] = await Promise.all([
      db.from('profiles').select('full_name,phone').eq('id', id).maybeSingle(),
      db.from('drivers').select('vehicle_model,vehicle_color,plate_number').eq('user_id', id).maybeSingle()
    ]);
    driverInfo = { id, ...(p.data || {}), ...(d.data || {}) };
    $('driverName').textContent = driverInfo.full_name || 'الكابتن';
    $('driverCar').textContent = d.data
      ? `${driverInfo.vehicle_model}، ${driverInfo.vehicle_color}، لوحة ${driverInfo.plate_number}`
      : 'بيانات السيارة غير متاحة';
    const phone = M.normalizePhone(driverInfo.phone);
    $('contactRow').classList.toggle('hidden', !phone);
    if (phone) {
      $('callLink').href = 'tel:' + phone;
      $('waLink').href = 'https://wa.me/' + phone.slice(1);
    }
  }

  function resetRide() {
    stopWatching();
    ride = null;
    driverInfo = null;
    if (driverMarker) driverMarker.remove();
    driverMarker = null;
        document.dispatchEvent(new CustomEvent('masar:customer-ride', { detail: null }));
    showPanel('booking');
    loadDrivers();
  }


  $('cancelBtn').onclick = async () => {
    if (!ride || !confirm('متأكد تريد تلغي الرحلة؟')) return;
    const { data, error } = await db.from('rides').update({ status: 'cancelled' })
      .eq('id', ride.id).in('status', ['requested', 'accepted', 'arrived']).select();
    if (error || !data.length) {
      toast('ما انلغت الرحلة، تأكد من حالتها', 'error');
      return refreshRide();
    }
    toast(M.STATUS_AR.cancelled);
    resetRide();
  };

  $('shareBtn').onclick = async () => {
    if (!ride) return;
    const lat = ride.driver_lat ?? ride.pickup_lat;
    const lng = ride.driver_lng ?? ride.pickup_lng;
    const car = driverInfo && driverInfo.plate_number ? `، السيارة ${driverInfo.vehicle_model} لوحة ${driverInfo.plate_number}` : '';
    const text = `رحلتي بمسار من ${ride.pickup_address} إلى ${ride.dropoff_address}${car}. الموقع وقت المشاركة: https://maps.google.com/?q=${lat},${lng}`;
    if (navigator.share) await navigator.share({ text }).catch(() => {});
    else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  };

  /* ---------- الطوارئ ---------- */
  async function sendSos() {
    if (!ride) return;
    const rideId = ride.id;
    let lat = ride.driver_lat ?? ride.pickup_lat;
    let lng = ride.driver_lng ?? ride.pickup_lng;
    try {
      const { coords } = await getPosition(4000);
      lat = coords.latitude;
      lng = coords.longitude;
    } catch (err) {
      toast('ما حصلنا موقعك، نرسل آخر موقع للرحلة');
    }
    const { error } = await db.from('sos_alerts').insert({ ride_id: rideId, triggered_by: user.id, lat, lng, is_resolved: false });
    toast(error ? 'ما انرسل البلاغ! اتصل على 911' : 'انسجل بلاغ الطوارئ عند الإدارة', error ? 'error' : 'success');
  }

  const sos = $('sosBtn');
  const releaseSos = () => { clearTimeout(sosTimer); sos.classList.remove('holding'); };
  sos.onpointerdown = () => {
    sos.classList.add('holding');
    sosTimer = setTimeout(() => { releaseSos(); sendSos(); }, APP.sosHoldMs);
  };
  sos.onpointerup = sos.onpointerleave = sos.onpointercancel = releaseSos;
  sos.oncontextmenu = (e) => e.preventDefault();

  /* ---------- التقييم ---------- */
  for (let i = 1; i <= 5; i++) {
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'star';
    star.textContent = '★';
    star.setAttribute('aria-label', i + ' من 5');
    star.onclick = async () => {
      const { data, error } = await db.from('rides').update({ customer_rating: i }).eq('id', ride.id).select();
      if (error || !data.length) return toast('ما انحفظ التقييم', 'error');
      toast('شكراً على تقييمك', 'success');
      resetRide();
    };
    $('stars').appendChild(star);
  }
  $('skipRating').onclick = resetRide;

  /* ---------- الحساب ---------- */
  $('accountBtn').onclick = async () => {
    $('accountOverlay').classList.remove('hidden');
    profile = (await loadProfile()) || profile;
    $('accountName').textContent = profile.full_name || profile.phone;
    $('balance').textContent = formatIQD(profile.wallet_balance_iqd);
    $('points').textContent = profile.loyalty_points || 0;
    const { data, error } = await db.from('rides').select('*').eq('customer_id', user.id)
      .order('created_at', { ascending: false }).limit(30);
    $('historyView').innerHTML = error ? 'تعذر تحميل السجل' : data.map((r) =>
      `<div class="card"><strong>${escapeHtml(r.dropoff_address)}</strong><p class="muted">${new Date(r.created_at).toLocaleString('ar-IQ')}</p><p>${formatIQD(r.final_fare_iqd ?? r.estimated_fare_iqd)} <span class="badge">${r.status === 'completed' ? 'مكتملة' : r.status === 'cancelled' ? 'ملغاة' : 'جارية'}</span></p></div>`
    ).join('') || 'بعد ما عندك رحلات.';
  };
  document.querySelectorAll('[data-account]').forEach((b) => b.onclick = () => {
    setTabs('account', b.dataset.account);
    $('walletView').classList.toggle('hidden', b.dataset.account !== 'wallet');
    $('historyView').classList.toggle('hidden', b.dataset.account !== 'history');
  });
  $('closeAccount').onclick = () => $('accountOverlay').classList.add('hidden');
  $('logoutBtn').onclick = async () => {
    await db.auth.signOut();
    location.reload();
  };

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRide(); });

  db.auth.getSession().then(({ data }) => { if (data.session) start(data.session.user); });
})();
