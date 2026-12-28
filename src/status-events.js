'use strict';

// Send an invalidation only. Each view re-reads its data through its authenticated route.
function createStatusEvents() {
  const clients = new Set();
  let pending;
  function changed() {
    if (pending || !clients.size) return;
    pending = setTimeout(() => {
      pending = null;
      for (const client of clients) {
        if (!client.write('data: changed\n\n')) client.end();
      }
    }, 500);
    pending.unref();
  }
  function connect(req, res) {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 1000\ndata: connected\n\n');
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15_000);
    // A reconnect also checks the login and account status again.
    const expire = setTimeout(() => res.end(), 60_000);
    res.on('close', () => {
      clients.delete(res);
      clearTimeout(expire);
      clearInterval(heartbeat);
    });
  }
  return { changed, connect };
}

module.exports = { createStatusEvents };
