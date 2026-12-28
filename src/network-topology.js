'use strict';

const { deviceIcon } = require('./device-map');

class LinkInputError extends Error {}

function deviceId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
}

async function saveManualLink(pool, form) {
  if (!deviceId(form.upstream) || !deviceId(form.endpoint) || form.upstream === form.endpoint) {
    throw new LinkInputError('Choose two different monitored devices.');
  }
  const ports = [form.upstreamPort, form.endpointPort];
  if (ports.some(p => typeof p !== 'string' || [...p.trim()].length > 100 || /[\x00-\x1f]/.test(p))) {
    throw new LinkInputError('Enter port names of up to 100 characters.');
  }
  const lowerFirst = BigInt(form.upstream) < BigInt(form.endpoint);
  const [low, high] = lowerFirst ? [form.upstream, form.endpoint] : [form.endpoint, form.upstream];
  const [lowPort, highPort] = (lowerFirst ? ports : ports.reverse()).map(p => p.trim());
  try {
    const [result] = await pool.execute(`INSERT INTO manual_links
      (lower_device, higher_device, lower_port, higher_port, upstream_is_lower, recorded_at)
      SELECT a.id, b.id, ?, ?, ?, UTC_TIMESTAMP(3) FROM devices a JOIN devices b
      ON b.id = ? AND b.is_monitored WHERE a.id = ? AND a.is_monitored`,
    [lowPort, highPort, lowerFirst, high, low]);
    if (!result.affectedRows) throw new LinkInputError('Choose two monitored devices still in inventory.');
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new LinkInputError('This connection already exists.');
    throw error;
  }
}

const inventorySql = `SELECT CAST(d.id AS CHAR) id, d.name, d.ip_address, d.status, c.name category, t.name device_type,
  s.observed_at, m.observed_at mac_observed_at FROM devices d
  JOIN device_types t ON t.id=d.device_type_id JOIN device_categories c ON c.id=t.category_id
  LEFT JOIN lldp_snapshots s ON s.source_id=d.id LEFT JOIN mac_snapshots m ON m.source_id=d.id
  WHERE d.is_monitored ORDER BY s.observed_at DESC, d.name, d.id`;

const lldpSql = `SELECT CAST(n.source_id AS CHAR) source_id, CAST(n.peer_id AS CHAR) peer_id,
  n.local_port, n.peer_port, n.chassis_id, n.peer_name, s.observed_at
  FROM lldp_neighbors n JOIN lldp_snapshots s USING (source_id)`;

const manualSql = `SELECT CAST(id AS CHAR) manual_id,
  CAST(IF(upstream_is_lower, lower_device, higher_device) AS CHAR) source_id,
  CAST(IF(upstream_is_lower, higher_device, lower_device) AS CHAR) peer_id,
  IF(upstream_is_lower, lower_port, higher_port) local_port,
  IF(upstream_is_lower, higher_port, lower_port) peer_port, recorded_at observed_at FROM manual_links`;

const macOwners = `owners AS (
  SELECT LOWER(REPLACE(mac_address, '-', ':')) mac, MIN(device_id) device_id
  FROM interfaces WHERE mac_address IS NOT NULL GROUP BY LOWER(REPLACE(mac_address, '-', ':'))
  HAVING COUNT(DISTINCT device_id) = 1
)`;
const macSql = `WITH ${macOwners} SELECT CAST(m.source_id AS CHAR) source_id, CAST(o.device_id AS CHAR) peer_id, m.mac,
  m.fdb_id, COALESCE(i.name, CONCAT('Bridge port ', m.bridge_port)) local_port, s.observed_at
  FROM mac_observations m JOIN mac_snapshots s USING (source_id)
  LEFT JOIN interfaces i ON i.device_id=m.source_id AND i.interface_index=m.if_index
  LEFT JOIN owners o ON o.mac=m.mac ORDER BY m.source_id, m.bridge_port, m.mac`;

