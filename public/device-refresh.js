'use strict';

(() => {
  const editing = () => document.querySelector('.device-workspace form :focus, .device-workspace [aria-busy="true"]')
    || window.getSelection()?.type === 'Range';
  watchMonitor(async () => {
    if (editing()) return;
    const response = await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok || response.redirected) return;
    const next = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (!next.getElementById('device-content') || editing() || document.hidden) return;
    for (const selector of ['#device-content', '.device-title', '.device-context', '.device-actions']) {
      const current = document.querySelector(selector);
      const replacement = next.querySelector(selector);
      if (!current || !replacement) continue;
      if (selector === '.device-actions') {
        // Keep the print button and its browser event handler mounted.
        for (const form of current.querySelectorAll('form')) form.remove();
        current.prepend(...replacement.querySelectorAll('form'));
      } else {
        current.replaceWith(replacement);
      }
    }
  }, 30000);
})();
