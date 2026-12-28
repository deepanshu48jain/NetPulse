'use strict';

const DAY_MS = 86400000;
const IST_OFFSET_MS = 330 * 60000;
const PAGE_SIZE = 50;

function reportWindow(query, now = new Date()) {
  const today = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const from = query.from ?? today.slice(0, 8) + '01';
  const to = query.to ?? today;
  const validDate = value => {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
  };
  if (!validDate(from) || !validDate(to) || from > to || to > today) return null;
  const page = Number(query.page ?? 1);
  if (!Number.isSafeInteger(page * PAGE_SIZE) || page < 1 || !Number.isInteger(page)) return null;
  const istMidnight = date => Date.parse(date + 'T00:00:00Z') - IST_OFFSET_MS;
  const sqlUtc = ms => new Date(ms).toISOString().slice(0, 23).replace('T', ' ');
  const start = sqlUtc(istMidnight(from));
  const end = sqlUtc(Math.min(now.getTime(), istMidnight(to) + DAY_MS));
  return { from, to, today, start, end, page };
}

// Both queries measure the intersection of a recorded period and the report window.
const overlap = 'p.started_at < ? AND (p.ended_at IS NULL OR p.ended_at > ?)';
const elapsed = `TIMESTAMPDIFF(MICROSECOND, GREATEST(p.started_at, CAST(? AS DATETIME(3))),
  LEAST(COALESCE(p.ended_at, CAST(? AS DATETIME(3))), CAST(? AS DATETIME(3)))) DIV 1000`;

async function readDowntime(connection, { start, end, page }) {
  const [devices] = await connection.execute(`
    WITH periods AS (
      SELECT p.device_id, p.state, ${elapsed} AS ms
      FROM device_availability_periods p WHERE ${overlap}
    )
    SELECT d.name, d.ip_address,
      COALESCE(SUM(CASE WHEN p.state = 'offline' THEN p.ms END), 0) AS offline_ms,
      COALESCE(SUM(CASE WHEN p.state IN ('online','offline') THEN p.ms END), 0) AS observed_ms
    FROM devices d LEFT JOIN periods p ON p.device_id = d.id
    GROUP BY d.id, d.name, d.ip_address ORDER BY d.name, d.id`, [start, end, end, end, start]);

  const [outages] = await connection.query(`
    SELECT d.name, d.ip_address, CAST(p.started_at AS CHAR) AS offline_at,
      CAST(p.ended_at AS CHAR) AS ended_at, p.next_state,
      CASE WHEN p.next_state = 'online' THEN CAST(p.ended_at AS CHAR)
           WHEN p.ended_at IS NOT NULL THEN
             (SELECT CAST(MIN(r.started_at) AS CHAR) FROM device_availability_periods r
              WHERE r.device_id = p.device_id AND r.state = 'online' AND r.id > p.id
                AND r.started_at >= p.ended_at)
      END AS back_online_at, ${elapsed} AS offline_ms
    FROM device_availability_periods p JOIN devices d ON d.id = p.device_id
    WHERE p.state = 'offline' AND ${overlap}
    ORDER BY p.started_at DESC, p.id DESC LIMIT ? OFFSET ?`,
    [start, end, end, end, start, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]);
  return { devices, outages: outages.slice(0, PAGE_SIZE), hasNext: outages.length > PAGE_SIZE };
}

function duration(milliseconds) {
  const ms = Number(milliseconds);
  const seconds = ((ms % 60000) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return [Math.floor(ms / 3600000) + 'h', Math.floor(ms / 60000) % 60 + 'm', seconds + 's'].join(' ');
}

module.exports = { reportWindow, readDowntime, duration };
