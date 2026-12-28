'use strict';

const snmp = require('net-snmp');
const { collectForwardingTable } = require('./bridge');
const { DiscoveryError } = require('./snmp-profiles');

const base = '1.0.8802.1.1.2.1';
const changed = base + '.2.1.0';
const localPorts = base + '.3.7.1';
const remoteSystems = base + '.4.1.1';
const managementAddresses = base + '.4.2.1.3';
const systemName = '1.3.6.1.2.1.1.5.0';

function label(value) {
  if (value == null) return '';
  const bytes = Buffer.from(value);
  const text = bytes.toString('utf8').trim();
  return (/[\u0000-\u001f\u007f\ufffd]/u.test(text) ? bytes.toString('hex') : text).slice(0, 255);
}

function portLabel(value, subtype) {
  if (subtype === 3 && value?.length === 6) return Buffer.from(value).toString('hex').match(/../g).join(':');
  return label(value);
}

function managementIp(suffix) {
  const [family, length, ...bytes] = suffix;
  if (length !== bytes.length || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  if (family === 1 && length === 4 && bytes[0] > 0 && bytes[0] < 224 && bytes[0] !== 127
      && !(bytes[0] === 169 && bytes[1] === 254)) return bytes.join('.');
  // Global unicast and unique-local IPv6 addresses can identify inventory across switches.
  if (family === 2 && length === 16 && ((bytes[0] & 0xe0) === 0x20 || (bytes[0] & 0xfe) === 0xfc)) {
    const groups = Buffer.from(bytes).toString('hex').match(/.{4}/g);
    return new URL('http://[' + groups.join(':') + ']').hostname.slice(1, -1);
  }
  return null;
}

function parseNeighbors(ports, remotes, management) {
  const local = new Map();
  for (const { oid, value } of ports) {
    const [column, index] = oid.slice(localPorts.length + 1).split('.');
    if (!local.has(index)) local.set(index, {});
    local.get(index)[column] = value;
  }
  const rows = new Map();
  for (const { oid, value } of remotes) {
    const [column, ...index] = oid.slice(remoteSystems.length + 1).split('.');
    if (index.length !== 3) throw new DiscoveryError('Invalid LLDP neighbor index.');
    const key = index.join('.');
    if (!rows.has(key)) rows.set(key, { addresses: new Set() });
    rows.get(key)[column] = value;
  }
  for (const { oid } of management) {
    const index = oid.slice(managementAddresses.length + 1).split('.');
    const key = index.slice(0, 3).join('.');
    const ip = managementIp(index.slice(3).map(Number));
    if (ip) rows.get(key)?.addresses.add(ip);
  }
  return Array.from(rows, ([key, row]) => {
    if (!Number.isInteger(row[4]) || !row[5]?.length || !Number.isInteger(row[6]) || !row[7]?.length) {
      throw new DiscoveryError('Incomplete LLDP neighbor entry.');
    }
    const [, port, remoteIndex] = key.split('.');
    const localPort = local.get(port);
    const chassisHex = Buffer.from(row[5]).toString('hex');
    return {
      portNumber: Number(port), remoteIndex: Number(remoteIndex),
      localPort: portLabel(localPort?.[3], localPort?.[2]) || 'Port ' + port,
      chassis: String(row[4]) + '/' + chassisHex,
      name: label(row[9]), remotePort: portLabel(row[7], row[6]),
      addresses: [...row.addresses].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')) || a.localeCompare(b))
    };
  });
}

function read(session, oids) {
  return new Promise((resolve, reject) => session.get(oids, (error, vars) => {
    if (error || vars.some(snmp.isVarbindError)) return reject(new DiscoveryError('Could not read the switch identity and LLDP change counter. Check SNMP access and LLDP support.'));
    resolve(vars.map(v => v.value));
  }));
}

function walk(session, oid, optional = false) {
  return new Promise((resolve, reject) => {
    const rows = [];
    session.subtree(oid, 16, batch => {
      if (optional && !rows.length && batch.length && batch.every(v => v.oid === oid &&
        [snmp.ObjectType.NoSuchObject, snmp.ObjectType.NoSuchInstance].includes(v.type))) {
        resolve(null);
        return true;
      }
      if (rows.length + batch.length > 32768 || batch.some(snmp.isVarbindError)) {
        reject(new DiscoveryError('The SNMP table exceeded the collection limit or returned an invalid entry.'));
        return true;
      }
      rows.push(...batch);
      return false;
    }, error => error ? reject(new DiscoveryError('The switch did not complete the table read. Check SNMP connectivity.')) : resolve(rows));
  });
}

async function collectNeighbors(address, profile, port = 161) {
  // Existing callers can still supply a v2c community and optional port.
  if (typeof profile === 'string') profile = { version: 'v2c', community: profile, port };
  const options = { transport: address.includes(':') ? 'udp6' : 'udp4', port: profile.port, retries: 1, timeout: 1500 };
  const session = profile.version === 'v3'
    ? snmp.createV3Session(address, profile.user, { ...options, context: profile.context })
    : snmp.createSession(address, profile.community, { ...options, version: profile.version === 'v1' ? snmp.Version1 : snmp.Version2c });
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DiscoveryError('LLDP collection timed out.')), 20000);
      session.once('error', () => reject(new DiscoveryError('Could not reach the SNMP agent.')));
    });
    async function snapshot() {
      const [before] = await read(session, [changed]);
      const [ports, remotes, management] = await Promise.all(
        [localPorts, remoteSystems, managementAddresses].map(oid => walk(session, oid))
      );
      const [after] = await read(session, [changed]);
      if (before !== after) throw new DiscoveryError('The LLDP table changed during collection. Retry discovery.');
      return parseNeighbors(ports, remotes, management);
    }
    const bounded = task => Promise.race([task, deadline]);
    const [identity, lldp, bridge] = await Promise.allSettled([
      bounded(read(session, [systemName])), bounded(snapshot()), bounded(collectForwardingTable(session, read, walk))
    ]);
    if (lldp.status === 'rejected' && bridge.status === 'rejected') {
      throw new DiscoveryError('Could not read LLDP or forwarding tables. Check SNMP access, table support and connectivity.');
    }
    return { name: identity.status === 'fulfilled' ? label(identity.value[0]) : '',
      neighbors: lldp.status === 'fulfilled' ? lldp.value : null,
      macs: bridge.status === 'fulfilled' ? bridge.value : null };
  } finally {
    clearTimeout(timer);
    session.close();
  }
}

module.exports = { collectNeighbors, DiscoveryError, parseNeighbors };
