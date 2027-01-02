(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const $ = (id) => document.getElementById(id);
  const KEY = 'masar_ref_code';
  const clean = (v) => M.toEnglishDigits(v).replace(/[^0-9a-z]/gi, '').toUpperCase().slice(0, 6);
  const read = () => { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } };
  const store = (v) => {
    try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); }
    catch (e) { console.warn('ref storage', e); }
  };

  const fromUrl = clean(new URLSearchParams(location.search).get('ref') || '');
  if (fromUrl) store(fromUrl);

  /* ---------- حقل الكود عند التسجيل ---------- */
  const field = (id) => `<label class="field" id="${id}Field">كود الدعوة (اختياري)
    <input class="input ltr rf-input" id="${id}" maxlength="7" autocomplete="off" autocapitalize="characters" placeholder="A1B2C3"></label>`;
  $('authBtn').insertAdjacentHTML('beforebegin', field('rfAuth'));
  $('carBtn').insertAdjacentHTML('beforebegin', field('rfCar'));
  $('rfAuthField').classList.add('hidden');
  ['rfAuth', 'rfCar'].forEach((id) => {
    $(id).value = read();
    $(id).addEventListener('input', () => {
      const v = clean($(id).value);
      store(v);
      $('rfAuth').value = $('rfCar').value = v;
    });
  });
  document.querySelectorAll('[data-auth]').forEach((b) =>
    b.addEventListener('click', () => $('rfAuthField').classList.toggle('hidden', b.dataset.auth !== 'signup')));
  if (fromUrl) document.querySelector('[data-auth="signup"]').click();

  /* ---------- الشاشة ---------- */
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const GIFT = 'M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7C9 7 7 6 7 4.500S9.500 2 12 7c2.500-5 5-4 5-2.500S15 7 12 7';
  const giftArt = `<svg class="rf-gift" viewBox="0 0 120 110" aria-hidden="true">
    <g fill="#FFB800"><rect x="32" y="56" width="56" height="46" rx="5"/><rect x="26" y="34" width="60" height="15" rx="4" transform="rotate(-14 56 42)"/>
    <circle cx="92" cy="26" r="10"/><circle cx="74" cy="44" r="9"/><path d="M18 60l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM104 52l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/></g>
    <g fill="none" stroke="#FFE08A" stroke-width="5" stroke-linecap="round"><path d="M60 56v46M53 33C34 28 38 12 55 31C58 10 78 16 56 32"/><circle cx="92" cy="26" r="5" stroke-width="2"/></g></svg>`;
  const person = '<svg class="rf-face" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="#BCC3CF"/><circle cx="20" cy="15" r="7" fill="#fff"/><path d="M7 35c2-8 7-11 13-11s11 3 13 11a20 20 0 0 1-26 0z" fill="#fff"/></svg>';

  const anchor = $('drawerChallengesBtn') || $('drawerReportBtn');
  anchor.insertAdjacentHTML('afterend',
    `<button type="button" class="drawer-item" id="drawerReferralBtn">${svg(GIFT)}<span>ادعُ كابتن واربح</span><b aria-hidden="true">‹</b></button>`);

  document.body.insertAdjacentHTML('beforeend', `
  <div class="page set-page hidden" id="referralScreen" role="dialog" aria-modal="true" aria-label="ادعُ كابتن واربح">
    <header class="page-head rf-head"><span class="rf-tag">مسار - الكابتن</span><h2>ادعُ كابتن واربح</h2>
      <button type="button" class="page-btn" id="rfClose" aria-label="إغلاق">×</button></header>
    <div class="page-body">
      <section class="rf-hero">${giftArt}<h3>اربح 5,000 د.ع لكل كابتن تدعوه!</h3>
        <p>تُضاف لك ولصديقك تلقائياً للمحفظة بعد توثيق حسابه وإكمال 10 رحلات حقيقية</p></section>
      <section class="card"><h3 class="rf-title">${svg('M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4zM12 8v8')}كود الدعوة الخاص بك</h3>
        <div class="rf-code ltr" id="rfCode">......</div>
        <div class="rf-actions">
          <button type="button" class="btn btn-primary" id="rfShare" disabled>${svg('M3 21l1.600-4.700A9 9 0 1 1 8 19.500z')}مشاركة عبر واتساب</button>
          <button type="button" class="btn btn-ghost" id="rfCopy" disabled>${svg('M9 9h11v11H9zM5 15H4V4h11v1')}نسخ الكود</button>
        </div></section>
      <div class="rf-stats">
        <div class="card"><small>${svg('M2 6h20v12H2zM12 9v6M9 12h6')}أرباح الدعوات:</small><strong class="rf-earned" id="rfEarned">...</strong></div>
        <div class="card"><small>${svg('M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0')}كباتن بدعوتك:</small><strong id="rfCount">...</strong></div>
      </div>
      <section class="card"><h3 class="rf-title">${svg('M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 7M18 14a6 6 0 0 1 4 6')}متابعة الكباتن المدعوين</h3>
        <ul class="rf-list" id="rfList"><li class="muted">جاري التحميل...</li></ul></section>
    </div>
  </div>`);

  let code = '', busy = false;
  const left = (n) => n === 1 ? 'متبقي رحلة واحدة' : n === 2 ? 'متبقي رحلتان' : `متبقي ${n} ${n <= 10 ? 'رحلات' : 'رحلة'}`;

  function row(x) {
    const status = x.verified ? `موثّق • <span class="ltr">${x.trips}/10</span> رحلات`
      : x.rejected ? 'توثيقه مرفوض، يحتاج إعادة تصوير' : 'بانتظار توثيق الهوية';
    const side = x.paid ? `<span class="rf-badge paid">تم صرف +${formatIQD(x.reward)} ✓</span>`
      : !x.verified ? '<span class="rf-badge wait">قيد المراجعة</span>'
      : `<span class="muted">${x.trips < 10 ? left(10 - x.trips) : 'بانتظار الصرف'}</span>`;
    const bar = x.verified && !x.paid ? `<div class="rf-bar"><div style="width:${x.trips * 10}%"></div></div>` : '';
    return `<li><div class="rf-row">${person}<div class="rf-who"><strong>${esc(x.name)}</strong> <span>— ${status}</span></div>${side}</div>${bar}</li>`;
  }

  async function load() {
    if (busy) return;
    busy = true;
    try {
      const { data: auth } = await db.auth.getSession();
      if (!auth.session) return;
      const { data, error } = await db.rpc('get_referral_stats');
      if (error) throw error;
      code = data.code;
      $('rfCode').textContent = '#' + code;
      $('rfShare').disabled = $('rfCopy').disabled = false;
      $('rfEarned').textContent = formatIQD(data.earned);
      $('rfCount').textContent = data.list.length;
      $('rfList').innerHTML = data.list.map(row).join('') ||
        '<li class="muted">بعد ما دعوت أحد. شارك كودك ويا كابتن تعرفه.</li>';
      document.dispatchEvent(new CustomEvent('masar:wallet', { detail: data.balance }));
    } catch (err) {
      console.warn('referral', err);
      if (!code) $('rfList').innerHTML = '<li class="muted">تعذر تحميل الدعوات، أغلق الشاشة وافتحها مرة ثانية.</li>';
    } finally {
      busy = false;
    }
  }

  async function applyStored() {
    const pending = read();
    if (pending) {
      const { data, error } = await db.rpc('apply_referral', { p_code: pending });
      if (error) return console.warn('apply_referral', error); // يبقى الكود للمحاولة القادمة
      store('');
      $('rfAuth').value = $('rfCar').value = '';
      if (data === 'ok') toast('انربط حسابك بكود الدعوة ✓', 'success');
      if (data === 'invalid') toast('كود الدعوة غير صحيح', 'error');
    }
    load();
  }

  const close = () => $('referralScreen').classList.add('hidden');
  $('drawerReferralBtn').onclick = () => {
    $('drawerClose').click();
    $('referralScreen').classList.remove('hidden');
    load();
  };
  $('rfClose').onclick = close;
  ['menuBtn', 'settingsBtn', 'avatarBtn'].forEach((id) => $(id).addEventListener('click', close));
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || $('referralScreen').classList.contains('hidden')) return;
    close();
    e.stopImmediatePropagation();
  }, true);

  $('rfCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('انتسخ الكود', 'success');
    } catch (e) {
      toast('ما انتسخ، انسخه يدوياً', 'error');
    }
  };
  $('rfShare').onclick = () => {
    const link = new URL('driver.html?ref=' + code, location.href).href;
    const text = `انضم ويانا كابتن بتطبيق مسار 🚗\nكود الدعوة: ${code}\nسجّل من هنا: ${link}\nبعد توثيق حسابك وإكمال 10 رحلات ناخذ أنا وأنت 5,000 د.ع لكل واحد.`;
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
  };

  document.addEventListener('masar:ride-completed', load);
  document.addEventListener('masar:driver-ready', applyStored);
  if (window.masarDriverReady) applyStored();
})();
