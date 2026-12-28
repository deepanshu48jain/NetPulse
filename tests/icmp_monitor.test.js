'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');
const { probe, measureProbe, startIcmpMonitor } = require('../src/icmp-monitor');

function connectionFor(execute) {
  return { execute, async beginTransaction() {}, async commit() {}, async rollback() {}, release() {} };
}

test('round measurements count retry loss and retain zero-millisecond Windows replies', async () => {
  let attempts = 0;
  const result = await measureProbe('192.0.2.1', async () => {
    if (++attempts === 1) throw Object.assign(new Error(), { code: 1, stdout: '1 packets transmitted, 0 received' });
    return { stdout: '64 bytes from 192.0.2.1: seq=0 ttl=64 time=2.375 ms' };
  }, 'linux');
  assert.deepEqual(result, { status: 'up', attempts: 2, replies: 1, latency: 2.375 });
  assert.deepEqual(await measureProbe('::1', async () => ({ stdout: '1 0\r\n' }), 'win32'),
    { status: 'up', attempts: 1, replies: 1, latency: 0 });
});

test('a Linux ping timeout and a local ping failure produce distinct outcomes', async () => {
  const failed = stdout => async () => { throw Object.assign(new Error('ping failed'), { code: 1, stdout }); };
  let attempts = 0;
  const timeout = failed('1 packets transmitted, 0 packets received, 100% packet loss');
  assert.equal(await probe('192.0.2.1', async () => { attempts++; await timeout(); }, 'linux'), 'down');
  assert.equal(attempts, 2);
  attempts = 0;
  assert.equal(await probe('192.0.2.1', async () => { if (++attempts === 1) await timeout(); }, 'linux'), 'up');
  assert.equal(attempts, 2);
  await assert.rejects(probe('192.0.2.1', failed(''), 'linux'), /ping failed/);
  assert.equal(await probe('2001:db8::1', async (command, args) => {
    assert.equal(command, 'ping');
    assert.ok(args.includes('-6'));
  }, 'linux'), 'up');
});

test('Offline requires consecutive failed rounds per device and recovery takes one reply', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const devices = [
    { id: '1', ip_address: '192.0.2.1', status: 'up' },
    { id: '2', ip_address: '192.0.2.2', status: 'unknown' }
  ];
  const writes = [];
  const probes = [];
  let round = 0;
  const observations = [
    ['down', 'down'],
    ['up',   'down'],
    ['down', 'up'],
    ['unknown', 'up'],
    ['down', 'up'],
    ['down', 'up'],
    ['up',   'up']
  ];
  const expectedWrites = [
    [], ['1:up', '2:down'], ['2:up'], ['1:unknown', '2:up'],
    ['2:up'], ['1:down', '2:up'], ['1:up', '2:up']
  ];
  const pool = {
    async query() { return [devices]; },
    async getConnection() { return connectionFor(this.execute); },
    async execute(sql, params) {
      if (sql.includes('INSERT INTO icmp_probe_rounds')) {
        probes.push(params);
        return [{}];
      }
      const [status, , id] = params;
      if (status) writes.push(id + ':' + status);
      return [{ affectedRows: 1 }];
    }
  };
  const stop = startIcmpMonitor(pool, {
    interval: 5000, now: Date.now,
    check: async ip => {
      const status = observations[round][devices.findIndex(device => device.ip_address === ip)];
      return { status, attempts: { up: 1, down: 2, unknown: 0 }[status], replies: Number(status === 'up'), latency: null };
    }
  });
  try {
    for (; round < observations.length; round++) {
      if (round) t.mock.timers.tick(5000);
      await settle();
      assert.deepEqual(writes.splice(0).sort(), expectedWrites[round], 'round ' + (round + 1));
      if (!round) assert.deepEqual(probes.map(p => p.slice(2)), [[2, 0, null], [2, 0, null]]);
    }
    assert.equal(probes.length, 13);
  } finally {
    stop();
  }
});

test('500 devices share bounded slots, and a stalled device cannot delay other repeat checks', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const inventory = Array.from({ length: 500 }, (_, i) => ({
    id: String(i + 1), ip_address: `10.0.${i >> 8}.${i & 255}`, status: 'unknown'
  }));
  const writes = new Map();
  const changes = [];
  const pool = {
    async getConnection() { return connectionFor(this.execute); },
    async query(sql) {
      assert.match(sql, /is_monitored = TRUE AND monitoring_protocol = 'icmp'/);
      return [inventory];
    },
    async execute(sql, params) {
      if (sql.includes('INSERT INTO icmp_probe_rounds')) return [{}];
      assert.match(sql, /IF\(\? = 'up', CURRENT_TIMESTAMP, last_seen_at\)/);
      assert.match(sql, /WHERE id = \? AND ip_address = \? AND is_monitored = TRUE/);
      const [status, , id, address] = params;
      assert.equal(address, inventory[Number(id) - 1].ip_address);
      assert.equal(status, 'up');
      writes.set(id, (writes.get(id) || 0) + 1);
      return [{ affectedRows: 1 }];
    }
  };
  const active = new Set();
  let peak = 0;
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  const stop = startIcmpMonitor(pool, {
    now: Date.now, concurrency: 64, interval: 5000, onObservation: changed => changes.push(changed),
    async check(ip) {
      assert.ok(!active.has(ip));
      active.add(ip);
      peak = Math.max(peak, active.size);
      if (ip === inventory[0].ip_address) await stalled;
      await Promise.resolve();
      active.delete(ip);
      return { status: 'up', attempts: 1, replies: 1, latency: 4 };
    }
  });
  try {
    await settle();
    for (let i = 0; i < 65; i++) {
      t.mock.timers.tick(100);
      await settle();
    }
    assert.equal(peak, 64);
    assert.equal(writes.size, 499);
    assert.ok([...writes.values()].every(count => count === 2));
    assert.equal(changes.filter(Boolean).length, 499);
  } finally {
    stop();
    release();
    await settle();
  }
});