// Each connected component has its own hub, with one ring per hop.
function layoutGraph(nodes, edges) {
  const adjacent = new Map(nodes.map(n => [n.id, new Set()]));
  for (const e of edges) {
    adjacent.get(e.from).add(e.to);
    adjacent.get(e.to).add(e.from);
  }
  const seen = new Set();
  const children = new Map();
  const components = [];
  const roots = [...nodes].sort((a, b) => adjacent.get(b.id).size - adjacent.get(a.id).size || a.name.localeCompare(b.name));
  for (const root of roots) {
    if (seen.has(root.id)) continue;
    const levels = [[root.id]];
    seen.add(root.id);
    for (let level = 0; level < levels.length; level++) {
      for (const id of levels[level]) {
        for (const next of [...adjacent.get(id)].sort()) {
          if (seen.has(next)) continue;
          seen.add(next);
          if (!children.has(id)) children.set(id, []);
          children.get(id).push(next);
          (levels[level + 1] ||= []).push(next);
        }
      }
    }
    components.push(levels);
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  let left = 0, top = 0, rowHeight = 0, width = 0;
  const wrap = Math.max(880, Math.sqrt(nodes.length) * 150);
  for (const levels of components) {
    // Keep each branch in its own angular sector as it fans out from the hub.
    const leaves = new Map();
    for (let depth = levels.length - 1; depth >= 0; depth--) {
      for (const id of levels[depth]) {
        leaves.set(id, children.get(id)?.reduce((sum, child) => sum + leaves.get(child), 0) || 1);
      }
    }
    const root = levels[0][0];
    const radians = 2 * Math.PI / leaves.get(root);
    const start = new Map([[root, -(leaves.get(children.get(root)?.[0]) || 1) / 2]]);
    const group = [];
    let radius = 0, minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const level of levels) {
      // Allow enough space between neighbors on the ring for both label lines.
      const angles = level.map(id => (start.get(id) + leaves.get(id) / 2) * radians);
      if (group.length) radius += 136;
      if (level.length > 1) {
        let gap = 2 * Math.PI + angles[0] - angles.at(-1);
        for (let i = 1; i < angles.length; i++) gap = Math.min(gap, angles[i] - angles[i - 1]);
        radius = Math.max(radius, 68 / Math.sin(gap / 2));
      }
      level.forEach((id, index) => {
        let cursor = start.get(id);
        for (const child of children.get(id) || []) {
          start.set(child, cursor);
          cursor += leaves.get(child);
        }
        const angle = angles[index];
        const node = byId.get(id);
        node.x = Math.round(1.7 * radius * Math.cos(angle));
        node.y = Math.round(radius * Math.sin(angle));
        minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x);
        minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y);
        group.push(node);
      });
    }
    const w = maxX - minX + 190, h = maxY - minY + 105;
    if (left && left + w > wrap) { top += rowHeight + 30; left = 0; rowHeight = 0; }
    for (const node of group) {
      node.x += left - minX + 95;
      node.y += top - minY + 40;
    }
    left += w + 22;
    width = Math.max(width, left);
    rowHeight = Math.max(h, rowHeight);
  }
  return { nodes, edges, width: width || 200, height: top + rowHeight || 100 };
}

async function getTopology(pool, focus) {
  const db = await pool.getConnection();
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [devices] = await db.query(inventorySql);
    const selected = devices.find(d => d.id === focus) || devices[0];
    const nodes = new Map(devices.map(d => [d.id, { id: d.id, name: d.name, category: d.category, status: d.status,
      icon: deviceIcon(d.device_type) || deviceIcon(d.category) || 'layers' }]));
    const edges = new Map(), neighbors = new Map(), observations = [], macs = [];
    const inventory = new Map(devices.map(d => [d.id, d]));
    for (const [kind, sql] of [['Manual', manualSql], ['LLDP', lldpSql], ['MAC', macSql]]) {
      const [records] = await db.query(sql);
      for (const o of records) {
        const source = inventory.get(o.source_id), peer = inventory.get(o.peer_id);
        if (!source || (o.peer_id && !peer) || o.peer_id === source.id) continue;
        const focused = selected.id === source.id || selected.id === o.peer_id;
        o.source_name = source.name;
        o.peer_name = peer?.name || o.peer_name || o.chassis_id || o.mac;
        o.kind = kind;
        if (kind === 'MAC' && focused) macs.push(o);
        if (!peer && kind === 'MAC') continue;
        const peerKey = peer?.id || 'chassis/' + o.chassis_id;
        if (!nodes.has(peerKey)) nodes.set(peerKey, { id: peerKey, name: o.peer_name, category: null, status: 'unknown' });
        const key = [source.id, peerKey].sort().join('|');
        // Manual > LLDP > learned path for the map. Port rows retain every source.
        if (!edges.has(key)) edges.set(key, { from: source.id, to: peerKey, kind });
        if (focused) {
          observations.push(o);
          const outgoing = selected.id === source.id;
          neighbors.set(outgoing ? peerKey : source.id, outgoing ? { id: peer?.id, name: o.peer_name } : source);
        }
      }
    }
    const [interfaces] = selected ? await db.execute('SELECT name, oper_status FROM interfaces WHERE device_id=? AND is_monitored ORDER BY interface_index', [selected.id]) : [[]];
    await db.commit();
    return { devices, selected, observations, interfaces, macs, neighbors: [...neighbors.values()],
      graph: layoutGraph([...nodes.values()], [...edges.values()]) };
  } catch (error) {
    await db.rollback();
    throw error;
  } finally { db.release(); }
}

module.exports = { macOwners, deviceId, saveManualLink, LinkInputError, getTopology, layoutGraph };
