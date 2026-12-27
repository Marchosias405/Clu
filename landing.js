(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const pause = $('.pause');
  const menu = $('.menu');
  const nav = $('#links');
  const arc = $('.arc');
  const devices = all('.device');
  const choices = all('[data-for]');
  const modal = $('.viewer');
  const guides = $('.guides');
  const friends = $('#friends');
  let paused = motion.matches;
  let current = 1;
  let chosen = false;
  let pose = 'give';
  let poseChosen = false;
  let drag = null;
  let swiped = false;

  function expandMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('expanded', open);
  }
  menu.addEventListener('click', event => {
    const opening = !nav.classList.contains('expanded');
    expandMenu(opening);
    if (opening && event.detail === 0) nav.querySelector('a').focus();
  });
  document.addEventListener('click', e => {
    if (nav.classList.contains('expanded') && !menu.contains(e.target)) expandMenu(false);
  });
  document.addEventListener('focusin', e => {
    if (!e.target.closest('.mast')) expandMenu(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && nav.classList.contains('expanded')) {
      expandMenu(false);
      menu.focus();
    }
  });

  // The same three buttons keep their focus and screen reader labels as they move.
  function select(index, manual = true) {
    const n = devices.length;
    current = (index + n) % n;
    $('.zoom span').textContent = devices[current].dataset.id === 'requests' ? 'Explore a request' : 'View full screen';
    if (manual) chosen = true;
    devices.forEach((device, i) => {
      const pos = (i - current + n + 1) % n - 1;
      const { title, id } = device.dataset;
      device.dataset.pos = String(pos);
      device.setAttribute('aria-label', pos ? 'Show ' + title : 'Enlarge ' + title);
      choices[i].setAttribute('aria-pressed', String(!pos));
      document.getElementById(id).hidden = Boolean(pos);
      if (pos) {
        const note = $(pos < 0 ? '.left-note' : '.right-note');
        note.firstChild.nodeValue = id === 'classmates' ? 'Find classmates' : title;
      }
    });
  }
  function showHash() {
    const index = devices.findIndex(d => '#' + d.dataset.id === location.hash);
    if (index < 0) return;
    select(index);
    $('#features').scrollIntoView({ behavior: 'instant' });
  }
  choices.forEach((choice, i) => choice.addEventListener('click', () => select(i)));
  $('.prev').addEventListener('click', () => select(current - 1));
  $('.next').addEventListener('click', () => select(current + 1));
  $('#features').addEventListener('keydown', e => {
    if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    select(current + (e.key === 'ArrowRight' ? 1 : -1));
    if (choices.includes(e.target)) choices[current].focus();
    if (devices.includes(e.target)) devices[current].focus();
  });

  const requestViews = all('.request-views button');
  function showExample(button) {
    const image = devices[current].querySelector('img');
    for (const view of requestViews) view.setAttribute('aria-pressed', String(view === button));
    $('#big').src = button.dataset.screen || image.src;
    $('#big').alt = button.dataset.alt || image.alt;
    $('.scroll').scrollTop = 0;
  }
  requestViews.forEach(button => button.addEventListener('click', () => showExample(button)));

  function zoom() {
    chosen = true;
    const device = devices[current];
    $('#full-title').textContent = device.dataset.title;
    $('.request-views').hidden = device.dataset.id !== 'requests';
    showExample(requestViews[0]);
    modal.showModal();
  }
  devices.forEach((device, i) => device.addEventListener('click', e => {
    if (swiped && e.detail) return;
    if (i === current) zoom();
    else select(i);
  }));
  $('.zoom').addEventListener('click', zoom);
  all('.guide-open').forEach(el => el.addEventListener('click', () => guides.showModal()));
  all('dialog').forEach(dialog => {
    dialog.querySelector('.close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    });
  });
  $('.guides form').addEventListener('submit', () => {
    const input = $('#code');
    input.value = input.value.trim().toUpperCase().replace(/^([A-Z]+)\s*(\d)/, '$1 $2');
  });

  // Capture only after a horizontal gesture so a normal tap still opens a phone.
  arc.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    swiped = false;
  });
  arc.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    if (!swiped) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(e.clientY - drag.y)) return;
      swiped = true;
      arc.setPointerCapture(e.pointerId);
      arc.classList.add('dragging');
    }
    if (paused) return;
    arc.style.setProperty('--drag', Math.max(-95, Math.min(95, dx * .56)) + 'px');
    arc.style.setProperty('--turn', Math.max(-4, Math.min(4, dx * .025)) + 'deg');
  });
  function finishDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    drag = null;
    arc.classList.remove('dragging');
    arc.style.removeProperty('--drag');
    arc.style.removeProperty('--turn');
    if (swiped && e.type === 'pointerup' && Math.abs(dx) > 35) select(current - Math.sign(dx));
  }
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);

  function setPose(next, animate) {
    pose = next;
    all('[data-pose]').forEach(el => {
      const active = el.dataset.pose === pose;
      el.setAttribute('aria-pressed', String(active));
      document.getElementById(el.dataset.pose).hidden = !active;
    });
    friends.src = 'assets/hero-' + pose + (animate ? '' : '-still') + '.webp';
    friends.alt = 'Clu’s raccoon and blue eagle ' + (pose === 'give' ? 'high-five.' : 'shake hands.');
  }
  all('[data-pose]').forEach(el => el.addEventListener('click', () => {
    poseChosen = true;
    setPose(el.dataset.pose, !paused);
  }));
  all('[data-identity]').forEach(el => el.addEventListener('click', () => {
    const hidden = el.dataset.identity === 'hidden';
    $('#who').textContent = hidden ? 'Anonymous User' : 'Mira Lin';
    $('#face').src = 'assets/' + (hidden ? 'hidden' : 'visible') + '.png';
    all('[data-identity]').forEach(button => button.setAttribute('aria-pressed', String(el === button)));
  }));

  // Static and animated versions share the same outlines. Unload loops offscreen.
  const visible = new Set();
  const loops = all('.loop');
  const pair = $('.pair');
  let pairPlaying = false;
  for (const image of loops) image.dataset.rest = image.getAttribute('src');
  function syncArt() {
    const animate = !paused && !document.hidden;
    for (const image of loops) {
      const src = animate && visible.has(image) ? image.dataset.loop : image.dataset.rest;
      if (image.getAttribute('src') !== src) image.src = src;
    }
    const moving = animate && visible.has(pair);
    if (moving !== pairPlaying) {
      setPose(pose, moving);
      pairPlaying = moving;
    }
  }
  function setPaused(value) {
    paused = value;
    document.documentElement.classList.toggle('still', paused);
    pause.title = paused ? 'Play animations' : 'Pause animations';
    pause.setAttribute('aria-label', pause.title);
    pause.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    syncArt();
  }
  // Re-enabling motion later must not replay the introductory reveal.
  $('.cast').addEventListener('animationend', () => document.documentElement.classList.add('entered'), { once: true });
  if (paused) document.documentElement.classList.add('entered');
  setPaused(paused);
  pause.addEventListener('click', () => {
    document.documentElement.classList.add('entered');
    setPaused(!paused);
  });
  motion.addEventListener('change', e => {
    document.documentElement.classList.add('entered');
    setPaused(e.matches);
  });
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio >= .1) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    syncArt();
  }, { threshold: .1 });
  for (const element of [...loops, pair, arc]) observer.observe(element);
  function canRotate(element) {
    return !paused && !document.hidden && visible.has(element) && !$('dialog[open]');
  }
  setInterval(() => {
    if (chosen || drag || !canRotate(arc) || $('#features').matches(':focus-within') || arc.matches(':hover')) return;
    select(current + 1, false);
  }, 8500);
  setInterval(() => {
    if (poseChosen || !canRotate(pair) || $('.exchange').matches(':focus-within')) return;
    setPose(pose === 'give' ? 'get' : 'give', true);
  }, 6800);
  select(current, false);
  showHash();
  window.addEventListener('hashchange', showHash);

  // Public aggregate only. A failed request never invents a count or erases a good one.
  const goal = $('#ios-launch');
  const progress = $('#progress');
  const status = $('#status');
  let pending = false;
  async function refreshCount() {
    if (document.hidden || pending) return;
    pending = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('https://ncinkovzwdwkxphkohzl.supabase.co/rest/v1/rpc/ios_launch_count', {
        method: 'GET', headers: { apikey: goal.dataset.public },
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const count = await response.json();
      if (!Number.isSafeInteger(count) || count < 0) throw new Error();
      $('#count').textContent = count.toLocaleString('en-CA');
      progress.value = Math.min(progress.max, count);
      const label = count >= progress.max ? 'Goal reached!' : (progress.max - count) + ' to go · Updates every 30s';
      if (status.textContent !== label) status.textContent = label;
    } catch {
      status.textContent = progress.hasAttribute('value') ? 'Last known count · Retrying…' : 'Count unavailable · Retrying…';
    } finally {
      clearTimeout(timeout);
      pending = false;
    }
  }
  document.addEventListener('visibilitychange', () => { syncArt(); refreshCount(); });
  window.addEventListener('online', refreshCount);
  setInterval(refreshCount, 30000);
  refreshCount();
})();
