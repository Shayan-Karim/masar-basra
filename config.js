/* مسار (Masar) — الإعدادات والدوال المشتركة للتطبيقات الثلاثة
   ترتيب التحميل: supabase-js من CDN، ثم هذا الملف، ثم ملف التطبيق */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://fcjtssaapcnvocksoiqq.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_aDCXZtuW2NgPmCk2olLW-w_zOql294d';

  const isConfigured =
    SUPABASE_URL.startsWith('https://') && !SUPABASE_ANON_KEY.startsWith('PUT_');

  const db = isConfigured && window.supabase
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          // جلسة مستقلة لكل تطبيق على نفس الجهاز
          storageKey: location.pathname.endsWith('driver.html') ? 'masar-driver'
            : location.pathname.endsWith('admin.html') ? 'masar-admin'
            : 'masar-customer'
        }
      })
    : null;

  const APP = Object.freeze({
    city: 'البصرة', // يجب أن يطابق قيمة pricing_rules.city حرفياً
    center: [30.5081, 47.7835],
    zoom: 13,
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileAttribution: '&copy; OpenStreetMap contributors',
    osrmUrl: 'https://router.project-osrm.org/route/v1/driving',
    nominatimUrl: 'https://nominatim.openstreetmap.org',
    locationIntervalMs: 5000,
    sosHoldMs: 2000
  });

  const STATUS_AR = Object.freeze({
    requested: 'ندوّر لك على كابتن',
    accepted: 'الكابتن بطريقه إلك',
    arrived: 'الكابتن وصل وينتظرك',
    in_progress: 'أنت بالطريق، رحلة سعيدة',
    completed: 'وصلت بالسلامة',
    cancelled: 'انلغت الرحلة'
  });

  // تحويل الأرقام العربية والفارسية إلى إنجليزية
  function toEnglishDigits(value) {
    return String(value ?? '').replace(/[٠-٩۰-۹]/g, (d) => {
      const code = d.charCodeAt(0);
      return String(code >= 0x06F0 ? code - 0x06F0 : code - 0x0660);
    });
  }

  // يرجع +9647XXXXXXXXX أو null إذا الرقم غير صحيح
  function normalizePhone(input) {
    let n = toEnglishDigits(input).replace(/\D/g, '');
    if (n.startsWith('00964')) n = n.slice(5);
    else if (n.startsWith('964')) n = n.slice(3);
    if (n.startsWith('0')) n = n.slice(1);
    return /^7[45789]\d{8}$/.test(n) ? '+964' + n : null;
  }

  function phoneToEmail(input) {
    const phone = normalizePhone(input);
    return phone ? phone.slice(1) + '@masar.iq' : null;
  }

  // تقدير للعرض فقط، بنفس أعمدة pricing_rules
  function calcFare(rule, distanceKm, durationMin) {
    const raw =
      (Number(rule.base_fare_iqd) +
        Number(rule.per_km_iqd) * distanceKm +
        Number(rule.per_min_iqd) * durationMin) *
      Number(rule.surge_multiplier || 1);
    const floor = Math.ceil(Number(rule.min_fare_iqd) / 250) * 250;
    return Math.max(Math.round(raw / 250) * 250, floor);
  }

  function formatIQD(amount) {
    return Number(amount || 0).toLocaleString('en-US') + ' د.ع';
  }

  // استخدمها لأي نص من المستخدمين قبل وضعه داخل innerHTML
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function toast(message, type = 'info') {
    let box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    const item = document.createElement('div');
    item.className = 'toast toast-' + type;
    item.textContent = message;
    box.appendChild(item);
    setTimeout(() => item.remove(), 4000);
  }

  window.MASAR = Object.freeze({
    db, isConfigured, APP, STATUS_AR,
    toEnglishDigits, normalizePhone, phoneToEmail,
    calcFare, formatIQD, escapeHtml, toast
  });
   if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
   }
   
})();
