'use strict';

const { isIP } = require('node:net');
const { collectNeighbors, DiscoveryError } = require('./lldp');
const { discoveryTargets, sessionProfile } = require('./snmp-profiles');

function discoverySources(env = process.env) {
  return [...discoveryTargets(env).keys()];
}

async function discoveryType(db) {
  const category = 'Other or unknown devices';
  await db.execute('INSERT INTO device_categories (name) VALUES (?) ON DUPLICATE KEY UPDATE id = device_categories.id', [category]);
  await db.execute(`INSERT INTO device_types (category_id, name)
    SELECT id, 'Unclassified' FROM device_categories WHERE name = ? AND is_active
    ON DUPLICATE KEY UPDATE id = device_types.id`, [category]);
  const [[type]] = await db.execute(`SELECT CAST(t.id AS CHAR) id FROM device_types t
    JOIN device_categories c ON c.id = t.category_id
    WHERE c.name = ? AND t.name = 'Unclassified' AND c.is_active AND t.is_active`, [category]);
  if (!type) throw new DiscoveryError(`Enable the "${category}" category and its Unclassified device type to enroll new devices.`);
  return type.id;
}

// Each switch owns one replaceable snapshot. A peer can independently report the same link.
async function saveSnapshot(db, seed, snapshot, seeds) {
  let typeId;
  const cachedIds = new Map();
  async function deviceId(addresses, name) {
    if (!addresses.length) return null;
    for (const address of addresses) {
      if (cachedIds.has(address)) return cachedIds.get(address);
      const match = isIP(address) === 6 ? 'INET6_ATON(ip_address) = INET6_ATON(?)' : 'ip_address = ?';
      const [[device]] = await db.execute('SELECT CAST(id AS CHAR) id FROM devices WHERE ' + match + ' ORDER BY id LIMIT 1', [address]);
      if (device) {
        cachedIds.set(address, device.id);
        return device.id;
      }
    }
    const ip = addresses.find(address => seeds.includes(address)) || addresses[0];
    typeId ??= await discoveryType(db);
    await db.execute(`INSERT INTO devices (device_type_id, name, ip_address)
      VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = devices.id`, [typeId, (name || ip).slice(0, 150), ip]);
    const [[device]] = await db.execute('SELECT CAST(id AS CHAR) id FROM devices WHERE ip_address = ? FOR SHARE', [ip]);
    cachedIds.set(ip, device.id);
    return device.id;
  }

  const sourceId = await deviceId([seed], snapshot.name);
  if (snapshot.neighbors) {
    await db.execute(`INSERT INTO lldp_snapshots (source_id, observed_at) VALUES (?, UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE observed_at = UTC_TIMESTAMP(3)`, [sourceId]);
    await db.execute('DELETE FROM lldp_neighbors WHERE source_id = ?', [sourceId]);
  }
  let count = 0;
  let unresolved = 0;
  for (const neighbor of snapshot.neighbors || []) {
    const peerId = await deviceId(neighbor.addresses, neighbor.name);
    if (peerId === sourceId) continue;
    await db.execute(`INSERT INTO lldp_neighbors
      (source_id, local_port_number, remote_index, local_port, peer_id, chassis_id, peer_name, peer_port)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [sourceId, neighbor.portNumber, neighbor.remoteIndex,
      neighbor.localPort, peerId, neighbor.chassis, neighbor.name, neighbor.remotePort]);
    count++;
    if (!peerId) unresolved++;
  }
  if (snapshot.macs) {
    await db.execute(`INSERT INTO mac_snapshots (source_id, observed_at) VALUES (?, UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE observed_at = UTC_TIMESTAMP(3)`, [sourceId]);
    await db.execute('DELETE FROM mac_observations WHERE source_id = ?', [sourceId]);
    for (let offset = 0; offset < snapshot.macs.length; offset += 500) {
      const batch = snapshot.macs.slice(offset, offset + 500).map(row =>
        [sourceId, row.fdbId, row.mac, row.bridgePort, row.ifIndex]);
      await db.query('INSERT INTO mac_observations (source_id, fdb_id, mac, bridge_port, if_index) VALUES ?', [batch]);
    }
  }
  return { sourceId, count, unresolved, lldpAvailable: Boolean(snapshot.neighbors), macCount: snapshot.macs?.length ?? null };
}

async function discover(pool, seed, env = process.env, collect = collectNeighbors) {
  const targets = discoveryTargets(env);
  if (!targets.has(seed)) throw new DiscoveryError('Choose a configured discovery switch.');
  const profile = sessionProfile(targets.get(seed), env.DISCOVERY_COMMUNITY);
  const db = await pool.getConnection();
  let locked = false;
  // Lock before polling so a slower, older read cannot overwrite a newer snapshot.
  const lockName = "SHA2(CONCAT(DATABASE(), '/lldp/', ?), 256)";
  try {
    const [[lock]] = await db.execute('SELECT GET_LOCK(' + lockName + ', 0) acquired', [seed]);
    if (!lock.acquired) throw new DiscoveryError('Discovery is already running for this switch.');
    locked = true;
    const snapshot = await collect(seed, profile);
    await db.beginTransaction();
    try {
      const result = await saveSnapshot(db, seed, snapshot, [...targets.keys()]);
      await db.commit();
      return result;
    } catch (error) {
      await db.rollback();
      throw error;
    }
  } finally {
    try {
      if (locked) await db.execute('SELECT RELEASE_LOCK(' + lockName + ')', [seed]);
    } catch (error) {
      db.destroy();
      throw error;
    } finally {
      db.release();
    }
  }
}

function discoverySummary(result) {
  const lldp = result.lldpAvailable ? result.count + ' LLDP observations (' + result.unresolved + ' without management IP)' : 'LLDP unavailable; previous snapshot retained';
  const mac = result.macCount === null ? 'MAC table unavailable; previous snapshot retained' : result.macCount + ' learned MAC entries';
  return lldp + ' / ' + mac;
}

module.exports = { discoverySummary, discoverySources, discover, DiscoveryError };
