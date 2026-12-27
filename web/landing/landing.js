const hero = document.querySelector('.hero[data-side]');
if (hero) setupHero(hero);

function setupHero(section) {
  const art = section.querySelector('.hero-art');
  const choices = section.querySelector('.hero-choices');
  const buttons = choices.querySelectorAll('button');
  const copy = section.querySelectorAll('[data-copy]');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const alt = {
    give: 'Clu’s raccoon and blue eagle share a high-five.',
    get: 'Clu’s raccoon and blue eagle shake hands.',
  };
  let request = 0;
  let timer;
  let visible = false;
  let manual = false;
  let started = false;

  function canFlip() {
    return visible && !document.hidden && !motion.matches && !manual &&
      !(window.matchMedia('(hover: hover)').matches && section.matches(':hover'));
  }

  async function show(side, automatic = false) {
    const id = ++request;
    const image = new Image();
    image.alt = alt[side];
    const still = '/assets/hero-' + side + '-still.webp';
    image.src = motion.matches ? still : '/assets/hero-' + side + '.webp';
    try {
      await image.decode();
    } catch {
      if (id !== request) return;
      image.src = still;
      try { await image.decode(); } catch { return; }
    }
    if (id !== request || (automatic && !canFlip())) return;
    // Commit art and text together so a slow download never exposes an empty panel.
    art.replaceChildren(image);
    section.dataset.side = side;
    for (const part of copy) part.setAttribute('aria-hidden', String(part.dataset.copy !== side));
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === side));
    if (automatic) stopAuto();
  }

  function stopAuto() {
    manual = true;
    window.clearTimeout(timer);
  }

  function schedule() {
    window.clearTimeout(timer);
    if (canFlip()) timer = window.setTimeout(() => show('get', true), 6500);
  }

  async function onVisibility() {
    if (!started && visible && !document.hidden) {
      started = true;
      if (!motion.matches) await show(section.dataset.side);
    }
    schedule();
  }

  choices.hidden = false;
  section.dataset.enhanced = '';
  for (const button of buttons) {
    button.addEventListener('click', () => {
      stopAuto();
      show(button.dataset.view);
    });
  }
  section.addEventListener('focusin', stopAuto);
  section.addEventListener('pointerdown', stopAuto);
  section.addEventListener('pointerenter', schedule);
  section.addEventListener('pointerleave', schedule);
  motion.addEventListener('change', () => {
    window.clearTimeout(timer);
    show(section.dataset.side).then(schedule);
  });
  document.addEventListener('visibilitychange', onVisibility);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    onVisibility();
  });
  observer.observe(section);
}

const lookup = document.querySelector('.lookup');
if (lookup) {
  lookup.addEventListener('submit', () => {
    const field = lookup.elements.namedItem('code');
    field.value = field.value.trim().toUpperCase().replace(/^([A-Z]+)\s*(\d)/, '$1 $2');
  });
}

const countLabel = document.getElementById('launch-count');
if (countLabel) {
  const progress = document.getElementById('launch-progress');
  const status = document.getElementById('launch-status');
  // Match the public joinclu.app counter, independently of the Preview sign-in links.
  const endpoint = 'https://ncinkovzwdwkxphkohzl.supabase.co/rest/v1/rpc/ios_launch_count';
  const publishableKey = 'sb_publishable_YZhm7A_Q44YXMNF5asnMnQ_oiroOFU5';
  let pending = false;
  let lastCount = null;

  async function refreshCount() {
    if (pending || document.hidden) return;
    pending = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(endpoint, {
        headers: { apikey: publishableKey },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Count unavailable');
      const count = await response.json();
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid count');

      if (count !== lastCount) {
        countLabel.textContent = count.toLocaleString('en-CA');
        progress.value = Math.min(count, progress.max);
        progress.hidden = false;
        lastCount = count;
      }
      const message = count >= progress.max ? 'iOS launch goal reached!' : 'Updates every 30 seconds';
      if (status.textContent !== message) status.textContent = message;
    } catch {
      const message = lastCount === null ? 'Count unavailable. Retrying…' : 'Last known count. Reconnecting…';
      if (status.textContent !== message) status.textContent = message;
    } finally {
      window.clearTimeout(timeout);
      pending = false;
    }
  }

  refreshCount();
  window.setInterval(refreshCount, 30000);
  document.addEventListener('visibilitychange', refreshCount);
  window.addEventListener('online', refreshCount);
}
