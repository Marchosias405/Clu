(() => {
  'use strict';
  const id = document.currentScript?.dataset.measurement;
  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  if (!/^G-[A-Z0-9]{8,14}$/.test(id) || location.origin !== 'https://joinclu.app' ||
      canonical !== location.origin + location.pathname.replace(/\/index\.html$/, '/')) return;

  const key = 'clu.site.analytics.v1';
  const lifetime = 90 * 86400;
  const settings = document.querySelector('.visit-settings');
  const change = settings.querySelector('button');
  const notice = settings.querySelector('[role="status"]');
  const panel = document.getElementById('visit-choice');
  const buttons = panel.querySelectorAll('.visit-buttons button');
  const disable = 'ga-disable-' + id;
  let loaded = false;

  function preference() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (saved?.expires > Date.now() && ['yes', 'no'].includes(saved.choice)) return saved.choice;
    } catch { /* No storage means no remembered consent. */ }
    return null;
  }

  function show(open) {
    panel.hidden = !open;
    change.setAttribute('aria-expanded', String(open));
    if (!open) panel.querySelector('details').open = false;
  }

  function apply(choice) {
    const allow = choice === 'yes' && navigator.globalPrivacyControl !== true;
    window[disable] = !allow;
    if (!allow) {
      try {
        for (const name of ['_ga', '_ga_' + id.slice(2)]) {
          // Google can set a domain cookie even when host-only storage was requested.
          const expired = name + '=; Path=/; Secure; Max-Age=0; SameSite=Lax';
          document.cookie = expired;
          document.cookie = expired + '; Domain=joinclu.app';
        }
      } catch { /* This browser blocks access to cookies. */ }
      return;
    }
    // Skip URLs carrying query data or unrecognized fragments entirely.
    if (loaded || location.search || !/^(?:#(?:main|features|points|privacy|top|course-reviews|requests|classmates|beta|ios-launch|get-clu))?$/.test(location.hash)) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); }
    gtag('consent', 'default', {
      analytics_storage: 'granted', ad_storage: 'denied',
      ad_user_data: 'denied', ad_personalization: 'denied',
    });
    gtag('js', new Date());
    gtag('config', id, {
      page_location: canonical, page_referrer: '', page_title: document.title,
      allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_domain: 'none', cookie_flags: 'SameSite=Lax;Secure',
      cookie_expires: lifetime, cookie_update: false,
    });
    const tag = document.createElement('script');
    tag.async = true;
    tag.referrerPolicy = 'no-referrer';
    tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
    document.head.appendChild(tag);
  }

  function sync() {
    const choice = preference();
    notice.textContent = '';
    apply(choice);
    settings.hidden = navigator.globalPrivacyControl === true;
    show(!choice && !settings.hidden);
  }
  change.addEventListener('click', () => {
    show(panel.hidden);
    if (!panel.hidden) buttons[0].focus();
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      show(false);
      change.focus({ preventScroll: true });
    }
  });
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const choice = button.value;
      notice.textContent = '';
      try {
        localStorage.setItem(key, JSON.stringify({ choice, expires: Date.now() + lifetime * 1000 }));
      } catch {
        // A full store may still allow removal of an earlier opt-in.
        if (choice === 'no') {
          try { localStorage.removeItem(key); } catch { /* Storage is blocked. */ }
        }
        notice.textContent = 'Your choice applies to this page. Your browser could not save it for future visits.';
      }
      show(false);
      apply(choice);
    });
  }
  window.addEventListener('storage', event => {
    if (!event.key || event.key === key) sync();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) sync(); });
  sync();
})();
