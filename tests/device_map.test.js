'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getDeviceMap } = require('../src/device-map');

test('GIS groups valid coordinate pairs and counts incomplete and out-of-range pairs per location', async () => {
  const rows = [
    ['Gate', '28.613900', '77.209000'], [' Gate ', 28.6139, 77.209], ['Gate', '-90', '180'],
    ['Gate', '', 40], ['Gate', 91, 0], ['Depot', 0, null], ['Depot', -4, -181],
    [null, 11.6234, 92.7265], ['Gate', 0, 0], ['Gate', 27.7172, 85.3240]
  ].map(([location, latitude, longitude]) => ({ location, latitude, longitude, category: 'Camera' }));
  const pool = { query: async () => [structuredClone(rows)] };
  const all = await getDeviceMap(pool);
  assert.deepEqual(all.locations, ['Depot', 'Gate']);
  assert.equal(all.mapped, 6);
  assert.equal(all.missing, 4);
  assert.ok(all.sites.some(site => site.latitude === 27.7172 && site.longitude === 85.324));
  assert.equal(all.sites.length, 5);
  assert.equal(all.sites[0].devices.length, 2);
  assert.equal(all.sites[0].devices[0].icon, 'cctv');
  const depot = await getDeviceMap(pool, 'Depot');
  assert.equal(depot.missing, 2);
  assert.deepEqual(depot.sites, []);
});
