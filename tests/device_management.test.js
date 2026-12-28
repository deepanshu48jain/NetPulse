'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDecipheriv, randomBytes } = require('node:crypto');
const path = require('node:path');
const ejs = require('ejs');
const { createDevice, readDeviceForm } = require('../src/device-management');

const device = { name: 'Core switch', ipAddress: '192.0.2.10', categoryId: '1', typeId: '2' };

test('registration accepts each optional credential independently and encrypts passwords exactly as entered', async () => {
  const key = randomBytes(32);
  const password = '  test passphrase 🔑  ';
  for (const credentials of [{}, { username: '', password: '' }, { username: 'monitor' }, { password }, { username: 'monitor', password }]) {
    let stored;
    const db = {
      async beginTransaction() {}, async commit() {}, release() {},
      async execute(sql, args) {
        if (sql.includes('INSERT INTO devices')) stored = args.slice(-2);
        return [[{ id: 1 }]];
      }
    };
    await createDevice({ getConnection: async () => db }, readDeviceForm({ ...device, ...credentials }),
      credentials.password ? key.toString('hex') : '');
    const [username, encrypted] = stored;
    assert.equal(username, credentials.username || null);
    if (credentials.password) {
      const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      assert.equal(Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(), password);
    } else {
      assert.equal(encrypted, null);
    }
  }
});

test('a password requires a configured encryption key before database writes', async () => {
  await assert.rejects(createDevice(null, readDeviceForm({ ...device, password: 'test' }), ''), /DEVICE_CREDENTIAL_KEY/);
});

test('the device form keeps the optional username and renders an empty, optional password field', async () => {
  const html = await ejs.renderFile(path.join(__dirname, '../views/new-device.ejs'), {
    user: { username: 'admin', role: 'administrator' }, csrfToken: 'test', feedback: {},
    categories: [], values: { username: 'monitor', password: 'do-not-echo-this' }
  });
  const [username] = html.match(/<input id="device-username"[^>]*>/);
  const [password] = html.match(/<input id="device-password"[^>]*>/);
  assert.match(username, /value="monitor"/);
  assert.match(password, /type="password"/);
  assert.doesNotMatch(username + password, /\brequired\b/);
  assert.doesNotMatch(html, /do-not-echo-this/);
});

test('registration requires a category and type before writing', async () => {
  for (const [input, message] of [
    [{ categoryId: '' }, /Choose a category/],
    [{ categoryId: ['1', '2'] }, /Choose a category/],
    [{ categoryId: 'new', categoryName: '  ' }, /new category name/],
    [{ typeId: '' }, /Choose a device type/],
    [{ typeId: 'new', typeName: '' }, /new device type name/]
  ]) {
    await assert.rejects(createDevice(null, readDeviceForm({ ...device, ...input })), message);
  }
});

test('a type outside the selected active category cannot register a device', async () => {
  const calls = [];
  const db = {
    async beginTransaction() {},
    async execute(sql, args) {
      calls.push(sql);
      if (sql.includes('FROM device_categories')) return [[{ id: 1 }]];
      assert.match(sql, /FROM device_types\s+WHERE id = \? AND category_id = \? AND is_active = TRUE/);
      assert.deepEqual(args, ['2', '1']);
      return [[]];
    },
    async rollback() { calls.push('rollback'); },
    release() { calls.push('release'); }
  };
  await assert.rejects(createDevice({ getConnection: async () => db }, readDeviceForm(device)), /type in the selected category/);
  assert.deepEqual(calls.slice(2), ['rollback', 'release']);
});
