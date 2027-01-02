(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml } = M;
  const $ = (id) => document.getElementById(id);
  const ACTIVE = ['requested', 'accepted', 'arrived', 'in_progress'];
  const TIER_AR = {
    economy: 'اقتصادي',
    standard: 'عادي',
    comfort: 'مميز',
    family: 'عائلي',
    vip: 'VIP',
    women: 'نسائي'
  };

  let view = 'stats', map, layer, timer;
  let seenSos = null, seenKyc = null, adminId = null, testRules = [];
  let driverFilter = 'all';
  let reviewTarget = null;

  if (!db) {
    toast('أضف رابط ومفتاح Supabase في ملف config.js', 'error');
    $('authBtn').disabled = true;
    return;
  }

  /* ---------- الدخول ---------- */
  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const email = M.phoneToEmail($('phone').value);
    if (!email) return toast('رقم الهاتف غير صحيح', 'error');
    $('authBtn').disabled = true;
    const { data, error } = await db.auth.signInWithPassword({ email, password: $('password').value });
    $('authBtn').disabled = false;
    if (error) return toast('تعذر الدخول، تأكد من البيانات', 'error');
    await start(data.session.user);
  };

  async function start(user) {
    const { data, error } = await db.from('profiles').select('role,is_active').eq('id', user.id).maybeSingle();
    if (error) return toast('تعذر فحص الصلاحية: ' + error.message, 'error');
    if (!data || data.role !== 'admin' || data.is_active === false) {
      await db.auth.signOut();
      return toast('هذا الحساب ليس حساب إدارة', 'error');
    }
    adminId = user.id;
    $('authScreen').classList.add('hidden');
    $('appScreen').classList.remove('hidden');
    db.channel('admin-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rides' }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_private' }, () => {
        checkPendingKyc();
        schedule();
      })
      .subscribe();
    setInterval(checkSos, 10000);
    setInterval(checkPendingKyc, 15000);
    setInterval(() => { if (view === 'live' || view === 'stats') refresh(); }, 30000);
    document.dispatchEvent(new CustomEvent('masar:admin-ready'));
    await Promise.all([checkSos(), checkPendingKyc()]);
    await refresh();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (view === 'live' || view === 'drivers') refresh(); }, 1500);
  }

  function refresh() {
    return {
      stats: loadStats,
      drivers: loadDrivers,
      live: loadLive,
      pricing: loadPricing,
      sos: loadSos,
      test: loadTest,
      wallet: () => (window.loadWalletAdmin ? window.loadWalletAdmin() : toast('ملف wallet-admin.js غير محمّل', 'error')),
      challenges: () => (window.loadQuestsAdmin ? window.loadQuestsAdmin() : toast('ملف quests-admin.js غير مرفوع أو غير محمّل', 'error'))
    }[view]();
  }

  document.querySelectorAll('[data-view]').forEach((b) => {
    b.onclick = async () => {
      view = b.dataset.view;
      document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
      ['stats', 'drivers', 'live', 'pricing', 'sos', 'test', 'challenges', 'wallet'].forEach((v) => $(v + 'View').classList.toggle('hidden', v !== view));
      await refresh();
    };
  });

  function fail(error) {
    toast('تعذر تحميل البيانات: ' + error.message, 'error');
  }

  async function fetchAll(table, columns) {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select(columns).order('created_at').range(from, from + 999);
      if (error) throw error;
      all.push(...data);
      if (data.length < 1000) return all;
    }
  }

  async function profilesById(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const result = {};
    for (let i = 0; i < unique.length; i += 100) {
      const { data, error } = await db.from('profiles').select('id,full_name,phone').in('id', unique.slice(i, i + 100));
      if (error) throw error;
      data.forEach((p) => { result[p.id] = p; });
    }
    return result;
  }

  function personHtml(p) {
    if (!p) return 'غير معروف';
    const phone = M.normalizePhone(p.phone);
    return escapeHtml(p.full_name) + (phone ? ` <a class="ltr" href="tel:${phone}">${phone}</a>` : '');
  }

  /* ---------- الإحصائيات ---------- */
  async function loadStats() {
    try {
      const [rides, pendingKyc] = await Promise.all([
        fetchAll('rides', 'status,estimated_fare_iqd,final_fare_iqd,created_at'),
        db.from('driver_private').select('user_id', { count: 'exact', head: true }).eq('kyc_status', 'pending')
      ]);
      const done = rides.filter((r) => r.status === 'completed');
      const today = new Date().toDateString();
      const sum = (rows) => rows.reduce((t, r) => t + Number(r.final_fare_iqd ?? r.estimated_fare_iqd ?? 0), 0);
      const cards = [
        ['طلبات توثيق بانتظار المطابقة', pendingKyc.error ? '-' : (pendingKyc.count || 0)],
        ['كل الرحلات', rides.length],
        ['مكتملة', done.length],
        ['جارية أو مطلوبة', rides.filter((r) => ACTIVE.includes(r.status)).length],
        ['ملغاة', rides.filter((r) => r.status === 'cancelled').length],
        ['أجور رحلات اليوم المكتملة', formatIQD(sum(done.filter((r) => new Date(r.created_at).toDateString() === today)))],
        ['مجموع الأجور المكتملة', formatIQD(sum(done))]
      ];
      $('statsView').innerHTML = cards.map(([t, v]) => `<div class="card">${t}<strong>${v}</strong></div>`).join('');
    } catch (error) {
      fail(error);
    }
  }

  /* ---------- تنبيه طلبات التوثيق المعلّقة ---------- */
  async function checkPendingKyc() {
    const { data, error } = await db.from('driver_private').select('user_id').eq('kyc_status', 'pending');
    if (error) return;
    $('kycCount').textContent = data.length;
    $('kycCount').classList.toggle('hidden', !data.length);
    const fresh = seenKyc ? data.some((x) => !seenKyc.has(x.user_id)) : false;
    seenKyc = new Set(data.map((x) => x.user_id));
    if (fresh) {
      toast('وصل طلب توثيق كابتن جديد بانتظار المطابقة', 'success');
      if (view === 'drivers') await loadDrivers();
    }
  }

  /* ---------- نافذة مطابقة صورة الكابتن والبطاقة الوطنية ---------- */
  function closeKycReview() {
    reviewTarget = null;
    $('kycReviewOverlay').classList.add('hidden');
    $('revSelfieImg').src = '';
    $('revIdImg').src = '';
    $('revRejectReason').value = '';
  }

  $('kycReviewClose').onclick = closeKycReview;
  $('revCancelBtn').onclick = closeKycReview;
  $('kycReviewOverlay').onclick = (e) => {
    if (e.target === $('kycReviewOverlay')) closeKycReview();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('kycReviewOverlay').classList.contains('hidden')) closeKycReview();
  });

  document.querySelectorAll('[data-reason]').forEach((chip) => {
    chip.onclick = () => { $('revRejectReason').value = chip.dataset.reason; };
  });

  async function loadSignedPhoto(path, imgEl, statusEl) {
    imgEl.classList.add('hidden');
    imgEl.onclick = null;
    statusEl.classList.remove('hidden');
    if (!path) {
      statusEl.textContent = 'لم يتم رفع هذه الصورة';
      return;
    }
    statusEl.textContent = 'جاري تحميل الصورة...';
    const { data, error } = await db.storage.from('driver-selfies').createSignedUrl(path, 600);
    if (error || !data || !data.signedUrl) {
      statusEl.textContent = 'تعذر تحميل الصورة: ' + (error ? error.message : 'غير متوفرة');
      return;
    }
    imgEl.onload = () => {
      imgEl.classList.remove('hidden');
      statusEl.classList.add('hidden');
    };
    imgEl.onerror = () => {
      imgEl.classList.add('hidden');
      statusEl.classList.remove('hidden');
      statusEl.textContent = 'تعذر عرض الصورة';
    };
    imgEl.onclick = () => window.open(data.signedUrl, '_blank', 'noopener');
    imgEl.src = data.signedUrl;
  }

  async function openKycReview(driver, person, priv) {
    reviewTarget = { driver, person, priv };
    const status = priv ? priv.kyc_status : 'unsubmitted';

    $('revName').textContent = person ? person.full_name : 'غير معروف';
    $('revPhone').textContent = person ? (M.normalizePhone(person.phone) || person.phone || '-') : '-';
    $('revNid').textContent = (priv && priv.national_id) ? priv.national_id : 'غير مضاف';
    $('revCar').textContent = `${driver.vehicle_model || '-'} • ${driver.vehicle_color || '-'} • ${driver.plate_number || '-'}`;
    $('revRejectReason').value = (priv && priv.kyc_reject_reason) ? priv.kyc_reject_reason : '';

    const hasDocs = Boolean(priv && priv.selfie_path && priv.id_card_path && priv.national_id);
    $('revApproveBtn').disabled = !hasDocs;
    $('revApproveBtn').textContent = status === 'approved' ? 'موثّق بالفعل ✓' : 'موافقة وتوثيق الكابتن ✓';
    $('revRejectBtn').disabled = !priv;

    $('kycReviewOverlay').classList.remove('hidden');

    await Promise.all([
      loadSignedPhoto(priv && priv.selfie_path, $('revSelfieImg'), $('revSelfieStatus')),
      loadSignedPhoto(priv && priv.id_card_path, $('revIdImg'), $('revIdStatus'))
    ]);
  }

  $('revApproveBtn').onclick = async () => {
    if (!reviewTarget || !reviewTarget.priv) return;
    if (!confirm('تأكدت من تطابق وجه الكابتن مع البطاقة الوطنية ورقم الهوية وتريد التوثيق؟')) return;
    $('revApproveBtn').disabled = true;
    $('revRejectBtn').disabled = true;
    const { data, error } = await db.from('driver_private')
      .update({ kyc_status: 'approved', kyc_reject_reason: null })
      .eq('user_id', reviewTarget.driver.user_id)
      .select();
    if (error || !data || !data.length) {
      toast('تعذر حفظ الموافقة: ' + (error ? error.message : 'راجع سياسات RLS للإدارة'), 'error');
      $('revApproveBtn').disabled = false;
      $('revRejectBtn').disabled = false;
      return;
    }
    toast('تمت الموافقة وتوثيق الكابتن وقفل صوره بنجاح', 'success');
    closeKycReview();
    await Promise.all([checkPendingKyc(), loadDrivers()]);
  };

  $('revRejectBtn').onclick = async () => {
    if (!reviewTarget || !reviewTarget.priv) return;
    const reason = $('revRejectReason').value.trim();
    if (reason.length < 4) {
      $('revRejectReason').focus();
      return toast('اكتب سبب الرفض أو اختر سبباً سريعاً لكي يعرف الكابتن ماذا يعيد', 'error');
    }
    if (!confirm('رفض التوثيق وإيقاف الكابتن مؤقتاً وإعادة فتح الكاميرا له؟')) return;
    $('revApproveBtn').disabled = true;
    $('revRejectBtn').disabled = true;
    const { data, error } = await db.from('driver_private')
      .update({ kyc_status: 'rejected', kyc_reject_reason: reason })
      .eq('user_id', reviewTarget.driver.user_id)
      .select();
    if (error || !data || !data.length) {
      toast('تعذر حفظ الرفض: ' + (error ? error.message : 'راجع سياسات RLS للإدارة'), 'error');
      $('revApproveBtn').disabled = false;
      $('revRejectBtn').disabled = false;
      return;
    }
    toast('تم رفض التوثيق وإعادة فتح الكاميرا للكابتن', 'success');
    closeKycReview();
    await Promise.all([checkPendingKyc(), loadDrivers()]);
  };

  /* ---------- السائقين ---------- */
  function kycRank(st) {
    return { pending: 0, rejected: 1, unsubmitted: 2, approved: 3 }[st] ?? 2;
  }

  function kycBadgeHtml(st) {
    if (st === 'pending') return '<span class="badge wait">بانتظار المطابقة ⏳</span>';
    if (st === 'approved') return '<span class="badge ok">الهوية موثّقة ✓</span>';
    if (st === 'rejected') return '<span class="badge bad">توثيق مرفوض</span>';
    return '<span class="badge bad">لم يرفع وثائق التوثيق</span>';
  }

  async function loadDrivers() {
    const [drvRes, privRes] = await Promise.all([
      db.from('drivers').select('*').order('updated_at', { ascending: false }),
      db.from('driver_private').select('*')
    ]);
    if (drvRes.error) return fail(drvRes.error);
    if (privRes.error) {
      toast('تعذر قراءة جدول التوثيق driver_private: شغّل كود الـ SQL أولاً', 'error');
    }

    const data = drvRes.data || [];
    const privById = Object.fromEntries((privRes.data || []).map((p) => [p.user_id, p]));

    let people;
    try {
      people = await profilesById(data.map((d) => d.user_id));
    } catch (err) {
      return fail(err);
    }

    const counts = { all: data.length, pending: 0, approved: 0, incomplete: 0 };
    const enriched = data.map((d) => {
      const priv = privById[d.user_id] || null;
      const st = priv ? (priv.kyc_status || 'unsubmitted') : 'unsubmitted';
      if (st === 'pending') counts.pending++;
      else if (st === 'approved' && d.is_verified) counts.approved++;
      else counts.incomplete++;
      return { d, priv, st, person: people[d.user_id] };
    }).sort((a, b) => kycRank(a.st) - kycRank(b.st));

    const filtered = enriched.filter((item) => {
      if (driverFilter === 'pending') return item.st === 'pending';
      if (driverFilter === 'approved') return item.st === 'approved' && item.d.is_verified;
      if (driverFilter === 'incomplete') return item.st === 'unsubmitted' || item.st === 'rejected' || !item.d.is_verified;
      return true;
    });

    const box = $('driversView');
    box.innerHTML = `
      <div class="filter-bar">
        <button type="button" class="filter-btn ${driverFilter === 'all' ? 'active' : ''}" data-df="all">الكل (${counts.all})</button>
        <button type="button" class="filter-btn ${driverFilter === 'pending' ? 'active' : ''}" data-df="pending">بانتظار المطابقة (${counts.pending})</button>
        <button type="button" class="filter-btn ${driverFilter === 'approved' ? 'active' : ''}" data-df="approved">موثّقون (${counts.approved})</button>
        <button type="button" class="filter-btn ${driverFilter === 'incomplete' ? 'active' : ''}" data-df="incomplete">غير مكتمل / موقوف (${counts.incomplete})</button>
      </div>`;

    box.querySelectorAll('[data-df]').forEach((btn) => {
      btn.onclick = () => {
        driverFilter = btn.dataset.df;
        loadDrivers();
      };
    });

    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'ماكو سائقين في هذا القسم.';
      box.appendChild(empty);
      return;
    }

    filtered.forEach(({ d, priv, st, person }) => {
      const card = document.createElement('div');
      card.className = 'card';
      const tierName = TIER_AR[d.vehicle_tier] || d.vehicle_tier || '-';
      const nidText = priv && priv.national_id ? `<span class="ltr">${escapeHtml(priv.national_id)}</span>` : 'غير مضافة';
      const reasonLine = (st === 'rejected' && priv && priv.kyc_reject_reason)
        ? `<p class="muted">سبب الرفض السابق: ${escapeHtml(priv.kyc_reject_reason)}</p>`
        : '';

      card.innerHTML = `
        <p><strong>${personHtml(person)}</strong></p>
        <p class="muted">${escapeHtml(d.vehicle_model)}، ${escapeHtml(d.vehicle_color)}، لوحة ${escapeHtml(d.plate_number)}، فئة ${escapeHtml(tierName)}</p>
        <p class="muted">رقم البطاقة الوطنية: ${nidText}</p>
        ${reasonLine}
        <p>
          ${kycBadgeHtml(st)}
          <span class="badge ${d.is_verified ? 'ok' : 'wait'}">${d.is_verified ? 'الحساب مفعّل' : 'الحساب موقوف'}</span>
          ${d.is_online ? '<span class="badge ok">متصل الآن</span>' : ''}
        </p>
        <div class="drv-actions">
          ${priv ? `<button type="button" class="btn ${st === 'pending' ? 'btn-primary' : 'btn-ghost'}" data-act="review">${st === 'pending' ? 'مطابقة الصور والبطاقة' : 'عرض صور التوثيق'}</button>` : ''}
          ${st === 'approved' ? `<button type="button" class="btn ${d.is_verified ? 'btn-danger' : 'btn-primary'}" data-act="toggle">${d.is_verified ? 'إيقاف مؤقت' : 'إعادة تفعيل'}</button>` : ''}
        </div>`;

      const reviewBtn = card.querySelector('[data-act="review"]');
      if (reviewBtn) {
        reviewBtn.onclick = () => openKycReview(d, person, priv);
      }

      const toggleBtn = card.querySelector('[data-act="toggle"]');
      if (toggleBtn) {
        toggleBtn.onclick = async () => {
          if (!confirm(d.is_verified ? 'إيقاف هذا السائق مؤقتاً عن استقبال الطلبات؟' : 'إعادة تفعيل حساب هذا السائق؟')) return;
          toggleBtn.disabled = true;
          const change = d.is_verified ? { is_verified: false, is_online: false } : { is_verified: true };
          const res = await db.from('drivers').update(change).eq('user_id', d.user_id).select();
          if (res.error || !res.data.length) toast('ما انحفظ التغيير، راجع سياسة RLS للإدارة', 'error');
          else toast('تم الحفظ', 'success');
          await loadDrivers();
        };
      }

      box.appendChild(card);
    });
  }

  /* ---------- الخريطة الحية ---------- */
  function dot(lat, lng, color, label) {
    if (lat == null || lng == null) return;
    L.circleMarker([lat, lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
      .bindPopup(label).addTo(layer);
  }

  async function loadLive() {
    if (!map) {
      map = L.map('map').setView(APP.center, APP.zoom);
      L.tileLayer(APP.tileUrl, { attribution: APP.tileAttribution, maxZoom: 19 }).addTo(map);
      layer = L.layerGroup().addTo(map);
    }
    map.invalidateSize();
    const [drivers, rides] = await Promise.all([
      db.from('drivers').select('*').eq('is_online', true),
      db.from('rides').select('*').in('status', ACTIVE)
    ]);
    if (drivers.error || rides.error) return fail(drivers.error || rides.error);
    let people;
    try {
      people = await profilesById(drivers.data.map((d) => d.user_id));
    } catch (err) {
      return fail(err);
    }
    layer.clearLayers();
    drivers.data.forEach((d) => dot(d.current_lat, d.current_lng, '#FFB800',
      `${personHtml(people[d.user_id])}<br>آخر تحديث: ${new Date(d.updated_at).toLocaleTimeString('ar-IQ')}`));
    rides.data.forEach((r) => {
      const info = `${M.STATUS_AR[r.status]}<br>من ${escapeHtml(r.pickup_address)}<br>إلى ${escapeHtml(r.dropoff_address)}`;
      dot(r.pickup_lat, r.pickup_lng, '#00C875', 'انطلاق<br>' + info);
      dot(r.dropoff_lat, r.dropoff_lng, '#0F172A', 'وجهة<br>' + info);
      dot(r.driver_lat, r.driver_lng, '#5B3DF5', 'السيارة بالرحلة<br>' + info);
    });
  }

  /* ---------- الأسعار ---------- */
  const FIELDS = [
    ['base_fare_iqd', 'الأجرة الأساسية'],
    ['per_km_iqd', 'سعر الكيلومتر'],
    ['per_min_iqd', 'سعر الدقيقة'],
    ['min_fare_iqd', 'أقل أجرة'],
    ['surge_multiplier', 'معامل الذروة']
  ];

  async function loadPricing() {
    const { data, error } = await db.from('pricing_rules').select('*').order('city').order('base_fare_iqd');
    if (error) return fail(error);
    const box = $('pricingView');
    box.innerHTML = '';
    data.forEach((rule) => {
      const form = document.createElement('form');
      form.className = 'card';
      form.innerHTML = `<h3>${escapeHtml(rule.title_ar)}، ${escapeHtml(rule.city)}</h3>` +
        FIELDS.map(([key, label]) => `<label class="field">${label}<input class="input" name="${key}" type="number" inputmode="decimal" min="${key === 'surge_multiplier' ? 1 : 0}" step="${key === 'surge_multiplier' ? '0.05' : '1'}" value="${Number(rule[key])}" required></label>`).join('') +
        '<button class="btn btn-primary btn-block">حفظ السعر</button>';
      form.onsubmit = async (e) => {
        e.preventDefault();
        const change = {};
        FIELDS.forEach(([key]) => { change[key] = Number(form.elements[key].value); });
        if (change.surge_multiplier > 3 && !confirm('معامل الذروة أكبر من 3، متأكد؟')) return;
        const res = await db.from('pricing_rules').update(change).eq('id', rule.id).select();
        if (res.error || !res.data.length) toast('ما انحفظ السعر، راجع سياسة RLS للإدارة', 'error');
        else toast('انحفظ السعر', 'success');
      };
      box.appendChild(form);
    });
  }

  /* ---------- الطوارئ ---------- */
  async function checkSos() {
    const { data, error } = await db.from('sos_alerts').select('id').eq('is_resolved', false);
    if (error) return;
    $('sosCount').textContent = data.length;
    $('sosCount').classList.toggle('hidden', !data.length);
    const fresh = seenSos ? data.some((a) => !seenSos.has(a.id)) : data.length > 0;
    seenSos = new Set(data.map((a) => a.id));
    if (!fresh) return;
    toast('أكو بلاغ طوارئ غير محلول!', 'error');
    if (navigator.vibrate) navigator.vibrate([500, 200, 500]);
    if (view === 'sos') await loadSos();
  }

  async function loadSos() {
    const { data, error } = await db.from('sos_alerts').select('*')
      .order('is_resolved').order('created_at', { ascending: false }).limit(50);
    if (error) return fail(error);
    const ids = data.map((a) => a.ride_id).filter(Boolean);
    const rides = ids.length ? await db.from('rides').select('*').in('id', ids) : { data: [], error: null };
    if (rides.error) return fail(rides.error);
    const byId = Object.fromEntries(rides.data.map((r) => [r.id, r]));
    let people;
    try {
      people = await profilesById([...data.map((a) => a.triggered_by), ...rides.data.flatMap((r) => [r.customer_id, r.driver_id])]);
    } catch (err) {
      return fail(err);
    }
    const box = $('sosView');
    box.innerHTML = data.length ? '' : 'ماكو بلاغات.';
    data.forEach((a) => {
      const r = byId[a.ride_id];
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `<span class="badge ${a.is_resolved ? 'ok' : 'bad'}">${a.is_resolved ? 'محلول' : 'مفتوح'}</span>
        <p><strong>المبلّغ: ${personHtml(people[a.triggered_by])}</strong></p>
        <p class="muted">${new Date(a.created_at).toLocaleString('ar-IQ')}</p>
        ${r ? `<p>الزبون: ${personHtml(people[r.customer_id])}<br>السائق: ${personHtml(people[r.driver_id])}<br>من ${escapeHtml(r.pickup_address)} إلى ${escapeHtml(r.dropoff_address)}</p>` : ''}
        <div class="row"><a class="btn btn-ghost grow" target="_blank" rel="noopener" href="https://maps.google.com/?q=${Number(a.lat)},${Number(a.lng)}">موقع البلاغ</a>
        ${a.is_resolved ? '' : '<button type="button" class="btn btn-primary grow">تم الحل</button>'}</div>`;
      const button = card.querySelector('button');
      if (button) button.onclick = async () => {
        if (!confirm('تأكدت أن الحالة انتهت؟')) return;
        const res = await db.from('sos_alerts').update({ is_resolved: true }).eq('id', a.id).select();
        if (res.error || !res.data.length) toast('ما انحفظ، راجع سياسة RLS للإدارة', 'error');
        await checkSos();
        await loadSos();
      };
      box.appendChild(card);
    });
  }

  /* ---------- اختبار التطبيق: رحلات وهمية ---------- */
  const TEST_TAG = '[تجريبي]';
  const PLACES = [
    ['العشار', 30.5186, 47.8397], ['الجزائر', 30.5070, 47.8250],
    ['المعقل', 30.5560, 47.8030], ['القبلة', 30.4830, 47.7720],
    ['باب الزبير', 30.5040, 47.8120], ['الطويسة', 30.5060, 47.8350],
    ['البراضعية', 30.4970, 47.8440], ['حي الحسين', 30.5010, 47.7580],
    ['دور الضباط', 30.4960, 47.7960], ['الجمهورية', 30.5020, 47.7900],
    ['الجنينة', 30.5290, 47.8080], ['التنومة', 30.5230, 47.8720]
  ];

  async function loadTest() {
    const { data, error } = await db.from('pricing_rules').select('*')
      .eq('city', APP.city).eq('is_active', true).order('base_fare_iqd');
    if (error) return fail(error);
    testRules = data;
    const selected = $('testTier').value;
    $('testTier').innerHTML = data.map((r) => `<option value="${escapeHtml(r.tier_code)}">${escapeHtml(r.title_ar)}</option>`).join('');
    if (data.some((r) => r.tier_code === selected)) $('testTier').value = selected;
    $('createTest').disabled = !data.length;
  }

  function shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const k = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[k]] = [copy[k], copy[i]];
    }
    return copy;
  }

  function near([name, lat, lng]) {
    const jitter = () => (Math.random() - 0.5) * 0.004;
    return { name, lat: +(lat + jitter()).toFixed(6), lng: +(lng + jitter()).toFixed(6) };
  }

  async function estimateTrip(a, b) {
    try {
      const res = await fetch(`${APP.osrmUrl}/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`);
      const json = await res.json();
      if (json.code === 'Ok') {
        return { km: +(json.routes[0].distance / 1000).toFixed(2), min: Math.ceil(json.routes[0].duration / 60) };
      }
    } catch (err) {
      console.warn('OSRM', err);
    }
    const rad = (d) => (d * Math.PI) / 180;
    const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
    const km = +(2 * 6371 * Math.asin(Math.sqrt(h)) * 1.3).toFixed(2);
    return { km, min: Math.max(1, Math.ceil((km / 28) * 60)) };
  }

  function testBusy(busy) {
    $('createTest').disabled = busy;
    $('deleteTest').disabled = busy;
  }

  $('createTest').onclick = async () => {
    const rule = testRules.find((r) => r.tier_code === $('testTier').value);
    if (!rule) return toast('اختر فئة السيارة', 'error');
    if (!confirm('راح تظهر 10 طلبات وهمية للكباتن المتصلين. نكمل؟')) return;
    testBusy(true);
    try {
      const rows = [];
      for (const [i, place] of shuffle(PLACES).slice(0, 10).entries()) {
        $('testStatus').textContent = `دا نجهّز الطلب ${i + 1} من 10...`;
        const from = near(place);
        const to = near(shuffle(PLACES.filter((p) => p[0] !== place[0]))[0]);
        const trip = await estimateTrip(from, to);
        rows.push({
          customer_id: adminId, driver_id: null, city: APP.city, tier_code: rule.tier_code,
          pickup_lat: from.lat, pickup_lng: from.lng, pickup_address: `${TEST_TAG} ${from.name}، البصرة`,
          dropoff_lat: to.lat, dropoff_lng: to.lng, dropoff_address: `${TEST_TAG} ${to.name}، البصرة`,
          distance_km: trip.km, duration_min: trip.min,
          estimated_fare_iqd: M.calcFare(rule, trip.km, trip.min),
          payment_method: i % 2 ? 'wallet' : 'cash', status: 'requested'
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      const { error } = await db.from('rides').insert(rows);
      if (error) throw error;
      $('testStatus').textContent = 'انضافت 10 طلبات وهمية.';
    } catch (error) {
      $('testStatus').textContent = 'ما انضافت الطلبات: ' + error.message;
    }
    testBusy(false);
  };

  function testRides(query) {
    return query.eq('customer_id', adminId).like('pickup_address', TEST_TAG + '%');
  }

  $('deleteTest').onclick = async () => {
    if (!confirm('حذف كل الطلبات الوهمية، ومنها المقبولة والمكتملة؟')) return;
    testBusy(true);
    const found = await testRides(db.from('rides').select('id'));
    if (found.error) $('testStatus').textContent = 'تعذر البحث: ' + found.error.message;
    else if (!found.data.length) $('testStatus').textContent = 'ماكو طلبات وهمية.';
    else {
      const res = await testRides(db.from('rides').delete()).select('id');
      if (res.error) $('testStatus').textContent = 'ما انحذفت: ' + res.error.message;
      else if (!res.data.length) $('testStatus').textContent = 'ما انحذف شي، شغّل SQL صلاحيات المدير.';
      else $('testStatus').textContent = `انحذف ${res.data.length} طلب وهمي.`;
    }
    testBusy(false);
  };

  $('logoutBtn').onclick = async () => {
    await db.auth.signOut();
    location.reload();
  };

  db.auth.getSession().then(({ data }) => { if (data.session) start(data.session.user); });
})();
