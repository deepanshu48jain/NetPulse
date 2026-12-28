'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const mysql = require('mysql2/promise');
const { getDeviceHealth } = require('../src/device-health');

test('inventory clips observed time and weights individual echoes in the five-minute window',
  { skip: !process.env.NETPULSE_DB_TEST }, async () => {
    const db = await mysql.createConnection({
      host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, timezone: 'Z', allowPublicKeyRetrieval: true
    });
    const key = randomBytes(6).toString('hex');
    const address = '2001:db8::' + key.match(/.{4}/g).join(':');
    const now = 1900000000;
    try {
      await db.beginTransaction();
      const [category] = await db.execute('INSERT INTO device_categories (name) VALUES (?)', [key]);
      const [type] = await db.execute('INSERT INTO device_types (category_id, name) VALUES (?, ?)', [category.insertId, key]);
      await db.query('SET timestamp = ?', [now - 26 * 3600]);
      const [device] = await db.execute('INSERT INTO devices (device_type_id,name,ip_address) VALUES (?,?,?)',
        [type.insertId, key, address]);
      const id = device.insertId;
      const read = async () => (await getDeviceHealth(db, [id]))[0].health;
      assert.equal((await read()).label, 'Awaiting first check');
      await db.execute("UPDATE devices SET status = 'down' WHERE id = ?", [id]);
      await db.query('SET timestamp = ?', [now - 12 * 3600]);
      await db.execute("UPDATE devices SET status = 'unknown' WHERE id = ?", [id]);
      await db.query('SET timestamp = ?', [now - 6 * 3600]);
      await db.execute("UPDATE devices SET status = 'up' WHERE id = ?", [id]);
      await db.query('SET timestamp = ?', [now]);
      for (const [age, attempts, replies, latency] of [[301, 2, 0, null], [60, 2, 0, null], [0, 2, 1, 0]]) {
        await db.execute(`INSERT INTO icmp_probe_rounds (device_id, ip_address, observed_at, attempts, replies, latency_ms)
          VALUES (?, ?, UTC_TIMESTAMP(3) - INTERVAL ? SECOND, ?, ?, ?)`, [id, address, age, attempts, replies, latency]);
      }
      const health = await read();
      assert.equal(health.availability, '33.33% available');
      assert.equal(health.outages, '0 outages'); // The outage started before the window.
      assert.equal(health.loss, '75% · 5 min');
      assert.equal(health.latency, '0 ms');
      await db.query('SET timestamp = ?', [now + 301]);
      assert.equal((await read()).loss, 'No sample');
    } finally {
      await db.rollback();
      await db.end();
    }
  });
