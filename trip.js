(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M || {};
  if (!db) return;

  const $ = (id) => document.getElementById(id);

  const QUICK_BY_STAGE = {
    accepted: [
      'أنا في الطريق إليك 🚗',
      'الازدحام شديد سأتأخر دقيقتين ⏱️',
      'قريب منك، ممكن تتأكد من موقعك؟ 📍'
    ],
    arrived: [
      'وصلت عند نقطة الانطلاق 📍',
      'واقف على الشارع العام، ما أكدر أدخل الفرع 🚗',
      'أنتظرك، شغّلت الإشارة الرباعية ⏱️'
    ],
    in_progress: [
      'أنا في الطريق إليك 🚗',
      'وصلت عند نقطة الانطلاق 📍',
      'الازدحام شديد سأتأخر دقيقتين ⏱️'
    ]
  };

  const TAGS = ['التزام بالوقت', 'تعامل محترم', 'موقع انطلاق دقيق', 'دفع ميسّر'];
  const LABELS = ['', 'سيئ', 'مقبول', 'جيد', 'جيد جداً', 'ممتاز!'];

  let ride = null, done = null, stars = 5, sending = false;
  let renderedStage = '', msgChannel = null, lastMessages = [];

  if (!$('waitBox') || !$('customerName')) return;

  $('waitBox').insertAdjacentHTML('beforebegin', `
    <section class="tr-chat hidden" id="trChat">
      <div class="tr-chat-head">
        <strong>رسائل سريعة للزبون</strong>
        <button type="button" class="tr-write-toggle" id="trWriteToggle" aria-expanded="false">✏️ اكتب رداً (عند التوقف)</button>
      </div>
      <div class="tr-quick-list" id="trQuickList"></div>
      <form class="tr-custom-form hidden" id="trCustomForm">
        <input class="input tr-custom-input" id="trCustomInput" maxlength="120" placeholder="اكتب رسالتك عند التوقف فقط..." autocomplete="off">
        <button type="submit" class="btn btn-primary tr-custom-send" id="trCustomSend">إرسال</button>
      </form>
      <div class="tr-replies hidden" id="trReplies" aria-live="polite"></div>
    </section>`);

  $('customerName').insertAdjacentHTML('afterend', ' <span id="trRating"></span>');

  document.body.insertAdjacentHTML('beforeend', `
  <div class="overlay tr-overlay hidden" id="trDone">
    <div class="tr-card" role="dialog" aria-modal="true" aria-labelledby="trTitle">
      <div class="tr-top"><div class="tr-check" aria-hidden="true">✓</div><h2 id="trTitle">اكتملت الرحلة بنجاح!</h2>
        <strong id="trFare"></strong><p id="trFee" class="hidden"></p></div>
      <div class="tr-body">
        <h3>قيّم رحلتك مع الزبون</h3><p>الزبون: <strong id="trName"></strong></p>
        <div class="tr-stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="${n} من 5">★</button>`).join('')}</div>
        <p class="tr-label" id="trLabel" aria-live="polite"></p>
        <div class="tr-tags">${TAGS.map((t) => `<button type="button" data-tag="${t}" aria-pressed="false">${t}</button>`).join('')}</div>
        <button type="button" class="btn btn-primary btn-block" id="trSend">إرسال التقييم ومواصلة العمل</button>
        <button type="button" class="tr-skip" id="trSkip">تخطي</button>
      </div>
    </div>
  </div>`);

  function currentQuickList() {
    if (!ride) return QUICK_BY_STAGE.accepted;
    return QUICK_BY_STAGE[ride.status] || QUICK_BY_STAGE.accepted;
  }

  function renderQuickButtons() {
    const stage = ride ? ride.status : '';
    if (stage === renderedStage && $('trQuickList').children.length) return;
    renderedStage = stage;
    const list = currentQuickList();
    $('trQuickList').innerHTML = list.map((q, i) =>
      `<button type="button" class="tr-quick" data-msg="${i}"><span>${esc(q)}</span><small>إرسال</small></button>`
    ).join('');
    bindQuickButtons();
    applyMessageState(lastMessages);
  }

  function applyMessageState(data) {
    if (!ride) return;
    const list = currentQuickList();
    const quickSet = new Set(list);

    document.querySelectorAll('#trQuickList [data-msg]').forEach((b) => {
      const text = list[Number(b.dataset.msg)];
      const sent = data.some((m) => m.sender_id === ride.driver_id && m.body === text);
      b.classList.toggle('sent', sent);
      b.querySelector('small').textContent = sent ? 'تم الإرسال ✓' : 'إرسال';
    });

    const recent = data
      .filter((m) => m.sender_id === ride.customer_id || !quickSet.has(m.body))
      .slice(-2);

    const box = $('trReplies');
    box.classList.toggle('hidden', !recent.length);
    box.innerHTML = recent.map((m) => {
      const isDriver = m.sender_id === ride.driver_id;
      return `<p class="tr-reply ${isDriver ? 'mine' : ''}"><b>${isDriver ? 'أنت' : 'الزبون'}:</b> ${esc(m.body)}</p>`;
    }).join('');
  }

  async function sendMessage(rawText, btnSmall) {
    if (!ride || sending) return false;
    const body = String(rawText || '').trim().slice(0, 120);
    if (!body) return false;

    sending = true;
    $('trCustomSend').disabled = true;
    if (btnSmall) btnSmall.textContent = 'جاري الإرسال...';
    try {
      const { error } = await db.from('ride_messages').insert({
        ride_id: String(ride.id),
        body
      });
      if (error) {
        if (btnSmall) btnSmall.textContent = 'إرسال';
        toast('ما انرسلت الرسالة: ' + error.message, 'error');
        return false;
      }
      await loadMessages();
      return true;
    } catch (err) {
      if (btnSmall) btnSmall.textContent = 'إرسال';
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
      return false;
    } finally {
      sending = false;
      $('trCustomSend').disabled = false;
    }
  }

  function bindQuickButtons() {
    document.querySelectorAll('#trQuickList [data-msg]').forEach((b) => {
      b.onclick = async () => {
        if (!ride || sending) return;
        if (b.classList.contains('sent')) return toast('تم إرسال هذه الرسالة مسبقاً');
        const list = currentQuickList();
        const text = list[Number(b.dataset.msg)];
        await sendMessage(text, b.querySelector('small'));
      };
    });
  }

  function setCustomFormOpen(open) {
    $('trCustomForm').classList.toggle('hidden', !open);
    $('trWriteToggle').setAttribute('aria-expanded', String(open));
    $('trWriteToggle').textContent = open ? 'إخفاء الكتابة' : '✏️ اكتب رداً (عند التوقف)';
    if (open) $('trCustomInput').focus();
  }

  $('trWriteToggle').onclick = () => {
    const isHidden = $('trCustomForm').classList.contains('hidden');
    setCustomFormOpen(isHidden);
  };

  $('trCustomForm').onsubmit = async (e) => {
    e.preventDefault();
    const input = $('trCustomInput');
    const ok = await sendMessage(input.value, null);
    if (ok) {
      input.value = '';
      setCustomFormOpen(false);
      toast('تم إرسال رسالتك للزبون', 'success');
    }
  };

  function stopMsgChannel() {
    if (msgChannel) db.removeChannel(msgChannel);
    msgChannel = null;
  }

  async function loadMessages() {
    const current = ride;
    if (!current) return;
    const { data, error } = await db.from('ride_messages')
      .select('id,sender_id,body,created_at')
      .eq('ride_id', String(current.id))
      .order('id', { ascending: true });
    if (error || !ride || ride.id !== current.id) return;
    lastMessages = data || [];
    applyMessageState(lastMessages);
  }

  document.addEventListener('masar:ride', async (e) => {
    const previous = ride;
    ride = e.detail;
    $('trChat').classList.toggle('hidden', !ride);
    if (!ride) {
      stopMsgChannel();
      lastMessages = [];
      renderedStage = '';
      $('trRating').textContent = '';
      $('trReplies').classList.add('hidden');
      $('trCustomInput').value = '';
      setCustomFormOpen(false);
      return;
    }

    renderQuickButtons();

    if (!previous || previous.id !== ride.id) {
      const id = ride.id;
      lastMessages = [];
      $('trRating').textContent = '';
      $('trReplies').classList.add('hidden');
      $('trCustomInput').value = '';
      setCustomFormOpen(false);
      stopMsgChannel();
      msgChannel = db.channel('driver-msg-' + id)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'ride_messages',
          filter: 'ride_id=eq.' + String(id)
        }, loadMessages)
        .subscribe();

      db.rpc('customer_rating', { p_ride_id: String(id) }).then(({ data }) => {
        if (data && ride && ride.id === id) $('trRating').textContent = `(${Number(data).toFixed(1)} ★)`;
      }).catch(() => {});
    }
    loadMessages();
  });

  setInterval(() => { if (ride && !document.hidden) loadMessages(); }, 5000);

  function renderStars() {
    document.querySelectorAll('[data-star]').forEach((b) => b.classList.toggle('active', Number(b.dataset.star) <= stars));
    $('trLabel').textContent = `${LABELS[stars]} (${stars} من 5)`;
  }
  document.querySelectorAll('[data-star]').forEach((b) => {
    b.onclick = () => { stars = Number(b.dataset.star); renderStars(); };
  });
  document.querySelectorAll('[data-tag]').forEach((b) => {
    b.onclick = () => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  });

  document.addEventListener('masar:ride-summary', (e) => {
    done = e.detail;
    stars = 5;
    renderStars();
    document.querySelectorAll('[data-tag]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    $('trName').textContent = done.customer_name && done.customer_name !== '...' ? done.customer_name : 'الزبون';
    $('trFare').textContent = `${formatIQD(done.final_fare_iqd ?? done.estimated_fare_iqd)} • ${done.payment_method === 'wallet' ? 'محفظة' : 'نقدي'}`;
    const fee = Number(done.commission_iqd || 0);
    $('trFee').classList.toggle('hidden', !fee);
    $('trFee').innerHTML = fee ? `عمولة التطبيق: <b class="ltr">-${esc(formatIQD(fee))}</b> (خُصمت من المحفظة)` : '';
    $('trSend').disabled = false;
    $('trDone').classList.remove('hidden');
  });

  const close = () => { $('trDone').classList.add('hidden'); done = null; };
  $('trSkip').onclick = close;
  $('trSend').onclick = async () => {
    if (!done) return;
    $('trSend').disabled = true;
    try {
      const tags = [...document.querySelectorAll('[data-tag][aria-pressed="true"]')].map((b) => b.dataset.tag);
      const { error } = await db.rpc('rate_customer', { p_ride_id: String(done.id), p_stars: stars, p_tags: tags });
      if (error) {
        $('trSend').disabled = false;
        return toast('ما انرسل التقييم، حاول مرة ثانية أو اضغط تخطي', 'error');
      }
      toast('شكراً، انحفظ التقييم', 'success');
      close();
    } catch (err) {
      $('trSend').disabled = false;
      toast('صار خطأ بالاتصال، حاول مرة ثانية أو اضغط تخطي', 'error');
    }
  };
})();
