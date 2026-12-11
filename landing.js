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
  const endpoint = 'https://udbijakeasbvoycjyghe.supabase.co/rest/v1/rpc/ios_launch_count';
  const publishableKey = 'sb_publishable_pHV4gfGmmPuLtxMmBZG51w_tDAiGUlP';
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
