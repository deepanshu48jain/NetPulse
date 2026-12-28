'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const mysql = require('mysql2/promise');
const { reportWindow, readDowntime, duration } = require('../src/downtime');
const { formatIst } = require('../src/time');

test('IST report dates are inclusive and the current day ends at report time', () => {
  const now = new Date('2028-03-01T12:34:56.789Z');
  assert.equal(reportWindow({}, now).end, '2028-03-01 12:34:56.789');
  assert.equal(reportWindow({ from: '2028-02-29', to: '2028-02-29' }, now).end, '2028-02-29 18:30:00.000');
  const midnight = reportWindow({}, new Date('2027-12-31T18:30:00Z'));
  assert.equal(midnight.from, '2028-01-01');
  assert.equal(midnight.today, midnight.from);
  assert.equal(midnight.start, '2027-12-31 18:30:00.000');
  assert.equal(midnight.end, midnight.start);
  assert.match(formatIst('2027-12-31 18:30:05.123'), /1 Jan 2028.*00:00:05 IST/);
  for (const query of [{ from: '2028-02-30' }, { to: '2028-03-02' }, { page: '0' }, { from: '2028-03-01', to: '2028-02-29' }]) {
    assert.equal(reportWindow(query, now), null);
  }
  assert.equal(duration(90061001), '25h 1m 1.001s');
  assert.equal(duration(0), '0h 0m 0s');
});

test('MySQL tracks transitions and clips outage durations to covered time', { skip: !process.env.NETPULSE_DB_TEST }, async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, allowPublicKeyRetrieval: true
  });
  const key = randomBytes(6).toString('hex');
  const name = 'availability-test-' + key;
  const ip = '2001:db8::' + key.match(/.{4}/g).join(':');
  const at = async time => db.query('SET timestamp = ?', [Date.parse(time + '+05:30') / 1000]);
  try {
    await db.beginTransaction();
    const [category] = await db.execute('INSERT INTO device_categories (name) VALUES (?)', [name]);
    const [type] = await db.execute('INSERT INTO device_types (name, category_id) VALUES (?, ?)', [name, category.insertId]);
    await at('2028-02-29T23:50:00');
    const [device] = await db.execute(
      "INSERT INTO devices (device_type_id, name, ip_address, status) VALUES (?, ?, ?, 'down')",
      [type.insertId, name, ip]
    );
    async function status(time, state) {
      await at('2028-03-01T' + time);
      await db.execute('UPDATE devices SET status = ? WHERE id = ?', [state, device.insertId]);
    }
    await status('00:05:00', 'down');
    await status('00:10:00', 'up');
    await status('00:20:00', 'down');
    await status('00:25:00', 'unknown');
    await status('00:27:00', 'warning');
    await status('00:30:00', 'up');
    await at('2028-03-01T00:35:00');
    await db.execute('UPDATE devices SET is_monitored = 0 WHERE id = ?', [device.insertId]);
    await status('00:36:00', 'down');
    await at('2028-03-01T00:40:00');
    await db.execute('UPDATE devices SET is_monitored = 1 WHERE id = ?', [device.insertId]);
    const range = reportWindow({}, new Date('2028-03-01T00:45:00+05:30'));
    const report = await readDowntime(db, range);
    const summary = report.devices.find(d => d.ip_address === ip);
    assert.equal(Number(summary.offline_ms), 20 * 60000);
    assert.equal(Number(summary.observed_ms), 35 * 60000);
    const outages = report.outages.filter(o => o.ip_address === ip);
    assert.equal(outages.length, 3);
    assert.equal(outages[0].ended_at, null);
    assert.match(formatIst(outages[1].ended_at), /00:25:00 IST/);
    assert.match(formatIst(outages[1].back_online_at), /00:30:00 IST/);
    assert.match(formatIst(outages[2].back_online_at), /00:10:00 IST/);
    assert.match(formatIst(outages[2].offline_at), /29 Feb 2028.*23:50:00 IST/);
  } finally {
    await db.rollback();
    await db.end();
  }
});
