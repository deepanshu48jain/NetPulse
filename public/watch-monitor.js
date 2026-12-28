'use strict';

function watchMonitor(refresh, fallbackMs) {
  let stream;
  let busy = false;
  let dirty = false;
  async function update() {
    dirty = true;
    if (busy || document.hidden) return;
    busy = true;
    try {
      do {
        dirty = false;
        await refresh();
      } while (dirty && !document.hidden);
    } catch {
      // Keep the last successful reading until the next event or fallback.
    } finally {
      busy = false;
    }
  }
  function connect() {
    stream?.close();
    if (document.hidden) return;
    stream = new EventSource('/monitoring/events');
    stream.onmessage = update;
  }
  document.addEventListener('visibilitychange', connect);
  window.addEventListener('pagehide', () => stream?.close());
  window.addEventListener('pageshow', e => { if (e.persisted) connect(); });
  setInterval(() => { if (!document.hidden) update(); }, fallbackMs);
  connect();
}
