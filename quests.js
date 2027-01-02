(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const $ = (id) => document.getElementById(id);
  const cup = '<svg class="q-cup" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H3c0 4 2 5 4 5M17 6h4c0 4-2 5-4 5M12 14v4M8 21h8M9 18h6v3H9z"/></svg>';

  $('drawerReportBtn').insertAdjacentHTML('afterend',
    `<button type="button" class="drawer-item q-item" id="drawerChallengesBtn">${cup}<span>التحديات والمكافآت</span><em class="q-pill hidden" id="qPill"></em><b aria-hidden="true">‹</b></button>`);

  document.body.insertAdjacentHTML('beforeend', `
  <div class="page set-page hidden" id="challengesScreen" role="dialog" aria-modal="true" aria-label="التحديات والمكافآت">
    <header class="page-head"><div class="set-title"><h2>التحديات والمكافآت</h2><span class="set-tag">مسار - الكابتن</span></div>
      <button type="button" class="page-btn" id="qClose" aria-label="إغلاق">×</button></header>
    <div class="page-body">
      <div class="q-hero"><div><h3>أكمل التحديات وزد أرباحك</h3><p>تُضاف المكافآت تلقائياً إلى رصيد المحفظة</p><span>رحلات أكثر = أرباح إضافية ✦</span></div><div class="q-big" aria-hidden="true">🏆</div></div>
      <div id="qList"><p class="muted">جاري التحميل...</p></div>
      <p class="set-version">مسار الكابتن • الإصدار 1.0</p>
    </div>
  </div>
  <div class="overlay hidden" id="questRewardModal">
    <div class="q-modal" role="dialog" aria-modal="true" aria-labelledby="qwTitle">
      <div class="q-modal-top"><button type="button" class="page-btn" data-q="close" aria-label="إغلاق">×</button>
        <div class="q-big" aria-hidden="true">🎉🏆🎉</div><h2 id="qwTitle">مبروك يا كابتن!</h2><p id="qwText"></p></div>
      <div class="q-modal-body">
        <div class="q-won"><strong id="qwSum"></strong><p>تمت إضافتها تلقائياً إلى رصيد محفظتك</p><small>تُستخدم لتغطية عمولة رحلاتك القادمة</small></div>
        <p class="q-next hidden" id="qwNext"></p>
        <button type="button" class="btn btn-primary btn-block" data-q="close">مواصلة استقبال الطلبات</button>
        <button type="button" class="q-link" data-q="wallet">عرض المحفظة</button>
      </div>
    </div>
  </div>`);

  let busy = false, again = false, queue = [];
  const plural = (n) => n === 1 ? 'رحلة واحدة' : n === 2 ? 'رحلتان' : n <= 10 ? `${n} رحلات` : `${n} رحلة`;
  const timeLeft = (s) => s >= 172800 ? `متبقي ${Math.ceil(s / 86400)} أيام`
    : s >= 3600 ? `متبقي ${Math.floor(s / 3600)} ساعة` : `متبقي ${Math.max(1, Math.ceil(s / 60))} دقيقة`;

  function card(c) {
    const ms = c.milestones, max = ms[ms.length - 1].trips, n = c.qualified_trips;
    const next = ms.find((m) => !m.reached);
    const weekly = c.period_type === 'weekly';
    const total = ms.reduce((t, m) => t + m.reward_iqd, 0);
    let idx = ms.filter((m) => m.reached).length, pct = 100;
    if (next) {
      const prev = idx ? ms[idx - 1].trips : 0;
      pct = (idx + Math.max(0, n - prev) / (next.trips - prev)) / ms.length * 100;
    }
    const nodes = weekly ? `<ol class="q-nodes" style="grid-template-columns:repeat(${ms.length},1fr)">${ms.map((m) =>
      `<li class="${m.reached ? 'done' : ''}"><i>${m.reached ? '✓' : ''}</i><strong>${plural(m.trips)}</strong><span>${m.claimed ? 'تم الإنجاز ' : ''}+${formatIQD(m.reward_iqd)}</span></li>`).join('')}</ol>` : '';
    return `<section class="card q-card">
      <div class="q-row"><h3>${weekly ? 'تحدي الأسبوع المتدرج' : 'تحدي اليوم'}</h3>${weekly ? `<b class="q-reward">حتى ${formatIQD(total)}</b>` : `<b class="q-time">${timeLeft(c.seconds_remaining)}</b>`}</div>
      <div class="q-row"><strong>${esc(c.title)}</strong>${weekly ? `<b class="q-time">${timeLeft(c.seconds_remaining)}</b>` : `<b class="q-reward">+${formatIQD(total)} للمحفظة</b>`}</div>
      <div class="q-row"><strong>${Math.min(n, max)} / ${max} رحلة${weekly ? ' هذا الأسبوع' : ''}</strong><small>${Math.min(100, Math.round(n / max * 100))}%</small></div>
      <div class="q-bar"><div style="width:${pct}%"></div></div>${nodes}
      <p class="q-hint">${next ? `متبقي ${plural(next.trips - n)} فقط لاستلام المكافأة!` : 'تم إنجاز التحدي وإضافة المكافأة ✓'}</p>
    </section>`;
  }

  function render(list) {
    const open = list.flatMap((c) => c.milestones).filter((m) => !m.reached).map((m) => m.reward_iqd);
    $('qPill').classList.toggle('hidden', !open.length);
    if (open.length) $('qPill').textContent = `اربح +${formatIQD(Math.max(...open))}`;
    const rules = list.map((c) => `<h4>${esc(c.title)}</h4><ul>
      <li>الحد الأدنى لمسافة الرحلة ${Number(c.min_distance_km)} كم</li>
      <li>بحد أقصى ${plural(c.max_same_customer_per_day)} مع نفس الزبون يومياً</li>
      <li>تُحتسب الرحلات المكتملة الحقيقية فقط</li></ul>`).join('');
    $('qList').innerHTML = list.length
      ? list.map(card).join('') + `<section class="card q-rules"><h3>🛡️ شروط احتساب الرحلات</h3>${rules}</section>`
      : '<div class="card"><strong>ماكو تحديات نشطة حالياً</strong><p class="muted">ارجع لاحقاً، أول ما تتفعّل تظهر هنا.</p></div>';
  }

  function celebrate(items, list) {
    queue = queue.concat(items);
    $('qwSum').textContent = '+' + formatIQD(queue.reduce((t, a) => t + a.reward_iqd, 0));
    $('qwText').textContent = queue.map((a) => `أكملت «${a.title}» (${plural(a.trips)})`).join('، ');
    const w = list.find((c) => c.period_type === 'weekly' && c.milestones.some((m) => !m.reached));
    const m = w && w.milestones.find((x) => !x.reached);
    $('qwNext').classList.toggle('hidden', !m);
    if (m) $('qwNext').textContent = `⭐ تحدي الأسبوع: متبقي ${plural(m.trips - w.qualified_trips)} فقط لربح ${formatIQD(m.reward_iqd)}`;
    $('questRewardModal').classList.remove('hidden');
  }

  async function evaluate() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const { data, error } = await db.rpc('evaluate_driver_challenges');
      if (error) throw error;
      document.dispatchEvent(new CustomEvent('masar:wallet', { detail: data.wallet_balance_iqd }));
      render(data.challenges);
      if (data.newly_awarded.length) celebrate(data.newly_awarded, data.challenges);
    } catch (err) {
      console.warn('quests', err);
      if (!$('challengesScreen').classList.contains('hidden')) {
        $('qList').innerHTML = '<p class="muted">تعذر تحميل التحديات، أغلق الشاشة وافتحها مرة ثانية.</p>';
      }
    } finally {
      busy = false;
      if (again) { again = false; evaluate(); }
    }
  }

  function closeModal() { queue = []; $('questRewardModal').classList.add('hidden'); }
  const closeScreen = () => $('challengesScreen').classList.add('hidden');

  $('drawerChallengesBtn').onclick = () => {
    $('drawerClose').click();
    $('challengesScreen').classList.remove('hidden');
    evaluate();
  };
  $('menuBtn').addEventListener('click', () => { closeScreen(); evaluate(); });
  $('settingsBtn').addEventListener('click', closeScreen);
  $('avatarBtn').addEventListener('click', closeScreen);
  $('qClose').onclick = closeScreen;
  document.querySelectorAll('[data-q]').forEach((b) => {
    b.onclick = () => {
      closeModal();
      if (b.dataset.q === 'wallet') { closeScreen(); $('drawerWalletBtn').click(); }
    };
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('questRewardModal').classList.contains('hidden')) closeModal();
    else if (!$('challengesScreen').classList.contains('hidden')) closeScreen();
    else return;
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('masar:ride-completed', evaluate);
})();
