(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const $ = (id) => document.getElementById(id);
  const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const ICONS = {
    topup: icon('M3 7h15a3 3 0 0 1 3 3v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12M17 14h.01'),
    reward: icon('M7 4h10v5a5 5 0 0 1-10 0zM7 6H3c0 4 2 5 4 5M17 6h4c0 4-2 5-4 5M12 14v5M8 21h8'),
    commission: icon('M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6'),
    referral: icon('M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M19 8v6M16 11h6')
  };
  const NAMES = { zaincash: 'زين كاش', qicard: 'كي كارد' };
  const STATUS = { pending: ['wait', 'قيد المراجعة'], approved: ['ok', 'تمت الإضافة'], rejected: ['bad', 'مرفوض'] };
  let method = 'zaincash', settings = null, file = null, sending = false;

  document.body.insertAdjacentHTML('beforeend', `
  <div class="page set-page hidden" id="walletScreen" role="dialog" aria-modal="true" aria-label="المحفظة المالية">
    <header class="page-head"><div class="set-title"><h2>المحفظة المالية</h2><span class="set-tag">مسار - الكابتن</span></div>
      <button type="button" class="page-btn" id="waClose" aria-label="إغلاق">×</button></header>
    <div class="page-body">
      <div class="wa-balance" id="waCard"><small>الرصيد الحالي</small><strong id="waBalance">...</strong><small id="waRules">تُخصم عمولة الرحلات النقدية تلقائياً</small></div>
      <form class="card" id="waForm">
        <h3 class="wa-title">${ICONS.topup}شحن الرصيد</h3>
        <div class="wa-methods">
          <button type="button" class="wa-method active" data-method="zaincash">زين كاش<small>ZainCash</small></button>
          <button type="button" class="wa-method" data-method="qicard">كي كارد<small>QiCard</small></button>
        </div>
        <div class="wa-number"><strong class="ltr" id="waNumber">...</strong><button type="button" id="waCopy">نسخ</button></div>
        <label class="field">مبلغ الشحن (د.ع)<input class="input" id="waAmount" type="number" inputmode="numeric" min="1000" max="1000000" step="1" required></label>
        <div class="wa-chips">${[5000, 10000, 15000, 25000].map((n) => `<button type="button" data-amount="${n}">${n.toLocaleString('en-US')}</button>`).join('')}</div>
        <label class="wa-upload" id="waUpload"><span id="waFileText">ارفع وصل التحويل</span><input type="file" id="waFile" accept="image/*"></label>
        <button class="btn btn-primary btn-block" id="waSend">إرسال طلب الشحن للإدارة</button>
      </form>
      <section class="card"><h3 class="wa-title">طلبات الشحن</h3><ul class="wa-list" id="waTopups"></ul></section>
      <section class="card"><h3 class="wa-title">كشف حساب المحفظة</h3><ul class="wa-list" id="waLedger"></ul></section>
    </div>
  </div>`);

  function when(value) {
    const d = new Date(value), y = new Date();
    y.setDate(y.getDate() - 1);
    const day = d.toDateString() === new Date().toDateString() ? 'اليوم'
      : d.toDateString() === y.toDateString() ? 'أمس' : d.toLocaleDateString('ar-IQ');
    return day + '، ' + d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
  }

  const number = () => (settings && settings[method + '_number']) || '';
  function renderNumber() {
    $('waNumber').textContent = number() || 'الرقم غير مضاف بعد';
    $('waCopy').disabled = !number();
    $('waSend').disabled = sending || !number();
  }

  async function load() {
    const { data: auth } = await db.auth.getSession();
    if (!auth.session) return;
    const uid = auth.session.user.id;
    const [p, s, t, l] = await Promise.all([
      db.from('profiles').select('wallet_balance_iqd').eq('id', uid).single(),
      db.from('wallet_settings').select('*').eq('id', 1).single(),
      db.from('topup_requests').select('*').eq('driver_id', uid).order('created_at', { ascending: false }).limit(10),
      db.from('wallet_ledger').select('*').eq('driver_id', uid).order('created_at', { ascending: false }).limit(50)
    ]);
    if (p.error || s.error || t.error || l.error) return toast('تعذر تحميل المحفظة', 'error');
    settings = s.data;
    const balance = Number(p.data.wallet_balance_iqd || 0);
    $('waBalance').innerHTML = `<span class="ltr">${balance.toLocaleString('en-US')}</span> د.ع`;
    $('waCard').classList.toggle('neg', balance < 0);
    $('waRules').textContent = `عمولة الرحلة النقدية ${Number(settings.commission_pct)}% • حد الدين المسموح ${formatIQD(settings.max_debt_iqd)}`;
    document.dispatchEvent(new CustomEvent('masar:wallet', { detail: balance }));
    renderNumber();
    $('waTopups').innerHTML = t.data.map((x) => `<li><div class="wa-info">${formatIQD(x.amount_iqd)} • ${NAMES[x.method]}
      <small>${when(x.created_at)}${x.reject_reason ? ' • ' + esc(x.reject_reason) : ''}</small></div>
      <span class="badge ${STATUS[x.status][0]}">${STATUS[x.status][1]}</span></li>`).join('') || '<li>ماكو طلبات شحن بعد.</li>';
    $('waLedger').innerHTML = l.data.map((x) => `<li><span class="wa-icon">${ICONS[x.kind]}</span>
      <div class="wa-info">${esc(x.note || x.kind)}<small>${when(x.created_at)}</small></div>
      <b class="${x.amount_iqd < 0 ? 'wa-minus' : 'wa-plus'}">${x.amount_iqd < 0 ? '−' : '+'}${formatIQD(Math.abs(x.amount_iqd))}</b></li>`).join('') || '<li>ماكو حركات بعد.</li>';
  }

  function compress(source) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(source), img = new Image();
      const fail = () => reject(new Error('تعذر قراءة الصورة، اختر لقطة شاشة أو صورة JPG'));
      img.onload = () => {
        const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => (blob ? resolve(blob) : fail()), 'image/jpeg', 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(url); fail(); };
      img.src = url;
    });
  }

  function setFile(next) {
    file = next;
    $('waUpload').classList.toggle('done', Boolean(file));
    $('waFileText').textContent = file ? `وصل التحويل مرفق ✓ (${file.name})` : 'ارفع وصل التحويل';
  }
  const markChip = () => document.querySelectorAll('[data-amount]').forEach((b) =>
    b.classList.toggle('active', b.dataset.amount === $('waAmount').value));

  $('waFile').onchange = (e) => setFile(e.target.files[0] || null);
  $('waAmount').oninput = markChip;
  document.querySelectorAll('[data-amount]').forEach((b) => {
    b.onclick = () => { $('waAmount').value = b.dataset.amount; markChip(); };
  });
  document.querySelectorAll('[data-method]').forEach((b) => {
    b.onclick = () => {
      method = b.dataset.method;
      document.querySelectorAll('[data-method]').forEach((x) => x.classList.toggle('active', x === b));
      renderNumber();
    };
  });
  $('waCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(number());
      toast('انتسخ الرقم', 'success');
    } catch (err) {
      toast('ما انتسخ، انسخه يدوياً', 'error');
    }
  };

  $('waForm').onsubmit = async (e) => {
    e.preventDefault();
    const amount = Number($('waAmount').value);
    if (sending) return;
    if (!file) return toast('أرفق وصل التحويل أولاً', 'error');
    sending = true;
    renderNumber();
    try {
      const { data: auth } = await db.auth.getSession();
      const path = `${auth.session.user.id}/${Date.now()}.jpg`;
      const up = await db.storage.from('topup-receipts').upload(path, await compress(file), { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      const { error } = await db.rpc('submit_topup', { p_method: method, p_amount: amount, p_receipt_path: path });
      if (error) throw error;
      toast('انرسل طلب الشحن للإدارة', 'success');
      $('waForm').reset();
      setFile(null);
      markChip();
      await load();
    } catch (err) {
      toast(err.message || 'ما انرسل الطلب، حاول مرة ثانية', 'error');
    } finally {
      sending = false;
      renderNumber();
    }
  };

  const close = () => $('walletScreen').classList.add('hidden');
  $('waClose').onclick = close;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || $('walletScreen').classList.contains('hidden')) return;
    close();
    e.stopImmediatePropagation();
  }, true);
  window.openWallet = () => {
    $('walletScreen').classList.remove('hidden');
    renderNumber();
    load().catch(() => toast('تعذر تحميل المحفظة', 'error'));
  };
})();
