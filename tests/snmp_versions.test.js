'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const snmp = require('net-snmp');
const { discover, discoverySources } = require('../src/discovery');
const { sessionProfile } = require('../src/snmp-profiles');
const { collectNeighbors } = require('../src/lldp');

test('profiles add switches, override legacy seeds and keep credentials out of source listings', async () => {
  const env = {
    DISCOVERY_SEEDS: '192.0.2.1,2001:db8::1', DISCOVERY_COMMUNITY: 'shared-fixture',
    DISCOVERY_SNMP_PROFILES: JSON.stringify({
      '2001:0db8::1': { version: 'v1', community: 'site-fixture', port: 1161 },
      '192.0.2.2': { version: 'v3', username: 'monitor', level: 'noAuthNoPriv', context: 'site' }
    })
  };
  assert.deepEqual(discoverySources(env), ['192.0.2.1', '2001:db8::1', '192.0.2.2']);
  const db = { execute: async () => [[{ acquired: 1 }]], release() {} };
  const pool = { getConnection: async () => db };
  const seen = [];
  for (const seed of discoverySources(env)) {
    await assert.rejects(discover(pool, seed, env, async (address, profile) => {
      seen.push([address, profile]);
      throw new Error('end fixture read');
    }), /end fixture read/);
  }
  assert.deepEqual(seen, [
    ['192.0.2.1', { version: 'v2c', community: 'shared-fixture', port: 161 }],
    ['2001:db8::1', { version: 'v1', community: 'site-fixture', port: 1161 }],
    ['192.0.2.2', { version: 'v3', port: 161, context: 'site', user: { name: 'monitor', level: snmp.SecurityLevel.noAuthNoPriv } }]
  ]);
});

test('malformed profiles fail without echoing secrets or falling back to v2c', async () => {
  assert.throws(() => discoverySources({ DISCOVERY_SNMP_PROFILES: 'bad-secret-json' }),
    error => error.message.includes('JSON') && !error.message.includes('bad-secret'));
  const v3 = { version: 'v3', username: 'monitor', level: 'authPriv', authProtocol: 'sha256', authKey: 'fixture-auth', privProtocol: 'aes', privKey: 'fixture-priv' };
  for (const profile of [null, { version: 'auto' }, { version: 'v2c', port: 0 }, { ...v3, authKey: '' },
    { ...v3, privProtocol: 'none' }, { ...v3, level: 'noAuthNoPriv' }, { ...v3, privKey: 'short' }]) {
    await assert.rejects(discover(null, '192.0.2.1', {
      DISCOVERY_COMMUNITY: 'shared-fixture', DISCOVERY_SNMP_PROFILES: JSON.stringify({ '192.0.2.1': profile })
    }), { name: 'Error', message: /profile|SNMP/i });
  }
});

test('LLDP reads use the configured SNMP wire version, walk operation and v3 protection', async t => {
  // String zero asks the agent to bind an ephemeral UDP port (numeric zero defaults to 161).
  const agent = snmp.createAgent({ address: '127.0.0.1', port: '0' }, error => { if (error) throw error; });
  const socket = Object.values(agent.listener.sockets)[0];
  await once(socket, 'listening');
  t.after(() => new Promise(resolve => agent.close(resolve)));
  const authorizer = agent.getAuthorizer();
  const mib = agent.getMib();
  const base = '1.0.8802.1.1.2.1';
  for (const [name, oid, scalarType, value] of [
    ['sysName', '1.3.6.1.2.1.1.5', snmp.ObjectType.OctetString, 'Fixture switch'],
    ['lastChange', base + '.2.1', snmp.ObjectType.TimeTicks, 42],
    // Scalar instances ending in .0 also encode the final octet of this test MAC.
    ['bridgePort', '1.3.6.1.2.1.17.4.3.1.2.2.0.0.0.0', snmp.ObjectType.Integer, 7],
    ['bridgeStatus', '1.3.6.1.2.1.17.4.3.1.3.2.0.0.0.0', snmp.ObjectType.Integer, 3]
  ]) {
    agent.registerProvider({ name, oid, type: snmp.MibProviderType.Scalar, scalarType, maxAccess: snmp.MaxAccess['read-only'] });
    mib.setScalarValue(name, value);
  }
  const columns = ['TimeTicks', 'Integer', 'Integer', 'Integer', 'OctetString', 'Integer', 'OctetString'];
  const tableColumns = columns.map((type, i) => ({
    name: 'remote' + (i + 1), number: i + 1, type: snmp.ObjectType[type], maxAccess: snmp.MaxAccess['read-only']
  }));
  agent.registerProvider({ name: 'neighbors', oid: base + '.4.1.1', type: snmp.MibProviderType.Table, tableColumns,
    tableIndex: tableColumns.slice(0, 3).map(column => ({ columnName: column.name })) });
  mib.addTableRow('neighbors', [42, 7, 1, 7, 'neighbor', 5, 'eth0']);
  const requests = t.mock.method(agent, 'request');
  const auth = { authProtocol: 'sha256', authKey: 'fixture-auth-key' };
  const priv = { privProtocol: 'aes', privKey: 'fixture-priv-key' };
  for (const config of [
    { version: 'v1', community: 'fixture-v1' }, { version: 'v2c', community: 'fixture-v2c' },
    { version: 'v3', username: 'reader', level: 'noAuthNoPriv' },
    { version: 'v3', username: 'authenticated', level: 'authNoPriv', ...auth },
    { version: 'v3', username: 'encrypted', level: 'authPriv', ...auth, ...priv }
  ]) {
    await t.test(config.level || config.version, async () => {
      requests.mock.resetCalls();
      const profile = sessionProfile({ ...config, port: socket.address().port });
      if (profile.user) authorizer.addUser(profile.user);
      else authorizer.addCommunity(profile.community);
      const snapshot = await collectNeighbors('127.0.0.1', profile);
      assert.deepEqual(snapshot.macs, [{ fdbId: -1, mac: '02:00:00:00:00:00', bridgePort: 7, ifIndex: null }]);
      assert.equal(snapshot.name, 'Fixture switch');
      assert.equal(snapshot.neighbors.length, 1);
      assert.equal(snapshot.neighbors[0].remotePort, 'eth0');
      const messages = requests.mock.calls.map(call => call.arguments[1]);
      const version = { v1: snmp.Version1, v2c: snmp.Version2c, v3: snmp.Version3 }[config.version];
      const walk = config.version === 'v1' ? snmp.PduType.GetNextRequest : snmp.PduType.GetBulkRequest;
      assert.ok(messages.some(m => m.pdu.type === walk));
      for (const m of messages) {
        assert.equal(m.version, version);
        assert.equal(Boolean(m.hasAuthentication()), ['authNoPriv', 'authPriv'].includes(config.level));
        assert.equal(Boolean(m.hasPrivacy()), config.level === 'authPriv');
      }
    });
  }
});
