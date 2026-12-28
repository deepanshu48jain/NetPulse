'use strict';

const categoryIcons = [
  [/smartphone|mobile phone|handset/i, 'smartphone'],
  [/laptop|notebook/i, 'laptop'],
  [/camera|cctv|ipcam/i, 'cctv'],
  [/firewall|fire.wall|fortigate/i, 'shield-check'],
  [/storage|\b(nas|san|dvr|nvr)\b/i, 'hard-drive'],
  [/ups\b|power|battery|uninterruptible/i, 'zap'],
  [/weather|meteorolog/i, 'cloud-sun'],
  [/barrier|bollard|boom/i, 'construction'],
  [/joystick|ptz.*ctrl/i, 'joystick'],
  [/display|monitor|video.?wall|workstation|computer/i, 'monitor'],
  [/server|controller|compute/i, 'server'],
  [/wireless|access point|radio|radar|lidar/i, 'radio'],
  [/switch|router|network/i, 'network'],
  [/indicator|sign|panel/i, 'lightbulb']
];

function deviceIcon(category) {
  return categoryIcons.find(([pattern]) => pattern.test(category))?.[1];
}

function coordinate(value, limit) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

async function getDeviceMap(pool, requestedLocation) {
  const [devices] = await pool.query(`SELECT d.name, d.ip_address, d.status, d.location,
      d.latitude, d.longitude, t.name AS device_type, c.name AS category
    FROM devices d
    JOIN device_types t ON t.id = d.device_type_id
    JOIN device_categories c ON c.id = t.category_id
    ORDER BY FIELD(d.status, 'down', 'warning', 'unknown', 'up'), d.name, d.id`);
  const locations = new Set();
  const sites = new Map();
  for (const device of devices) {
    device.location = device.location?.trim() || '';
    if (device.location) locations.add(device.location);
  }
  const location = locations.has(requestedLocation) ? requestedLocation : '';
  let mapped = 0;
  let missing = 0;
  for (const device of devices) {
    if (location && device.location !== location) continue;
    const latitude = coordinate(device.latitude, 90);
    const longitude = coordinate(device.longitude, 180);
    if (latitude === null || longitude === null) {
      missing++;
      continue;
    }
    const key = latitude + ',' + longitude;
    if (!sites.has(key)) sites.set(key, { latitude, longitude, devices: [] });
    device.icon = deviceIcon(device.category) || 'map-pin';
    sites.get(key).devices.push(device);
    mapped++;
  }
  return { locations: [...locations].sort((a, b) => a.localeCompare(b)), location,
    sites: [...sites.values()], mapped, missing, total: devices.length };
}

module.exports = { getDeviceMap, deviceIcon };
