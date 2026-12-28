'use strict';

(() => {
  const rows = new Map([...document.querySelectorAll('tr[data-device-id]')].map(row => [row.dataset.deviceId, row]));
  document.addEventListener('submit', event => {
    const button = event.target.querySelector('.device-disclosure');
    if (!button) return;
    const details = document.getElementById(button.getAttribute('aria-controls'));
    event.preventDefault();
    details.hidden = !details.hidden;
    button.setAttribute('aria-expanded', String(!details.hidden));
  });
  if (new URLSearchParams(location.search).get('status')) {
    watchMonitor(async () => {
      const response = await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!response.ok || response.redirected) return;
      const panel = document.querySelector('.inventory-panel');
      const replacement = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('.inventory-panel');
      if (!replacement || document.hidden) return;
      const focused = panel.contains(document.activeElement) ? document.activeElement : null;
      for (const button of panel.querySelectorAll('.device-disclosure[aria-expanded="true"]')) {
        const next = replacement.querySelector('#' + button.id);
        if (next) {
          next.setAttribute('aria-expanded', 'true');
          replacement.querySelector('#' + next.getAttribute('aria-controls')).hidden = false;
        }
      }
      panel.replaceWith(replacement);
      if (focused?.id) document.getElementById(focused.id)?.focus({ preventScroll: true });
      else if (focused?.href) {
        [...replacement.querySelectorAll('a')].find(a => a.href === focused.href)?.focus({ preventScroll: true });
      }
    }, 5000);
    return;
  }
  if (!rows.size) return;
  const url = '/devices/status?' + new URLSearchParams({ ids: [...rows.keys()].join(',') });
  watchMonitor(async () => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok || response.redirected) return;
    for (const device of await response.json()) {
      const row = rows.get(device.id);
      if (!row) continue;
      const details = document.getElementById('health-' + device.id);
      for (const container of [row, details]) {
        for (const field of container.querySelectorAll('[data-health]')) {
          const value = device[field.dataset.health];
          if (field.textContent !== value) field.textContent = value;
        }
      }
      row.querySelector('.badge.dot').className = ('badge dot ' + device.tone).trim();
    }
  }, 5000);
})();
