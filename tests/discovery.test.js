'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNeighbors } = require('../src/lldp');
const { discover, discoverySources } = require('../src/discovery');

const remote = '1.0.8802.1.1.2.1.4.1.1.';
const local = '1.0.8802.1.1.2.1.3.7.1.';
const management = '1.0.8802.1.1.2.1.4.2.1.3.';

test('join LLDP by time mark, local port and remote index; decode the address index length', () => {
  const ports = [{ oid: local + '3.8', value: Buffer.from('Gi0/8') }];
  const remotes = [];
  for (const key of ['10.8.1', '10.8.2']) {
    for (const [column, value] of [[4, 4], [5, Buffer.from(key)], [6, 5], [7, Buffer.from('eth0')]]) {
      remotes.push({ oid: remote + column + '.' + key, value });
    }
  }
  const managementRows = ['10.8.2.1.4.192.0.2.12', '10.8.1.1.4.169.254.1.1',
    '10.8.1.1.3.192.0.2.1', '10.8.2.2.16.32.1.13.184.0.0.0.0.0.0.0.0.0.0.0.1']
    .map(suffix => ({ oid: management + suffix, value: 2 }));
  const [anonymous, peer] = parseNeighbors(ports, remotes, managementRows);
  assert.deepEqual(anonymous.addresses, []);
  assert.deepEqual(peer.addresses, ['192.0.2.12', '2001:db8::1']);
  assert.equal(peer.remoteIndex, 2);
  assert.equal(peer.localPort, 'Gi0/8');
  assert.equal(peer.remotePort, 'eth0');
  assert.throws(() => parseNeighbors([], remotes.filter(r => !r.oid.startsWith(remote + '7.')), []), /Incomplete/);
});

test('only configured management addresses are eligible for polling', async () => {
  const env = { DISCOVERY_SEEDS: ' 192.0.2.1,192.0.2.1,2001:0db8::1 ' };
  assert.deepEqual(discoverySources(env), ['192.0.2.1', '2001:db8::1']);
  assert.throws(() => discoverySources({ DISCOVERY_SEEDS: '192.0.2.1/24' }), /IP addresses/);
  await assert.rejects(discover(null, '192.0.2.3', env), /configured/);
  await assert.rejects(discover(null, '192.0.2.1', env), /DISCOVERY_COMMUNITY/);
});

test('a failed LLDP read releases the source lock without replacing observations', async () => {
  const queries = [];
  const db = {
    execute: async sql => { queries.push(sql); return [[{ acquired: 1 }]]; },
    release: () => queries.push('released')
  };
  await assert.rejects(discover({ getConnection: async () => db }, '192.0.2.1',
    { DISCOVERY_SEEDS: '192.0.2.1', DISCOVERY_COMMUNITY: 'fixture' },
    async () => { throw new Error('incomplete read'); }), /incomplete read/);
  assert.equal(queries.length, 3);
  assert.match(queries[0], /GET_LOCK/);
  assert.match(queries[1], /RELEASE_LOCK/);
  assert.equal(queries[2], 'released');
});
