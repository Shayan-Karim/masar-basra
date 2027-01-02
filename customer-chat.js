(function () {
  'use strict';
  const M = window.MASAR;
  const { db, toast, escapeHtml: esc } = M || {};
  if (!db) return;

  const $ = (id) => document.getElementById(id);
  const CHAT_STATUSES = ['accepted', 'arrived', 'in_progress'];
  const QUICK_REPLIES = [
    'شكراً كابتن، أنا واقف يم البوابة',
    'أنا طالع الآن، دقيقة واحدة',
    'تمام، بانتظارك'
  ];

  const driverCard = $('driverCard');
  if (!driverCard) return;

  driverCard.insertAdjacentHTML('afterend', `
    <section class="card cc-box hidden" id="ccBox" aria-label="الرسائل مع الكابتن">
      <div class="cc-head">
        <strong>رسائل الرحلة مع الكابتن</strong>
        <span class="cc-badge" id="ccState">متصل</span>
      </div>
      <div class="cc-list" id="ccList" aria-live="polite">
        <p class="cc-empty">ستظهر هنا رسائل الكابتن ويمكنك الرد عليها.</p>
      </div>
      <div class="cc-chips" id="ccChips">
        ${QUICK_REPLIES.map((q, i) => `<button type="button" class="cc-chip" data-cc-quick="${i}">${esc(q)}</button>`).join('')}
      </div>
      <form class="cc-form" id="ccForm">
        <input class="input cc-input" id="ccInput" maxlength="120" placeholder="اكتب رداً قصيراً للكابتن..." autocomplete="off">
        <button type="submit" class="btn btn-primary cc-send" id="ccSend">إرسال</button>
      </form>
    </section>
  `);

  let ride = null;
  let sending = false;
  let msgChannel = null;
  let pollTimer = null;
  let lastRenderKey = '';
  let lastDriverMsgId = 0;
  let initialLoadedRideId = null;

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
    } catch (err) {
      return '';
    }
  }

  function stopChat() {
    if (msgChannel) db.removeChannel(msgChannel);
    msgChannel = null;
    clearInterval(pollTimer);
    pollTimer = null;
    lastRenderKey = '';
    lastDriverMsgId = 0;
    initialLoadedRideId = null;
  }

  function renderMessages(rows, currentRide) {
    const list = $('ccList');
    if (!list) return;

    const key = rows.length ? `${currentRide.id}:${rows.length}:${rows[rows.length - 1].id}` : `${currentRide.id}:0`;
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    if (!rows.length) {
      list.innerHTML = '<p class="cc-empty">ستظهر هنا رسائل الكابتن ويمكنك الرد عليها.</p>';
      return;
    }

    list.innerHTML = rows.map((m) => {
      const fromMe = m.sender_id === currentRide.customer_id;
      return `
        <div class="cc-msg ${fromMe ? 'me' : 'driver'}">
          <small>${fromMe ? 'أنت' : 'الكابتن'} • ${esc(formatTime(m.created_at))}</small>
          <p>${esc(m.body)}</p>
        </div>`;
    }).join('');
    list.scrollTop = list.scrollHeight;
  }

  async function loadMessages() {
    const current = ride;
    if (!current) return;
    const { data, error } = await db.from('ride_messages')
      .select('id,sender_id,body,created_at')
      .eq('ride_id', String(current.id))
      .order('id', { ascending: true });

    if (error || !ride || ride.id !== current.id) return;
    const rows = data || [];
    renderMessages(rows, current);

    const driverMsgs = rows.filter((m) => m.sender_id === current.driver_id);
    const newestDriverMsg = driverMsgs.length ? driverMsgs[driverMsgs.length - 1] : null;

    if (initialLoadedRideId !== current.id) {
      initialLoadedRideId = current.id;
      lastDriverMsgId = newestDriverMsg ? newestDriverMsg.id : 0;
      return;
    }

    if (newestDriverMsg && newestDriverMsg.id > lastDriverMsgId) {
      lastDriverMsgId = newestDriverMsg.id;
      if (navigator.vibrate) navigator.vibrate([150, 80, 150]);
      toast('الكابتن: ' + newestDriverMsg.body);
    }
  }

  async function sendBody(rawText) {
    if (!ride || sending) return;
    const body = String(rawText || '').trim().slice(0, 120);
    if (!body) return;

    sending = true;
    $('ccSend').disabled = true;
    document.querySelectorAll('[data-cc-quick]').forEach((b) => { b.disabled = true; });
    try {
      const { error } = await db.from('ride_messages').insert({
        ride_id: String(ride.id),
        body
      });
      if (error) {
        toast('ما انرسلت الرسالة: ' + error.message, 'error');
        return false;
      }
      await loadMessages();
      return true;
    } catch (err) {
      toast('صار خطأ بالاتصال، حاول مرة ثانية', 'error');
      return false;
    } finally {
      sending = false;
      $('ccSend').disabled = false;
      document.querySelectorAll('[data-cc-quick]').forEach((b) => { b.disabled = false; });
    }
  }

  document.querySelectorAll('[data-cc-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = QUICK_REPLIES[Number(btn.dataset.ccQuick)];
      if (text) sendBody(text);
    });
  });

  $('ccForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('ccInput');
    const ok = await sendBody(input.value);
    if (ok) input.value = '';
  });

  document.addEventListener('masar:customer-ride', (e) => {
    const next = e.detail;
    const canChat = Boolean(next && next.driver_id && CHAT_STATUSES.includes(next.status));
    $('ccBox').classList.toggle('hidden', !canChat);

    if (!canChat) {
      ride = null;
      stopChat();
      return;
    }

    const changed = !ride || ride.id !== next.id;
    ride = next;

    if (changed) {
      stopChat();
      loadMessages();
      msgChannel = db.channel('ride-msg-' + next.id)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'ride_messages',
          filter: 'ride_id=eq.' + String(next.id)
        }, loadMessages)
        .subscribe();
      pollTimer = setInterval(() => {
        if (ride && !document.hidden) loadMessages();
      }, 5000);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ride) loadMessages();
  });
})();
