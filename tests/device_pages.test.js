'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const mysql = require('mysql2/promise');
const { getDevicePage } = require('../src/device-pages');
const { getCollection } = require('../src/monitoring');

test('device views keep same-name devices separate and preserve missing and zero measurements',
  { skip: !process.env.NETPULSE_DB_TEST }, async () => {
    const db = await mysql.createConnection({
      host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, timezone: 'Z', allowPublicKeyRetrieval: true
    });
    const name = 'pages-' + randomBytes(5).toString('hex');
    const ips = [1, 2].map(() => '2001:db8::' + randomBytes(6).toString('hex').match(/.{4}/g).join(':'));
    try {
      await db.beginTransaction();
      const [category] = await db.execute('INSERT INTO device_categories (name) VALUES (?)', [name]);
      const [type] = await db.execute('INSERT INTO device_types (category_id, name) VALUES (?, ?)', [category.insertId, name]);
      const ids = [];
      for (const ip of ips) {
        const [d] = await db.execute("INSERT INTO devices (device_type_id,name,ip_address,status) VALUES (?,?,?,'up')", [type.insertId,name,ip]);
        ids.push(String(d.insertId));
      }
      const [id, other] = ids;
      const read = (tab, query = {}) => getDevicePage(db, id, tab, query);
      await db.execute(`INSERT INTO icmp_probe_rounds (device_id,ip_address,observed_at,attempts,replies,latency_ms)
        VALUES (?,?,UTC_TIMESTAMP(3) - INTERVAL 2 SECOND,2,1,0),(?,?,UTC_TIMESTAMP(3) - INTERVAL 1 SECOND,1,1,12),
        (?,?,UTC_TIMESTAMP(3),1,1,900)`, [id,ips[0],id,ips[0],other,ips[1]]);
      await db.execute(`INSERT INTO metric_samples(device_id,metric_name,metric_value,unit)
        VALUES (?,'latency',25,'ms'),(?,'latency',777,'seconds'),(?,'latency',888,'ms'),(?,'memory_usage',0,'%')`, [id,id,other,id]);
      await db.execute(`INSERT INTO alerts(device_id,alert_type,message) VALUES (?,'test','Only first'),(?,'test','Only second')`, [id,other]);
      const overview = await read('overview');
      assert.deepEqual(overview.alerts.map(a => a.message), ['Only first']);
      assert.equal(Number(overview.device.memory), 0);
      assert.equal(overview.device.hostname, null);
      const { performance } = await read('performance', { range: 'live' });
      assert.equal(performance.average, 6);
      assert.equal(performance.averageLoss, 100 / 3);
      assert.deepEqual(performance.distribution.map(b => b.count), [1,1,0,0,0]);
      const external = (await read('performance', { range: 'day' })).performance;
      assert.equal(external.average, 25);
      assert.equal(external.averageLoss, null);
      assert.equal((await read('diagnostics')).rounds.length, 2);
      const { history } = await read('history', { kind: 'Alerts' });
      assert.deepEqual(history.events.map(e => e.detail), ['Only first']);
      assert.equal(await read('history', { page: 2 }), null);
      assert.deepEqual((await getCollection(db,'devices',1,{ q:ips[0], type:String(type.insertId), status:'Online' })).records.map(r => r.id), [id]);
    } finally {
      await db.rollback();
      await db.end();
    }
  });
