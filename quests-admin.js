(function () {
  'use strict';
  const M = window.MASAR;
  const { db, APP, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const box = document.getElementById('challengesView');
  const row = (i) => `<div class="qa-grid" data-row="${i}">
    <label class="field">عدد الرحلات<input class="input" name="t${i}" type="number" min="1" step="1"></label>
    <label class="field">المكافأة (د.ع)<input class="input" name="r${i}" type="number" min="1" step="1"></label></div>`;

  box.innerHTML = `<form class="card" id="qaForm">
    <h3>إنشاء تحدي جديد للكباتن</h3><p class="muted">تحكّم بالمكافآت وشروط منع التلاعب مباشرة</p>
    <div class="tabs"><button type="button" class="tab active" data-qtype="daily">يومي</button><button type="button" class="tab" data-qtype="weekly">أسبوعي</button></div>
    ${[1, 2, 3].map(row).join('')}
    <p id="qaTotal"></p>
    <h4>شروط منع التلاعب</h4>
    <div class="qa-grid">
      <label class="field">أقل مسافة للرحلة (كم)<input class="input" name="dist" type="number" min="0" step="0.1" value="1.5" required></label>
      <label class="field">تكرار نفس الزبون (يومياً)<input class="input" name="cap" type="number" min="1" step="1" value="2" required></label>
    </div>
    <label class="field">صرف المكافأة<select class="input" name="payout"><option value="wallet_auto">إضافة تلقائية للمحفظة</option></select></label>
    <button class="btn btn-primary btn-block">تفعيل التحدي الآن</button>
  </form>
  <div class="card"><h3>التحديات النشطة والسابقة</h3><div id="qaList"></div></div>`;

  const form = document.getElementById('qaForm');
  const f = form.elements;
  let type = 'daily';

  function setType(t) {
    type = t;
    form.querySelectorAll('[data-qtype]').forEach((b) => b.classList.toggle('active', b.dataset.qtype === t));
    form.querySelectorAll('[data-row]').forEach((r) => r.classList.toggle('hidden', t === 'daily' && r.dataset.row !== '1'));
    total();
  }
  const rows = () => (type === 'daily' ? [1] : [1, 2, 3]).map((i) => [f['t' + i].value, f['r' + i].value]).filter(([t, r]) => t || r);
  function total() {
    document.getElementById('qaTotal').textContent = 'مجموع المكافأة: ' + formatIQD(rows().reduce((s, x) => s + Number(x[1]), 0));
  }
  form.querySelectorAll('[data-qtype]').forEach((b) => { b.onclick = () => setType(b.dataset.qtype); });
  form.oninput = total;
  setType('daily');

  form.onsubmit = async (e) => {
    e.preventDefault();
    const milestones = rows().map(([t, r]) => ({ trips: Number(t), reward_iqd: Number(r) }));
    const valid = milestones.length && milestones.every((m, i) => Number.isInteger(m.trips) && m.trips > 0 &&
      Number.isInteger(m.reward_iqd) && m.reward_iqd > 0 && (!i || m.trips > milestones[i - 1].trips));
    if (!valid) return toast('أكمل كل مرحلة، وخلّي عدد الرحلات تصاعدي', 'error');
    const btn = form.querySelector('button:not([type])');
    btn.disabled = true;
    const { error } = await db.from('driver_challenges').insert({
      title: type === 'daily' ? 'تحدي اليوم' : 'تحدي الأسبوع', period_type: type, milestones,
      min_distance_km: Number(f.dist.value), max_same_customer_per_day: Number(f.cap.value),
      payout_mode: f.payout.value, city: APP.city, is_active: true
    });
    btn.disabled = false;
    if (error) return toast('ما انحفظ التحدي: ' + error.message, 'error');
    toast('تم تفعيل التحدي', 'success');
    form.reset();
    setType('daily');
    load();
  };

  async function claims() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('driver_challenge_claims').select('challenge_id,reward_iqd').order('id').range(from, from + 999);
      if (error) throw error;
      all.push(...data);
      if (data.length < 1000) return all;
    }
  }

  async function load() {
    const list = document.getElementById('qaList');
    try {
      const [res, paid] = await Promise.all([db.from('driver_challenges').select('*').order('created_at', { ascending: false }), claims()]);
      if (res.error) throw res.error;
      list.innerHTML = res.data.length ? '' : '<p class="muted">ماكو تحديات بعد.</p>';
      res.data.forEach((c) => {
        const mine = paid.filter((p) => p.challenge_id === c.id);
        const el = document.createElement('div');
        el.className = 'qa-item';
        el.innerHTML = `<p><strong>🎯 ${esc(c.title)}</strong> <span class="badge ${c.is_active ? 'ok' : ''}">${c.is_active ? 'نشط' : 'متوقف'}</span></p>
          <p>${c.milestones.map((m) => `${Number(m.trips)} رحلة ← ${formatIQD(m.reward_iqd)}`).join('، ')}</p>
          <p class="muted">الحد الأدنى ${Number(c.min_distance_km)} كم، حد الزبون ${Number(c.max_same_customer_per_day)}/يوم</p>
          <p class="muted">مرات الصرف: ${mine.length}، المصروف: ${formatIQD(mine.reduce((s, p) => s + p.reward_iqd, 0))}</p>
          <div class="drv-actions"><button type="button" class="btn">${c.is_active ? 'إيقاف' : 'تفعيل'}</button><button type="button" class="btn btn-danger">حذف</button></div>`;
        const [toggle, del] = el.querySelectorAll('button');
        const run = async (query) => {
          toggle.disabled = del.disabled = true;
          const r = await query.select();
          if (r.error || !r.data.length) toast('ما انحفظ التغيير', 'error');
          load();
        };
        toggle.onclick = () => run(db.from('driver_challenges').update({ is_active: !c.is_active }).eq('id', c.id));
        del.onclick = () => {
          if (confirm('حذف التحدي يمسح سجل صرفه أيضاً (الأرصدة تبقى). للاحتفاظ بالسجل استخدم «إيقاف». تأكيد الحذف؟')) {
            run(db.from('driver_challenges').delete().eq('id', c.id));
          }
        };
        list.appendChild(el);
      });
    } catch (err) {
      toast('تعذر تحميل التحديات: ' + err.message, 'error');
    }
  }
  window.loadQuestsAdmin = load;
})();
