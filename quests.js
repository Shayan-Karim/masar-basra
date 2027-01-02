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
      <div class="tabs"><button type="button" class="tab active" data-qtab="daily">تحدي اليوم</button><button type="button" class="tab" data-qtab="board">أوائل الأسبوع 🏆</button></div>
      <div id="qDaily"><div class="q-hero"><div><h3>أكمل التحديات وزد أرباحك</h3><p>تُضاف المكافآت تلقائياً إلى رصيد المحفظة</p><span>رحلات أكثر = أرباح إضافية ✦</span></div><div class="q-big" aria-hidden="true">🏆</div></div>
      <div id="qList"><p class="muted">جاري التحميل...</p></div>
      </div><div id="qBoard" class="hidden"><p class="muted">جاري التحميل...</p></div>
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

  let busy = false, again = false, queue = [], daily = [], board = null, payout = null;
  const seenIds = new Set();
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
    daily = list;
    pill();
    const rules = list.map((c) => `<h4>${esc(c.title)}</h4><ul>
      <li>الحد الأدنى لمسافة الرحلة ${Number(c.min_distance_km)} كم</li>
      <li>بحد أقصى ${plural(c.max_same_customer_per_day)} مع نفس الزبون يومياً</li>
      <li>تُحتسب الرحلات المكتملة الحقيقية فقط</li></ul>`).join('');
    $('qList').innerHTML = list.length
      ? list.map(card).join('') + `<section class="card q-rules"><h3>🛡️ شروط احتساب الرحلات</h3>${rules}</section>`
      : '<div class="card"><strong>ماكو تحديات نشطة حالياً</strong><p class="muted">ارجع لاحقاً، أول ما تتفعّل تظهر هنا.</p></div>';
  }

  function pill() {
    const best = (type) => daily.filter((c) => c.period_type === type).flatMap((c) => c.milestones)
      .filter((m) => !m.reached).map((m) => m.reward_iqd);
    const d = best('daily'), w = best('weekly');
    const text = d.length ? `اربح +${formatIQD(Math.max(...d))}`
      : board && board.config.is_active ? 'أوائل الأسبوع 🏆'
      : w.length ? `اربح +${formatIQD(Math.max(...w))}` : '';
    $('qPill').textContent = text;
    $('qPill').classList.toggle('hidden', !text);
  }

  const medal = (r) => ['🥇', '🥈', '🥉'][r - 1] || r;
  function duration(s) {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600);
    const days = d === 1 ? 'يوم' : d === 2 ? 'يومين' : `${d} أيام`;
    return d ? `متبقي ${days} و ${h} ساعة` : h ? `متبقي ${h} ساعة` : `متبقي ${Math.max(1, Math.ceil(s / 60))} دقيقة`;
  }

  function renderBoard() {
    const { config: c, my_status: me, top10 } = board;
    if (!c.is_active) {
      $('qBoard').innerHTML = '<div class="card"><strong>مسابقة الأوائل متوقفة حالياً</strong><p class="muted">تظهر هنا من تفعّلها الإدارة.</p></div>';
      return;
    }
    const inTop = me.rank && me.rank <= 10;
    const msg = inTop
      ? (me.qualified
        ? (me.prize_iqd ? `أنت حالياً ضمن الفائزين بجائزة ${formatIQD(me.prize_iqd)} — حافظ على مركزك!` : 'أنت ضمن أول 10 — حافظ على مركزك!')
        : `أكمل ${plural(c.min_trips_to_qualify - me.trips)} إضافية للوصول للحد الأدنى وتأمين جائزتك!`)
      : `متبقي لك ${plural(me.trips_to_top10)} فقط للدخول ضمن أوائل الأسبوع!`;
    const p = (r) => Number(c.prizes[r] || 0);
    const rest = [4, 5, 6, 7, 8, 9, 10];
    const prizes = [1, 2, 3].map((r) => `<li>${medal(r)} المركز ${r}: <b>${formatIQD(p(r))}</b></li>`).join('') +
      (rest.every((r) => p(r) === p(4)) ? `<li>🏅 المراتب 4–10: <b>${formatIQD(p(4))}</b></li>`
        : rest.map((r) => `<li>🏅 المركز ${r}: <b>${formatIQD(p(r))}</b></li>`).join(''));
    $('qBoard').innerHTML = `
      <section class="q-me"><div class="q-row"><strong class="q-rank">${inTop ? '#' + me.rank : 'خارج أول 10'}</strong><span>${plural(me.trips)} مؤهلة</span></div>
        <small>${duration(board.seconds_remaining)}</small><p>${msg}</p></section>
      <section class="card q-card"><h3>توزيع الجوائز</h3><ul class="q-prizes">${prizes}</ul>
        <small class="muted">تُضاف الجوائز للمحفظة بعد نهاية الأسبوع (السبت) • الحد الأدنى للتأهل ${plural(c.min_trips_to_qualify)}</small></section>
      <section class="card q-card"><h3>أفضل 10 كباتن</h3><ol class="q-list">${top10.map((x) => `
        <li class="${x.is_me ? 'me' : ''}"><i>${medal(x.rank)}</i><span>${esc(x.display_name)}${x.is_me ? ' <em>أنت</em>' : ''}<small>#${esc(x.captain_code)} · ${plural(x.trips)}</small></span>
        <b>${x.prize_iqd ? formatIQD(x.prize_iqd) : 'دون الحد'}</b></li>`).join('') || '<li>بعد ماكو رحلات مؤهلة هذا الأسبوع، كن الأول!</li>'}</ol></section>
      <section class="card q-rules"><h3>🛡️ شروط الاحتساب</h3><ul>
        <li>الحد الأدنى لمسافة الرحلة ${Number(c.min_distance_km)} كم</li>
        <li>بحد أقصى ${plural(c.max_same_customer_per_day)} مع نفس الزبون يومياً</li>
        <li>الحد الأدنى للتأهل ${plural(c.min_trips_to_qualify)} بالأسبوع</li>
        <li>عند التعادل يتقدّم الأسبق إنجازاً</li></ul></section>`;
  }

  function showPayout() {
    const u = board && board.unseen_payout;
    if (!u || seenIds.has(u.id) || !$('questRewardModal').classList.contains('hidden')) return;
    payout = u;
    $('qwTitle').textContent = `مبروك يا كابتن! حصلت على المركز #${u.rank} في أوائل الأسبوع`;
    $('qwText').textContent = `أسبوع ${u.week_key} · ${plural(u.trips)}`;
    $('qwSum').textContent = '+' + formatIQD(u.reward_iqd);
    $('qwNext').classList.add('hidden');
    $('questRewardModal').classList.remove('hidden');
  }

  async function loadBoard() {
    try {
      const { data, error } = await db.rpc('get_weekly_leaderboard', { p_week_offset: 0 });
      if (error) throw error;
      board = data;
      renderBoard();
      pill();
      if (data.unseen_payout) {
        const w = await db.from('profiles').select('wallet_balance_iqd').eq('id', (await db.auth.getUser()).data.user.id).single();
        if (w.data) document.dispatchEvent(new CustomEvent('masar:wallet', { detail: w.data.wallet_balance_iqd }));
        showPayout();
      }
    } catch (err) {
      console.warn('leaderboard', err);
      if (!board) $('qBoard').innerHTML = '<p class="muted">تعذر تحميل لوحة الأوائل، أغلق الشاشة وافتحها مرة ثانية.</p>';
    }
  }

  function celebrate(items, list) {
    queue = queue.concat(items);
    if (payout) return;
    $('qwTitle').textContent = 'مبروك يا كابتن!';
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

  function closeModal() {
    $('questRewardModal').classList.add('hidden');
    if (payout) {
      const id = payout.id;
      payout = null;
      seenIds.add(id);
      db.rpc('mark_leaderboard_payout_seen', { p_payout_id: id }).then(({ error }) => { if (error) console.warn(error); });
      if (queue.length) celebrate([], daily);
    } else {
      queue = [];
      showPayout();
    }
  }
  const closeScreen = () => $('challengesScreen').classList.add('hidden');

  $('drawerChallengesBtn').onclick = () => {
    $('drawerClose').click();
    $('challengesScreen').classList.remove('hidden');
    evaluate();
    loadBoard();
  };
  $('menuBtn').addEventListener('click', () => { closeScreen(); evaluate(); loadBoard(); });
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
  document.addEventListener('masar:ride-completed', () => { evaluate(); loadBoard(); });
  document.querySelectorAll('[data-qtab]').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('[data-qtab]').forEach((x) => x.classList.toggle('active', x === b));
      $('qDaily').classList.toggle('hidden', b.dataset.qtab !== 'daily');
      $('qBoard').classList.toggle('hidden', b.dataset.qtab !== 'board');
      if (b.dataset.qtab === 'board') loadBoard();
    };
  });
  // تهنئة الجائزة عند فتح التطبيق
  db.auth.onAuthStateChange((event, session) => {
    if (session && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN')) setTimeout(loadBoard, 1500);
  });
})();
