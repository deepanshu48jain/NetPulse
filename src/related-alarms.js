'use strict';

const { macOwners } = require('./network-topology');

const outageTypes = ['device_down', 'host_down', 'unreachable', 'device_unreachable', 'reachability_down', 'offline'];
const windowMs = 10 * 60 * 1000;

function correlate(events, dependencies) {
  const byDevice = new Map();
  for (const event of events) {
    if (!byDevice.has(event.device_id)) byDevice.set(event.device_id, []);
    byDevice.get(event.device_id).push(event);
  }
  const parents = new Map();
  for (const { root, endpoint, kind } of dependencies) {
    if (root === endpoint) continue;
    if (!parents.has(endpoint)) parents.set(endpoint, { Manual: new Set(), LLDP: new Set(), MAC: new Set() });
    parents.get(endpoint)[kind].add(root);
  }
  const activeParents = new Map();
  for (const [endpoint, candidates] of parents) {
    const kind = ['Manual', 'LLDP', 'MAC'].find(key => candidates[key].size);
    const options = candidates[kind];
    const eventsHere = byDevice.get(endpoint);
    if (options.size !== 1 || !eventsHere) continue;
    const [parent] = options;
    const upstream = byDevice.get(parent)?.[0];
    if (upstream && Math.abs(eventsHere[0].triggered_at - upstream.triggered_at) <= windowMs) {
      activeParents.set(endpoint, { parent, kind });
    }
  }
  const groups = new Map();
  for (const [endpoint, link] of activeParents) {
    let root = link.parent;
    const visited = new Set([endpoint]);
    while (activeParents.has(root) && !visited.has(root)) {
      visited.add(root);
      root = activeParents.get(root).parent;
    }
    if (visited.has(root)) continue;
    const incident = byDevice.get(root)[0];
    const related = byDevice.get(endpoint).filter(e => Math.abs(e.triggered_at - incident.triggered_at) <= windowMs);
    if (!related.length) continue;
    if (!groups.has(root)) groups.set(root, { upstream: incident, affected: [] });
    for (const event of related) groups.get(root).affected.push({ ...event, evidence: link.kind });
  }
  return [...groups.values()];
}

async function getRelatedAlarms(db) {
  const [events] = await db.query(`SELECT CAST(a.id AS CHAR) id, CAST(d.id AS CHAR) device_id, d.name device,
    a.message, a.severity, a.status, CONVERT_TZ(a.triggered_at, @@session.time_zone, '+00:00') triggered_at
    FROM alerts a JOIN devices d ON d.id=a.device_id WHERE d.is_monitored AND d.status='down'
    AND a.status IN ('open','acknowledged') AND a.interface_id IS NULL AND LOWER(a.alert_type) IN (?)
    ORDER BY a.triggered_at, a.id`, [outageTypes]);
  if (events.length < 2) return [];
  const [dependencies] = await db.query(`WITH ${macOwners}, single_mac_ports AS (
    SELECT m.source_id, m.bridge_port, MIN(m.mac) mac FROM mac_observations m
    JOIN mac_snapshots s USING (source_id) WHERE s.observed_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY
    GROUP BY m.source_id, m.bridge_port HAVING COUNT(DISTINCT m.mac)=1
  ) SELECT CAST(IF(upstream_is_lower, lower_device, higher_device) AS CHAR) root,
    CAST(IF(upstream_is_lower, higher_device, lower_device) AS CHAR) endpoint, 'Manual' kind FROM manual_links
    UNION ALL
    SELECT CAST(n.source_id AS CHAR), CAST(n.peer_id AS CHAR), 'LLDP'
    FROM lldp_neighbors n JOIN lldp_snapshots s USING (source_id)
    LEFT JOIN lldp_snapshots peer ON peer.source_id=n.peer_id
    LEFT JOIN mac_snapshots bridge ON bridge.source_id=n.peer_id
    WHERE n.peer_id IS NOT NULL AND peer.source_id IS NULL AND bridge.source_id IS NULL
      AND s.observed_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY
    UNION ALL
    SELECT CAST(p.source_id AS CHAR), CAST(o.device_id AS CHAR), 'MAC'
    FROM single_mac_ports p JOIN owners o ON o.mac=p.mac
    LEFT JOIN lldp_snapshots peer ON peer.source_id=o.device_id
    LEFT JOIN mac_snapshots bridge ON bridge.source_id=o.device_id
    WHERE o.device_id<>p.source_id AND peer.source_id IS NULL AND bridge.source_id IS NULL`);
  return correlate(events, dependencies);
}

// A database-scoped lock serializes senders across app replicas. A stable key
// lets the receiver deduplicate a retry after an ambiguous network response.
async function sendGroupedNotifications(pool, url, deliver = fetch) {
  const db = await pool.getConnection();
  const lock = "SHA2(CONCAT(DATABASE(), '/topology-webhook'), 256)";
  let acquired = false;
  try {
    const [[row]] = await db.query('SELECT GET_LOCK(' + lock + ', 0) acquired');
    acquired = Boolean(row.acquired);
    if (!acquired) return;
    for (const group of await getRelatedAlarms(db)) {
      const id = group.upstream.id;
      await db.execute(`INSERT INTO topology_notifications (root_alert_id, next_attempt_at) VALUES (?, UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE root_alert_id=topology_notifications.root_alert_id`, [id]);
      const [[due]] = await db.execute(`SELECT attempts FROM topology_notifications WHERE root_alert_id=?
        AND delivered_at IS NULL AND next_attempt_at <= UTC_TIMESTAMP(3)`, [id]);
      if (!due) continue;
      let status = 'Network error', delivered = false;
      try {
        const response = await deliver(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'netpulse-topology-' + id },
          body: JSON.stringify({ event: 'suspected_upstream_outage', ...group }) });
        delivered = response.ok;
        status = 'HTTP ' + response.status;
        await response.body?.cancel();
      } catch { /* Persist only the outcome. The URL can contain a secret. */ }
      const delay = Math.min(3600, 60 * 2 ** Math.min(due.attempts, 6));
      await db.execute(`UPDATE topology_notifications SET attempts=attempts+1, last_status=?,
        next_attempt_at=TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)), delivered_at=IF(?, UTC_TIMESTAMP(3), NULL)
        WHERE root_alert_id=?`, [status, delay, delivered, id]);
    }
  } finally {
    try { if (acquired) await db.query('SELECT RELEASE_LOCK(' + lock + ')'); }
    catch (error) { db.destroy(); throw error; }
    finally { db.release(); }
  }
}

function startNotifications(pool, destination) {
  if (!destination) return;
  if (!URL.canParse(destination) || new URL(destination).protocol !== 'https:') {
    throw new Error('TOPOLOGY_WEBHOOK_URL must be an HTTPS URL.');
  }
  async function run() {
    try { await sendGroupedNotifications(pool, destination); }
    catch { console.error('Grouped alarm delivery could not complete. Check topology migration and database access.'); }
    finally { setTimeout(run, 60000).unref(); }
  }
  void run();
}

module.exports = { correlate, getRelatedAlarms, sendGroupedNotifications, startNotifications };
