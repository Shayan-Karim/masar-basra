(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, formatIQD, escapeHtml: esc } = M;
  if (!db) return;
  const $ = (id) => document.getElementById(id);
  const QUICK = ['أنا في الطريق إليك 🚗', 'وصلت عند نقطة الانطلاق 📍', 'الازدحام شديد سأتأخر دقيقتين ⏱️'];
  const TAGS = ['التزام بالوقت', 'تعامل محترم', 'موقع انطلاق دقيق', 'دفع ميسّر'];
  const LABELS = ['', 'سيئ', 'مقبول', 'جيد', 'جيد جداً', 'ممتاز!'];
  let ride = null, done = null, stars = 5, sending = false;

  if (!$('waitBox') || !$('customerName')) return;

  $('waitBox').insertAdjacentHTML('beforebegin', `
    <section class="tr-chat hidden" id="trChat"><strong>رسائل سريعة للزبون</strong>
      ${QUICK.map((q, i) => `<button type="button" class="tr-quick" data-msg="${i}"><span>${q}</span><small>إرسال</small></button>`).join('')}
      <p class="tr-reply hidden" id="trReply"></p></section>`);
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

  async function loadMessages() {
    const current = ride;
    if (!current) return;
    const { data, error } = await db.from('ride_messages').select('*').eq('ride_id', String(current.id)).order('id');
    if (error || !ride || ride.id !== current.id) return;
    document.querySelectorAll('[data-msg]').forEach((b) => {
      const sent = data.some((m) => m.sender_id === current.driver_id && m.body === QUICK[b.dataset.msg]);
      b.classList.toggle('sent', sent);
      b.querySelector('small').textContent = sent ? 'تم الإرسال ✓' : 'إرسال';
    });
    const reply = data.filter((m) => m.sender_id === current.customer_id).pop();
    $('trReply').classList.toggle('hidden', !reply);
    $('trReply').textContent = reply ? 'الزبون: ' + reply.body : '';
  }

  document.addEventListener('masar:ride', async (e) => {
    const previous = ride;
    ride = e.detail;
    $('trChat').classList.toggle('hidden', !ride);
    if (!ride) { $('trRating').textContent = ''; return; }
    if (!previous || previous.id !== ride.id) {
      const id = ride.id;
      $('trRating').textContent = '';
      $('trReply').classList.add('hidden');
      document.querySelectorAll('[data-msg]').forEach((b) => {
        b.classList.remove('sent');
        b.querySelector('small').textContent = 'إرسال';
      });
      db.rpc('customer_rating', { p_ride_id: String(id) }).then(({ data }) => {
        if (data && ride && ride.id === id) $('trRating').textContent = `(${Number(data).toFixed(1)} ★)`;
      }).catch(() => {});
    }
    loadMessages();
  });

  // فحص ردود الزبون
  setInterval(() => { if (ride && !document.hidden) loadMessages(); }, 5000);

  document.querySelectorAll('[data-msg]').forEach((b) => {
    b.onclick = async () => {
      if (!ride || sending) return;
      if (b.classList.contains('sent')) return toast('تم إرسال هذه الرسالة مسبقاً');
      sending = true;
      const small = b.querySelector('small');
      small.textContent = 'جاري الإرسال...';
      try {
        const { error } = await db.from('ride_messages').insert({
          ride_id: String(ride.id),
          body: QUICK[b.dataset.msg]
        });
        if (error) {
          small.textContent = 'إرسال';
          return toast('ما انرسلت الرسالة: ' + error.message, 'error');
        }
        await loadMessages();
      } catch (err) {
        small.textContent = 'إرسال';
        toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
      } finally {
        sending = false;
      }
    };
  });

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
