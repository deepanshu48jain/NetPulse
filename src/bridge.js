'use strict';

const base = '1.3.6.1.2.1.17';
const classic = base + '.4.3.1';
const scoped = base + '.7.1.2.2.1';
const portIndex = base + '.1.4.1.2';

function parseForwardingTable(columns, vlanAware, interfaces) {
  const prefix = vlanAware ? scoped : classic;
  const states = new Map(columns.status.map(v => [v.oid.slice(prefix.length + 3), v.value]));
  if (columns.ports.length !== states.size) throw new Error('Incomplete forwarding table.');
  const entries = [];
  for (const v of columns.ports) {
    const index = v.oid.slice(prefix.length + 3);
    const bytes = index.split('.').map(Number);
    const fdbId = vlanAware ? bytes.shift() : -1;
    if (bytes.length !== 6 || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
      throw new Error('Invalid forwarding table index.');
    }
    if (!states.has(index)) throw new Error('Incomplete forwarding table.');
    if (!v.value || states.get(index) !== 3 || (bytes[0] & 1) || bytes.every(b => b === 0)) continue;
    entries.push({ fdbId, mac: Buffer.from(bytes).toString('hex').match(/../g).join(':'),
      bridgePort: v.value, ifIndex: interfaces.get(v.value) || null });
  }
  return entries;
}

async function collectForwardingTable(session, read, walk) {
  const [mapping, ports, status, scopedPorts, scopedStatus] = await Promise.all(
    [portIndex, classic + '.2', classic + '.3', scoped + '.2', scoped + '.3'].map(oid => walk(session, oid, true))
  );
  // An empty walk can mean the agent has no bridge MIB. Verify bridge support
  // before treating the absence of entries as an authoritative empty snapshot.
  if ((ports === null) !== (status === null) || (scopedPorts === null) !== (scopedStatus === null) ||
      (ports === null && scopedPorts === null)) throw new Error('Forwarding tables unavailable.');
  if (!mapping?.length && !ports?.length && !scopedPorts?.length) await read(session, [base + '.1.2.0']);
  const interfaces = new Map((mapping || []).map(v => [Number(v.oid.slice(portIndex.length + 1)), v.value]));
  const perFdb = parseForwardingTable({ ports: scopedPorts || [], status: scopedStatus || [] }, true, interfaces);
  const seen = new Set(perFdb.map(row => row.mac + '/' + row.bridgePort));
  const perBridge = parseForwardingTable({ ports: ports || [], status: status || [] }, false, interfaces);
  return perFdb.concat(perBridge.filter(row => !seen.has(row.mac + '/' + row.bridgePort)));
}

module.exports = { collectForwardingTable, parseForwardingTable };
