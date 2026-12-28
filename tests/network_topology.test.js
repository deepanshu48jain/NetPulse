'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseForwardingTable } = require('../src/bridge');
const { correlate } = require('../src/related-alarms');
const { saveManualLink, layoutGraph } = require('../src/network-topology');

test('learned unicast addresses keep their forwarding database and mapped interface', () => {
  const prefix = '1.3.6.1.2.1.17.7.1.2.2.1.';
  const indices = ['42.2.0.0.0.0.1', '42.1.0.0.0.0.2', '42.2.0.0.0.0.3'];
  const ports = indices.map(i => ({ oid: prefix + '2.' + i, value: 7 }));
  const status = indices.map((i, n) => ({ oid: prefix + '3.' + i, value: n === 2 ? 4 : 3 }));
  const interfaces = new Map([[7, 7001]]);
  assert.deepEqual(parseForwardingTable({ ports, status }, true, interfaces),
    [{ fdbId: 42, mac: '02:00:00:00:00:01', bridgePort: 7, ifIndex: 7001 }]);
  assert.throws(() => parseForwardingTable({ ports, status: [] }, true, interfaces), /Incomplete/);
});

test('correlation follows explicit upstream links and excludes ambiguous parents, cycles and older outages', () => {
  const events = ['core','access','camera','ambiguous','other','old','cycleA','cycleB'].map((id, i) =>
    ({ id: String(i), device_id: id, triggered_at: new Date(id === 'old' ? 0 : 2000000) }));
  const deps = [['core','access'], ['access','camera'], ['core','ambiguous'], ['other','ambiguous'], ['core','old'],
    ['cycleA','cycleB'], ['cycleB','cycleA']].map(([root, endpoint]) => ({ root, endpoint, kind: 'Manual' }));
  deps.push({ root: 'other', endpoint: 'camera', kind: 'LLDP' });
  const [group, ...extra] = correlate(events, deps);
  assert.deepEqual(extra, []);
  assert.equal(group.upstream.device_id, 'core');
  assert.deepEqual(group.affected.map(e => e.device_id), ['access','camera']);
});

test('manual links normalize reversed endpoints and preserve upstream direction and port pairing', async () => {
  const calls = [];
  const db = { execute: async (sql, params) => { calls.push(params); return [{ affectedRows: 1 }]; } };
  const input = { upstream: '12', endpoint: '2', upstreamPort: 'Port 8', endpointPort: ' eth0 ' };
  await saveManualLink(db, input);
  assert.deepEqual(calls, [['eth0','Port 8',false,'12','2']]);
  await assert.rejects(saveManualLink(db, { ...input, endpoint: '12' }), /different/);
  await assert.rejects(saveManualLink(db, { ...input, endpoint: '18446744073709551616' }), /different/);
});

test('network layout includes separate components and isolated inventory devices', () => {
  const nodes = ['1','2','3','4'].map(id => ({ id, name: id }));
  const graph = layoutGraph(nodes, [{ from: '1', to: '2' }, { from: '2', to: '3' }]);
  assert.equal(new Set(graph.nodes.map(n => n.x + ',' + n.y)).size, 4);
  assert.ok(nodes.every(n => n.x >= 0 && n.x < graph.width && n.y < graph.height));
});

test('a hub fans out in stable branches even when link records arrive in a different order', () => {
  const nodes = ['hub', 'a', 'b', 'c', 'd', 'leaf'].map(id => ({ id, name: id }));
  const edges = ['a', 'b', 'c', 'd'].map(to => ({ from: 'hub', to }));
  edges.push({ from: 'c', to: 'leaf' });
  const graph = layoutGraph(structuredClone(nodes), edges);
  const [hub, a, b, c, d, leaf] = graph.nodes;
  assert.ok(a.x > hub.x && b.y > hub.y && c.x < hub.x && d.y < hub.y);
  assert.ok(leaf.x < c.x);
  assert.equal(leaf.y, c.y);
  assert.deepEqual(layoutGraph(nodes, edges.reverse()).nodes, graph.nodes);
});
