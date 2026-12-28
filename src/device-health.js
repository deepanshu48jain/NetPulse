'use strict';

const { formatIst } = require('./time');

// Use the latest compatible sample for each reading. Collectors can publish other units.
function latestMetric(device, port, name, units) {
  return `(SELECT m.metric_value FROM metric_samples m WHERE m.device_id = ${device}
    AND m.interface_id ${port} AND m.metric_name = '${name}' AND m.unit IN (${units})
    ORDER BY m.recorded_at DESC, m.id DESC LIMIT 1)`;
}

const percent = "'%', 'percent'";
const portMetric = (name, units) => latestMetric('i.device_id', '= i.id', name, units);
const deviceMetric = (name, units) => latestMetric('d.id', 'IS NULL', name, units);

// Restrict all history and metric lookups to devices on the visible page.
async function getDeviceHealth(pool, ids) {
  if (!ids.length) return [];
  const [rows] = await pool.query(`WITH periods AS (
    SELECT p.device_id, p.state, p.started_at,
      TIMESTAMPDIFF(MICROSECOND, GREATEST(p.started_at, UTC_TIMESTAMP(3) - INTERVAL 1 DAY),
        COALESCE(p.ended_at, UTC_TIMESTAMP(3))) AS elapsed
    FROM device_availability_periods p WHERE p.device_id IN (?) AND p.state IN ('online','offline')
      AND p.started_at <= UTC_TIMESTAMP(3) AND (p.ended_at IS NULL OR p.ended_at > UTC_TIMESTAMP(3) - INTERVAL 1 DAY)
  ), reliability AS (
    SELECT device_id, SUM(IF(state = 'online', elapsed, 0)) * 100 / NULLIF(SUM(elapsed), 0) AS availability,
      SUM(state = 'offline' AND started_at >= UTC_TIMESTAMP(3) - INTERVAL 1 DAY) AS outages
    FROM periods GROUP BY device_id
  ), rounds AS (
    SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.device_id ORDER BY r.observed_at DESC, r.id DESC) AS position
    FROM icmp_probe_rounds r JOIN devices d ON d.id = r.device_id AND d.ip_address = r.ip_address
    WHERE r.device_id IN (?) AND d.is_monitored AND d.monitoring_protocol = 'icmp'
      AND r.observed_at > UTC_TIMESTAMP(3) - INTERVAL 5 MINUTE
  ), quality AS (
    SELECT device_id, SUM(attempts - replies) * 100 / SUM(attempts) AS loss,
      MAX(IF(position = 1, latency_ms, NULL)) AS latency FROM rounds GROUP BY device_id
  ), incidents AS (
    SELECT a.device_id, a.severity, a.message, COUNT(*) OVER (PARTITION BY a.device_id) AS total,
      ROW_NUMBER() OVER (PARTITION BY a.device_id ORDER BY a.severity DESC, a.triggered_at DESC, a.id DESC) AS position
    FROM alerts a WHERE a.device_id IN (?) AND a.status IN ('open','acknowledged')
  ), ports AS (
    SELECT i.device_id, i.id, i.name, COALESCE(${portMetric('interface_utilization', percent)},
      NULLIF(GREATEST(COALESCE(${portMetric('traffic_in', "'bps'")}, -1),
        COALESCE(${portMetric('traffic_out', "'bps'")}, -1)), -1) * 100 / NULLIF(i.speed_bps, 0)) AS utilization
    FROM interfaces i WHERE i.device_id IN (?) AND i.is_monitored
  ), busiest AS (
    SELECT ports.*, ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY utilization DESC, id) AS position
    FROM ports WHERE utilization IS NOT NULL
  )
  SELECT CAST(d.id AS CHAR) AS id, d.name, d.vendor, d.model, d.location, d.ip_address,
    t.name AS device_type, c.name AS category, d.status, d.is_monitored, d.monitoring_protocol,
    CONVERT_TZ(d.last_seen_at, @@session.time_zone, '+00:00') AS last_seen_at, d.last_checked_at,
    COALESCE(d.status_changed_at, IF(p.state IN ('online','offline','unmonitored'), p.started_at, NULL)) AS state_since,
    EXISTS(SELECT 1 FROM device_availability_periods h WHERE h.device_id = d.id AND h.state IN ('online','offline')) AS previously_observed,
    r.availability, r.outages, a.total, a.severity, a.message, q.loss,
    IF(q.device_id IS NULL, ${deviceMetric('latency', "'ms'")}, q.latency) AS latency,
    IF(q.device_id IS NULL, ${deviceMetric('packet_loss', percent)}, NULL) AS sampled_loss,
    ${deviceMetric('cpu_usage', percent)} AS cpu,
    b.name AS port_name, b.utilization AS port_usage
  FROM devices d JOIN device_types t ON t.id = d.device_type_id JOIN device_categories c ON c.id = t.category_id
  LEFT JOIN reliability r ON r.device_id = d.id LEFT JOIN quality q ON q.device_id = d.id
  LEFT JOIN device_availability_periods p ON p.open_device_id = d.id
  LEFT JOIN incidents a ON a.device_id = d.id AND a.position = 1
  LEFT JOIN busiest b ON b.device_id = d.id AND b.position = 1
  WHERE d.id IN (?) ORDER BY d.name, d.id`, [ids, ids, ids, ids, ids]);
  return rows.map(row => ({ ...row, health: describeHealth(row) }));
}

function describeHealth(row, now = Date.now()) {
  const statuses = { up: ['Online', 'success'], down: ['Offline', 'danger'], warning: ['Degraded', 'warning'] };
  const pending = !row.last_checked_at && !row.last_seen_at && !row.previously_observed
    && !row.state_since;
  const [label, tone] = row.is_monitored
    ? statuses[row.status] || [pending ? 'Awaiting first check' : 'Unknown', '']
    : ['Unmonitored', ''];
  let age = '';
  if (row.state_since) {
    const minutes = Math.max(0, Math.floor((now - row.state_since.getTime()) / 60000));
    age = minutes < 1 ? 'Under 1 min' : minutes < 60 ? minutes + ' min'
      : minutes < 1440 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
      : Math.floor(minutes / 1440) + 'd ' + Math.floor(minutes % 1440 / 60) + 'h';
  }
  const measurement = (value, unit) => value == null ? 'No sample' : Number(Number(value).toFixed(2)) + unit;
  const outages = Number(row.outages || 0);
  return {
    label, tone, age, lastSeen: row.last_seen_at ? formatIst(row.last_seen_at) : 'Never seen',
    availability: row.availability == null ? 'No observations' : measurement(row.availability, '% available'),
    outages: row.availability == null ? '' : outages + (outages === 1 ? ' outage' : ' outages'),
    alerts: row.total ? row.total + (Number(row.total) === 1 ? ' active alert' : ' active alerts') : 'No active alerts',
    incident: row.total ? row.severity + ' · ' + row.message : 'None',
    monitoring: row.is_monitored ? 'Enabled' : 'Disabled',
    latency: measurement(row.latency, ' ms'),
    loss: row.loss == null ? measurement(row.sampled_loss, '% · latest sample') : measurement(row.loss, '% · 5 min'),
    cpu: measurement(row.cpu, '%'),
    port: row.port_name ? row.port_name + ' · ' + measurement(row.port_usage, '%') : 'No sample'
  };
}

module.exports = { getDeviceHealth, describeHealth };
