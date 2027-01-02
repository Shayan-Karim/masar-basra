(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const $ = (id) => document.getElementById(id);
  const NAMES = { zaincash: 'زين كاش (ZainCash)', qicard: 'كي كارد (QiCard)' };
  const FIELDS = [['commission_pct', 'نسبة العمولة %', 'number'], ['max_debt_iqd', 'حد الدين الأقصى (د.ع)', 'number'],
    ['zaincash_number', 'رقم زين كاش', 'text'], ['qicard_number', 'رقم كي كارد', 'text']];
  let seq = 0, known = null, timer = null;

  $('walletView').innerHTML = `
    <div class="wad-stats"><div class="card pending">بانتظار الموافقة<strong id="wadPending">-</strong></div>
      <div class="card">شحن اليوم<strong id="wadToday">-</strong></div></div>
    <details class="card wad-settings" id="wadSettings"><summary>إعدادات المحفظة</summary>
      <form id="wadForm">${FIELDS.map(([k, label, type]) => `<label class="field">${label}<input class="input" name="${k}" type="${type}" ${type === 'number' ? `min="0" ${k === 'commission_pct' ? 'max="50" step="0.5"' : 'step="1"'} required` : ''}></label>`).join('')}
      <button class="btn btn-primary btn-block" disabled>حفظ الإعدادات</button></form></details>
    <h3>طلبات شحن الرصيد المعلّقة</h3><div id="wadList"></div>
    <h3>طلبات تمت معالجتها اليوم</h3><div class="card" id="wadDone"></div>`;
  const form = $('wadForm');
  const save = form.querySelector('button');

  function ago(value) {
    const m = Math.max(0, Math.floor((Date.now() - new Date(value)) / 60000));
    if (m < 1) return 'الآن';
    if (m < 60) return `منذ ${m} دقيقة`;
    return m < 1440 ? `منذ ${Math.floor(m / 60)} ساعة` : `منذ ${Math.floor(m / 1440)} يوم`;
  }

  async function people(ids) {
    const unique = [...new Set(ids)];
    if (!unique.length) return {};
    const [p, d] = await Promise.all([
      db.from('profiles').select('id,full_name').in('id', unique),
      db.from('drivers').select('*').in('user_id', unique)
    ]);
    if (p.error || d.error) throw p.error || d.error;
    return Object.fromEntries(p.data.map((x) => {
      const car = d.data.find((y) => y.user_id === x.id);
      const code = (car && car.captain_code) || x.id.slice(0, 6).toUpperCase();
      return [x.id, `${esc(x.full_name || 'كابتن')} <span class="ltr">(#${esc(code)})</span>`];
    }));
  }

  function setBadge(count) {
    $('walletCount').textContent = count;
    $('walletCount').classList.toggle('hidden', !count);
  }

  async function decide(id, approve, reason, buttons) {
    const state = buttons.map((b) => b.disabled);
    buttons.forEach((b) => { b.disabled = true; });
    const { error } = await db.rpc('decide_topup', { p_id: id, p_approve: approve, p_reason: reason });
    if (error) {
      toast('تعذر الحفظ: ' + error.message, 'error');
      buttons.forEach((b, i) => { b.disabled = state[i]; });
    } else toast(approve ? 'انضاف المبلغ للرصيد' : 'انرفض الطلب', 'success');
    await load();
  }

  function card(r, name) {
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<div class="wad-head"><div><strong>${name}</strong><small>${ago(r.created_at)}</small></div><span class="badge ok">${NAMES[r.method]}</span></div>
      <small>المبلغ المطلوب شحنه</small><span class="wad-amount">${formatIQD(r.amount_iqd)}</span>
      <button type="button" class="wad-receipt" disabled><img class="hidden" alt="وصل التحويل"><span>جاري تحميل الوصل...</span></button>
      <div class="wad-actions"><button type="button" class="btn approve" disabled>موافقة وإضافة للرصيد ✓</button><button type="button" class="btn reject">رفض</button></div>`;
    const [zoom, approve, reject] = el.querySelectorAll('button');
    const img = el.querySelector('img'), note = zoom.querySelector('span');
    db.storage.from('topup-receipts').createSignedUrl(r.receipt_path, 3600).then(({ data, error }) => {
      if (error) { note.textContent = 'تعذر تحميل الوصل'; return; }
      img.onload = () => {
        img.classList.remove('hidden');
        note.textContent = '🔍 اضغط لتكبير الوصل';
        zoom.disabled = approve.disabled = false;
      };
      img.onerror = () => { note.textContent = 'تعذر عرض الوصل'; };
      img.src = data.signedUrl;
      zoom.onclick = () => window.open(data.signedUrl, '_blank', 'noopener');
    });
    approve.onclick = () => {
      if (confirm(`تأكدت من وصول ${formatIQD(r.amount_iqd)} إلى حسابك؟`)) decide(r.id, true, null, [approve, reject]);
    };
    reject.onclick = () => {
      const reason = (prompt('سبب الرفض (يظهر للكابتن):') || '').trim();
      if (reason.length >= 3) decide(r.id, false, reason, [approve, reject]);
      else if (reason) toast('سبب الرفض قصير', 'error');
    };
    return el;
  }

  async function load() {
    const mine = ++seq;
    try {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const [pending, done, settings] = await Promise.all([
        db.from('topup_requests').select('*').eq('status', 'pending').order('created_at'),
        db.from('topup_requests').select('*').neq('status', 'pending').gte('decided_at', start.toISOString()).order('decided_at', { ascending: false }),
        db.from('wallet_settings').select('*').eq('id', 1).single()
      ]);
      const error = pending.error || done.error || settings.error;
      if (error) throw error;
      const names = await people([...pending.data, ...done.data].map((r) => r.driver_id));
      if (mine !== seq) return;
      const name = (r) => names[r.driver_id] || 'كابتن';
      known = pending.data.map((r) => r.id).join();
      setBadge(pending.data.length);
      $('wadPending').textContent = pending.data.length;
      $('wadToday').textContent = formatIQD(done.data.filter((r) => r.status === 'approved').reduce((s, r) => s + r.amount_iqd, 0));
      if (!$('wadSettings').open) FIELDS.forEach(([k]) => { form.elements[k].value = settings.data[k]; });
      save.disabled = false;
      $('wadList').replaceChildren(...pending.data.map((r) => card(r, name(r))));
      if (!pending.data.length) $('wadList').innerHTML = '<p class="muted">ماكو طلبات معلّقة.</p>';
      $('wadDone').innerHTML = done.data.map((r) => `<div class="qa-item wad-head"><div><strong>${name(r)}</strong>
        <small>${formatIQD(r.amount_iqd)} • ${NAMES[r.method]} • ${ago(r.decided_at)}</small></div>
        <span class="badge ${r.status === 'approved' ? 'ok' : 'bad'}">${r.status === 'approved' ? 'تمت الموافقة' : 'مرفوض'}</span></div>`).join('') || 'ماكو طلبات معالجة اليوم.';
    } catch (err) {
      toast('تعذر تحميل طلبات الشحن: ' + err.message, 'error');
    }
  }

  async function badge() {
    const { data, error } = await db.from('topup_requests').select('id').eq('status', 'pending').order('created_at');
    if (error) return;
    setBadge(data.length);
    const ids = data.map((r) => r.id).join();
    if (known !== null && ids !== known) {
      if (data.some((r) => !known.includes(r.id))) toast('وصل طلب شحن جديد', 'success');
      if (!$('walletView').classList.contains('hidden')) return load();
    }
    known = ids;
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.elements;
    save.disabled = true;
    const { error } = await db.rpc('update_wallet_settings', {
      p_commission_pct: Number(f.commission_pct.value), p_max_debt_iqd: Number(f.max_debt_iqd.value),
      p_zaincash_number: f.zaincash_number.value, p_qicard_number: f.qicard_number.value
    });
    save.disabled = false;
    if (error) return toast('ما انحفظت الإعدادات: ' + error.message, 'error');
    toast('انحفظت إعدادات المحفظة', 'success');
  };

  document.addEventListener('masar:admin-ready', () => {
    if (timer) return;
    badge();
    timer = setInterval(badge, 15000);
  });
  window.loadWalletAdmin = load;
})();
