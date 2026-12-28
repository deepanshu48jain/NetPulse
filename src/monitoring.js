'use strict';

const { getTopology } = require('./network-topology');
const { getDeviceHealth } = require('./device-health');

const PAGE_SIZE = 50;
const activeAlerts = "a.status IN ('open', 'acknowledged')";
const deviceColumns = `CAST(d.id AS CHAR) AS id, d.name, d.ip_address, d.vendor, d.model, d.status,
  d.location, CONVERT_TZ(d.last_seen_at, @@session.time_zone, '+00:00') AS last_seen_at, d.is_monitored`;
const alertColumns = `a.message, a.severity, a.status,
  CONVERT_TZ(a.triggered_at, @@session.time_zone, '+00:00') AS triggered_at, d.name AS device,
  i.name AS interface_name FROM alerts a JOIN devices d ON d.id = a.device_id
  LEFT JOIN interfaces i ON i.id = a.interface_id`;

async function rows(pool, sql, args = []) {
  const [result] = await pool.query(sql, args);
  return result;
}

async function getIncidentSummary(pool) {
  const [summary] = await rows(pool, `SELECT COUNT(CASE WHEN ${activeAlerts} THEN 1 END) AS total,
        COUNT(CASE WHEN ${activeAlerts} AND a.severity = 'critical' THEN 1 END) AS critical,
        AVG(CASE WHEN a.acknowledged_at >= a.triggered_at
          THEN TIMESTAMPDIFF(SECOND, a.triggered_at, a.acknowledged_at) END) AS response_seconds
      FROM alerts a`);
  return summary;
}

function getPriorityAlerts(pool) {
  return rows(pool, `SELECT ${alertColumns} WHERE ${activeAlerts}
      ORDER BY a.severity DESC, a.triggered_at DESC, a.id DESC LIMIT 8`);
}

async function getAnalytics(pool) {
  const [inventory, readings, devices] = await Promise.all([
    rows(pool, `SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'up' THEN 1 END) AS online
      FROM devices WHERE is_monitored = TRUE`),
    rows(pool, `WITH ranked AS (
        SELECT m.metric_name, m.metric_value,
          ROW_NUMBER() OVER (PARTITION BY m.device_id, m.metric_name ORDER BY m.recorded_at DESC, m.id DESC) AS position
        FROM metric_samples m JOIN devices d ON d.id = m.device_id
        WHERE d.is_monitored = TRUE AND m.interface_id IS NULL AND
          ((m.metric_name = 'latency' AND m.unit = 'ms') OR
           (m.metric_name = 'availability' AND m.unit IN ('percent', '%')))
      ) SELECT metric_name, metric_value FROM ranked WHERE position = 1`),
    rows(pool, `SELECT ${deviceColumns},
        (SELECT metric_value FROM metric_samples m WHERE m.device_id = d.id AND m.interface_id IS NULL
         AND m.metric_name = 'latency' AND m.unit = 'ms' ORDER BY m.recorded_at DESC, m.id DESC LIMIT 1) AS latency,
        (SELECT metric_value FROM metric_samples m WHERE m.device_id = d.id AND m.interface_id IS NULL
         AND m.metric_name = 'cpu_usage' AND m.unit IN ('percent', '%') ORDER BY m.recorded_at DESC, m.id DESC LIMIT 1) AS utilization
      FROM devices d WHERE d.is_monitored = TRUE ORDER BY d.last_seen_at DESC, d.id LIMIT 10`)
  ]);
  const values = name => readings.filter(row => row.metric_name === name).map(row => Number(row.metric_value));
  const latency = values('latency').sort((a, b) => a - b);
  const midpoint = Math.floor(latency.length / 2);
  const median = latency.length ? (latency[midpoint] + latency[Math.floor((latency.length - 1) / 2)]) / 2 : null;
  const availability = values('availability');
  return {
    inventory: inventory[0], devices,
    latency: median,
    availability: availability.length ? availability.reduce((sum, value) => sum + value, 0) / availability.length : null
  };
}

const collections = {
  performance: `SELECT d.name AS device, i.name AS interface_name, m.metric_name, m.metric_value, m.unit,
    CONVERT_TZ(m.recorded_at, @@session.time_zone, '+00:00') AS recorded_at
    FROM metric_samples m JOIN devices d ON d.id = m.device_id LEFT JOIN interfaces i ON i.id = m.interface_id
    ORDER BY m.recorded_at DESC, m.id DESC`,
  alerts: `SELECT ${alertColumns} ORDER BY a.triggered_at DESC, a.id DESC`
};

const inventoryStatuses = {
  Online: "d.is_monitored AND d.status = 'up'",
  Offline: "d.is_monitored AND d.status = 'down'",
  Degraded: "d.is_monitored AND d.status = 'warning'",
  'Unknown / awaiting check': "d.is_monitored AND d.status = 'unknown'",
  Unmonitored: 'NOT d.is_monitored'
};

async function getCollection(pool, section, pageNumber, query = {}) {
  const page = Number(pageNumber || 1);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(page * PAGE_SIZE)) return null;
  let sql = collections[section];
  let inventory;
  const args = [];
  if (section === 'devices') {
    const search = typeof query.q === 'string' ? query.q.trim().slice(0, 150) : '';
    const type = typeof query.type === 'string' ? query.type : '';
    const status = Object.hasOwn(inventoryStatuses, query.status) ? query.status : '';
    const conditions = [];
    if (search) {
      conditions.push('(LOCATE(?, d.name) > 0 OR LOCATE(?, d.ip_address) > 0)');
      args.push(search, search);
    }
    if (type) { conditions.push('d.device_type_id = ?'); args.push(type); }
    if (status) conditions.push(inventoryStatuses[status]);
    sql = 'SELECT CAST(d.id AS CHAR) AS id FROM devices d'
      + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') + ' ORDER BY d.name, d.id';
    const types = await rows(pool, `SELECT DISTINCT CAST(t.id AS CHAR) AS id, t.name, c.name AS category
      FROM device_types t JOIN devices d ON d.device_type_id = t.id
      JOIN device_categories c ON c.id = t.category_id ORDER BY t.name, c.name`);
    inventory = { search, type, status, types, statuses: Object.keys(inventoryStatuses) };
  }
  const records = await rows(pool, sql + ' LIMIT ? OFFSET ?', [...args, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]);
  if (page > 1 && !records.length) return null;
  const visible = records.slice(0, PAGE_SIZE);
  return { records: section === 'devices' ? await getDeviceHealth(pool, visible.map(row => row.id)) : visible,
    inventory, page, hasNext: records.length > PAGE_SIZE };
}

module.exports = { getAnalytics, getIncidentSummary, getPriorityAlerts, getTopology, getCollection };
