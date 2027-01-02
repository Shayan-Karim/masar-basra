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

  const daily = document.createElement('div');
  daily.append(...box.childNodes);
  box.innerHTML = `<div class="tabs"><button type="button" class="tab active" data-qsub="daily">تحدي اليوم</button><button type="button" class="tab" data-qsub="board">أوائل الأسبوع 🏆</button></div>`;
  const field = (name, label, step, min) => `<label class="field">${label}<input class="input" name="${name}" type="number" min="${min}" step="${step}" required></label>`;
  const panel = document.createElement('div');
  panel.className = 'hidden';
  panel.innerHTML = `<form class="card" id="wlForm"><h3>إعدادات أوائل الأسبوع</h3>
      <label class="set-row">تفعيل المسابقة الأسبوعية<input type="checkbox" class="switch" name="active"></label>
      <div class="qa-grid">${field('p1', 'المركز الأول (د.ع)', 1, 0)}${field('p2', 'المركز الثاني', 1, 0)}${field('p3', 'المركز الثالث', 1, 0)}${field('p4', 'كل مركز من 4 إلى 10', 1, 0)}</div>
      <p><strong id="wlBudget"></strong></p><h4>شروط منع التلاعب</h4>
      <div class="qa-grid">${field('trips', 'الحد الأدنى للتأهل (رحلات/أسبوع)', 1, 1)}${field('dist', 'أقل مسافة للرحلة (كم)', 0.1, 0)}${field('cap', 'تكرار نفس الزبون (يومياً)', 1, 1)}</div>
      <button class="btn btn-primary btn-block" disabled>حفظ إعدادات أوائل الأسبوع</button></form>
    <div class="card"><h3>جوائز الأسبوع الماضي المنتهي</h3><div id="wlPrev"></div></div>
    <div class="card"><h3>الترتيب المباشر للأسبوع الحالي</h3><button type="button" class="btn" id="wlRefresh">تحديث</button><div id="wlLive"></div></div>`;
  box.append(daily, panel);
  box.querySelectorAll('[data-qsub]').forEach((b) => {
    b.onclick = () => {
      box.querySelectorAll('[data-qsub]').forEach((x) => x.classList.toggle('active', x === b));
      daily.classList.toggle('hidden', b.dataset.qsub !== 'daily');
      panel.classList.toggle('hidden', b.dataset.qsub !== 'board');
      if (b.dataset.qsub === 'board') { loadConfig(); loadWeeks(); }
    };
  });

  const wl = document.getElementById('wlForm');
  const w = wl.elements;
  const save = wl.querySelector('button');
  const el = (id) => document.getElementById(id);
  const budget = () => {
    el('wlBudget').textContent = 'سقف الميزانية الأسبوعية: ' +
      formatIQD(Number(w.p1.value) + Number(w.p2.value) + Number(w.p3.value) + 7 * Number(w.p4.value));
  };
  wl.oninput = budget;

  async function loadConfig() {
    const { data, error } = await db.from('weekly_leaderboard_config').select('*').eq('id', 1).single();
    if (error) return toast('تعذر تحميل الإعدادات: ' + error.message, 'error');
    w.active.checked = data.is_active;
    [1, 2, 3, 4].forEach((r) => { w['p' + r].value = data.prizes[r] || 0; });
    w.trips.value = data.min_trips_to_qualify;
    w.dist.value = data.min_distance_km;
    w.cap.value = data.max_same_customer_per_day;
    save.disabled = false;
    budget();
  }

  wl.onsubmit = async (e) => {
    e.preventDefault();
    const prizes = {};
    for (let r = 1; r <= 10; r++) prizes[r] = Number(w['p' + Math.min(r, 4)].value);
    save.disabled = true;
    const { data, error } = await db.from('weekly_leaderboard_config').update({
      is_active: w.active.checked, city: APP.city, prizes, min_trips_to_qualify: Number(w.trips.value),
      min_distance_km: Number(w.dist.value), max_same_customer_per_day: Number(w.cap.value),
      updated_at: new Date().toISOString()
    }).eq('id', 1).select();
    save.disabled = false;
    if (error || !data.length) return toast('ما انحفظت الإعدادات', 'error');
    toast('انحفظت إعدادات أوائل الأسبوع', 'success');
    loadWeeks();
  };

  const winnersHtml = (list) => list.map((x) => `<div class="qa-item"><strong>${x.rank}. ${esc(x.display_name)}</strong>
    <span class="ltr">${esc(x.phone || '')}</span><br>${x.trips} رحلة · ${x.qualified ? 'مؤهل' : 'دون الحد'} · ${formatIQD(x.prize_iqd)}</div>`).join('') || '<p class="muted">ماكو رحلات مؤهلة.</p>';

  async function loadWeeks() {
    const prevBox = el('wlPrev');
    try {
      const [cur, prev] = await Promise.all([0, -1].map((o) => db.rpc('get_weekly_leaderboard', { p_week_offset: o })));
      if (cur.error || prev.error) throw cur.error || prev.error;
      el('wlLive').innerHTML = winnersHtml(cur.data.top10);
      const d = prev.data;
      let winners, totalIqd;
      if (d.is_paid) {
        // المصروف يُقرأ من سجل الصرف، لأن إعادة الحساب قد تختلف
        const res = await db.from('weekly_leaderboard_payouts').select('*').eq('week_key', d.week_key).order('rank');
        if (res.error) throw res.error;
        const ids = res.data.map((x) => x.driver_id);
        const people = await db.from('profiles').select('id,full_name,phone').in('id', ids);
        winners = res.data.map((x) => {
          const p = (people.data || []).find((y) => y.id === x.driver_id) || {};
          return { rank: x.rank, trips: x.qualified_trips, prize_iqd: x.reward_iqd, qualified: true, display_name: p.full_name || 'كابتن', phone: p.phone };
        });
      } else {
        winners = d.top10.filter((x) => x.prize_iqd > 0);
      }
      totalIqd = winners.reduce((s, x) => s + x.prize_iqd, 0);
      const early = d.week_key < d.config.starts_on;
      prevBox.innerHTML = `<p class="muted">أسبوع ${d.week_key}</p>${winnersHtml(winners)}<p><strong>الإجمالي: ${formatIQD(totalIqd)}</strong></p>` +
        (d.is_paid ? '<span class="badge ok">تم الصرف ✓</span>'
          : early ? '<p class="muted">هذا الأسبوع قبل بدء المسابقة، ما ينصرف.</p>'
          : `<button type="button" class="btn btn-primary btn-block" ${winners.length ? '' : 'disabled'}>اعتماد وصرف جوائز الأسبوع الماضي للمحافظ</button>`);
      const pay = prevBox.querySelector('button');
      if (pay) pay.onclick = async () => {
        if (!confirm(`صرف ${formatIQD(totalIqd)} إلى ${winners.length} فائز؟`)) return;
        pay.disabled = true;
        const res = await db.rpc('payout_previous_week_leaderboard');
        if (res.error) toast('ما تم الصرف: ' + res.error.message, 'error');
        else toast(`${res.data.message}: ${res.data.paid_count} فائز، ${formatIQD(res.data.total_iqd)}`, res.data.paid_count ? 'success' : 'error');
        loadWeeks();
      };
    } catch (err) {
      prevBox.innerHTML = '';
      toast('تعذر تحميل الترتيب: ' + err.message, 'error');
    }
  }
  el('wlRefresh').onclick = loadWeeks;
  window.loadQuestsAdmin = () => {
    load();
    if (!panel.classList.contains('hidden')) loadWeeks();
  };
})();
