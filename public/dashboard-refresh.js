'use strict';

(() => {
  let content = document.querySelector('#dashboard-content');
  let pending;
  const mount = state => content.dataset.view === 'gis' ? mountDeviceMap(state)
    : content.dataset.view === 'topology' ? mountNetworkMap(state) : {};
  let map = mount();
  const editing = () => content.querySelector('details[data-keep="manual-link"][open]') ||
    content.querySelector('form :focus') || content.querySelector('[aria-busy="true"]');
  async function refresh(destination) {
    if (pending) {
      if (!destination) return;
      pending.abort();
    }
    const controller = new AbortController();
    pending = controller;
    const url = new URL(destination || location.href, location.origin);
    if (!destination && content.dataset.focus) url.searchParams.set('device', content.dataset.focus);
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      if (!response.ok || response.redirected) throw new Error();
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const next = doc.getElementById('dashboard-content');
      if (!next || next.dataset.view !== content.dataset.view) throw new Error();
      if (pending !== controller || (!destination && (document.hidden || editing()))) return;
      const state = map.state?.();
      const opened = new Set([...content.querySelectorAll('details[open]')].map(d => d.dataset.keep));
      const draft = content.querySelector('.manual-link-form');
      const fields = draft ? new FormData(draft) : [];
      for (const [key, value] of fields) {
        const input = next.querySelector('.manual-link-form')?.elements.namedItem(key);
        if (input && key !== 'csrfToken') input.value = value;
      }
      for (const d of next.querySelectorAll('details[data-keep]')) d.open = opened.has(d.dataset.keep);
      map.destroy?.();
      content.replaceWith(next);
      content = next;
      map = mount(state);
      const badge = doc.querySelector('.dashboard-status .badge');
      if (badge) document.querySelector('.dashboard-status .badge').replaceWith(badge);
      if (destination) history.pushState({}, '', url);
    } catch {
      if (destination && !controller.signal.aborted) location.assign(url);
    } finally {
      if (pending === controller) pending = null;
    }
  }
  document.addEventListener('click', e => {
    const link = e.target.closest('a');
    if (content.dataset.view !== 'topology' || !content.contains(link) || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !link) return;
    const href = link.getAttribute('href');
    if (!href?.startsWith('/dashboard?view=topology&device=')) return;
    e.preventDefault();
    refresh(href);
  });
  document.addEventListener('submit', e => {
    if (!e.target.querySelector('#focus-device')) return;
    e.preventDefault();
    refresh('/dashboard?' + new URLSearchParams(new FormData(e.target)));
  });
  window.addEventListener('popstate', () => location.reload());
  watchMonitor(() => { if (!editing()) return refresh(); }, 30000);
})();
