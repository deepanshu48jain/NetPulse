'use strict';

const { getDeviceHealth } = require('./device-health');

const ranges = {
  live: { label: 'Last 5 minutes · ICMP', minutes: 5 },
  day: { label: 'Last 24 hours · collector', minutes: 1440 },
  week: { label: 'Last 7 days · collector', minutes: 10080 }
};
const bands = ['≤ 10 ms', '10–25 ms', '25–50 ms', '50–100 ms', '> 100 ms'];

async function rows(pool, sql, args) {
  return (await pool.query(sql, args))[0];
}

async function readPerformance(pool, device, requestedRange) {
  const hasExternal = device.sampled_loss != null || (device.latency != null && device.loss == null);
  const defaultRange = device.monitoring_protocol === 'icmp' && !hasExternal ? 'live' : 'day';
  const range = Object.hasOwn(ranges, requestedRange) ? requestedRange : defaultRange;
  const minutes = ranges[range].minutes;
  const end = new Date();
  const start = new Date(end.getTime() - minutes * 60000);
  const bucketSeconds = minutes; // 60 equally sized time buckets.
  const inputs = range === 'live' ? `SELECT observed_at AS stamp, latency_ms AS latency,
      attempts - replies AS loss, attempts AS weight
    FROM icmp_probe_rounds WHERE device_id = ? AND ip_address = ? AND observed_at BETWEEN ? AND ?`
    : `SELECT CONVERT_TZ(recorded_at, @@session.time_zone, '+00:00') AS stamp,
      IF(metric_name = 'latency', metric_value, NULL) AS latency,
      IF(metric_name = 'packet_loss', metric_value / 100, 0) AS loss,
      IF(metric_name = 'packet_loss', 1, 0) AS weight
    FROM metric_samples WHERE device_id = ? AND interface_id IS NULL
      AND recorded_at BETWEEN CONVERT_TZ(?, '+00:00', @@session.time_zone) AND CONVERT_TZ(?, '+00:00', @@session.time_zone)
      AND ((metric_name = 'latency' AND unit = 'ms') OR (metric_name = 'packet_loss' AND unit IN ('%','percent')))`;
  const args = range === 'live' ? [device.id, device.ip_address, start, end] : [device.id, start, end];
  const samples = await rows(pool, `WITH samples AS (${inputs})
    SELECT LEAST(59, FLOOR(TIMESTAMPDIFF(SECOND, ?, stamp) / ?)) AS bucket,
      CASE WHEN latency IS NULL THEN NULL WHEN latency <= 10 THEN 0 WHEN latency <= 25 THEN 1
        WHEN latency <= 50 THEN 2 WHEN latency <= 100 THEN 3 ELSE 4 END AS band,
      COUNT(latency) AS count_latency, SUM(latency) AS total_latency, SUM(loss) AS missed, SUM(weight) AS weight
    FROM samples GROUP BY bucket, band ORDER BY bucket`, [...args, start, bucketSeconds]);
  const buckets = Array.from({ length: 60 }, () => ({ count: 0, total: 0, missed: 0, weight: 0 }));
  const distribution = bands.map(label => ({ label, count: 0 }));
  for (const row of samples) {
    const b = buckets[row.bucket];
    b.count += Number(row.count_latency);
    b.total += Number(row.total_latency);
    b.missed += Number(row.missed);
    b.weight += Number(row.weight);
    if (row.band != null) distribution[row.band].count += Number(row.count_latency);
  }
  const sum = key => buckets.reduce((total, b) => total + b[key], 0);
  const ratio = (total, count) => count ? total / count : null;
  return { range, ranges, start, end, distribution, latencyCount: sum('count'),
    latency: buckets.map(b => ratio(b.total, b.count)), loss: buckets.map(b => ratio(100 * b.missed, b.weight)),
    average: ratio(sum('total'), sum('count')), averageLoss: ratio(100 * sum('missed'), sum('weight')) };
}

const eventQueries = {
  Inventory: `SELECT id, CONVERT_TZ(created_at, @@session.time_zone, '+00:00') AS stamp,
    'Device added' AS title, name AS detail, 'Inventory' AS kind, 'server' AS icon FROM devices WHERE id = ?`,
  Status: `SELECT id, started_at AS stamp, CONCAT('Status changed to ', state) AS title,
    'Availability observation' AS detail, 'Status' AS kind, 'activity' AS icon
    FROM device_availability_periods WHERE device_id = ?`,
  Alerts: `SELECT id, CONVERT_TZ(triggered_at, @@session.time_zone, '+00:00') AS stamp,
    CONCAT('Alert raised · ', severity) AS title, message AS detail, 'Alerts' AS kind, 'bell' AS icon FROM alerts WHERE device_id = ?
    UNION ALL SELECT id, CONVERT_TZ(resolved_at, @@session.time_zone, '+00:00'), 'Alert resolved', message,
      'Alerts', 'circle-check' FROM alerts WHERE device_id = ? AND resolved_at IS NOT NULL`
};

async function readHistory(pool, id, query) {
  const days = [1, 7, 30].includes(Number(query.days)) ? Number(query.days) : 7;
  const kind = Object.hasOwn(eventQueries, query.kind) ? query.kind : '';
  const page = Number(query.page || 1);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(page * 20)) return null;
  const kinds = kind ? [kind] : Object.keys(eventQueries);
  const union = kinds.map(key => eventQueries[key]).join(' UNION ALL ');
  const idParams = kinds.flatMap(key => key === 'Alerts' ? [id, id] : [id]);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  const [events, periods] = await Promise.all([
    rows(pool, `SELECT *, COUNT(*) OVER () AS total FROM (${union}) events WHERE stamp BETWEEN ? AND ?
      ORDER BY stamp DESC, kind, id DESC, title LIMIT 20 OFFSET ?`,
      [...idParams, start, end, (page - 1) * 20]),
    rows(pool, `SELECT state, GREATEST(started_at, ?) AS start_time, LEAST(COALESCE(ended_at, ?), ?) AS end_time
      FROM device_availability_periods WHERE device_id = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at > ?)
      ORDER BY started_at, id`, [start, end, end, id, end, start])
  ]);
  if (page > 1 && !events.length) return null;
  return { events, total: Number(events[0]?.total || 0), kinds: Object.keys(eventQueries), kind, days, page, periods, start, end };
}

async function getDevicePage(pool, id, tab, query) {
  const [device] = await getDeviceHealth(pool, [id]);
  if (!device) return null;
  const model = { device, tab };
  if (tab === 'overview' || tab === 'performance') {
    const [details] = await rows(pool, `SELECT d.hostname, d.snmp_version,
      (SELECT i.mac_address FROM interfaces i WHERE i.device_id = d.id AND i.ip_address = d.ip_address
        AND i.mac_address IS NOT NULL ORDER BY i.id LIMIT 1) AS mac,
      (SELECT metric_value FROM metric_samples WHERE device_id = d.id AND interface_id IS NULL
        AND metric_name = 'memory_usage' AND unit IN ('%','percent') ORDER BY recorded_at DESC, id DESC LIMIT 1) AS memory
      FROM devices d WHERE id = ?`, [id]);
    if (!details) return null;
    Object.assign(device, details);
  }
  if (tab === 'overview') model.alerts = await rows(pool, `SELECT message, severity,
      CONVERT_TZ(triggered_at, @@session.time_zone, '+00:00') AS stamp
    FROM alerts WHERE device_id = ? AND status IN ('open','acknowledged') ORDER BY severity DESC, triggered_at DESC, id DESC`, [id]);
  if (tab === 'performance') model.performance = await readPerformance(pool, device, query.range);
  if (tab === 'diagnostics') model.rounds = await rows(pool, `SELECT observed_at, attempts, replies, latency_ms
    FROM icmp_probe_rounds WHERE device_id = ? AND ip_address = ? AND observed_at >= UTC_TIMESTAMP(3) - INTERVAL 5 MINUTE
    ORDER BY observed_at DESC, id DESC LIMIT 10`, [id, device.ip_address]);
  if (tab === 'history') {
    model.history = await readHistory(pool, id, query);
    if (!model.history) return null;
  }
  return model;
}

module.exports = { getDevicePage };
