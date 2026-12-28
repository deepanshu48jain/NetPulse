'use strict';

const { isIP } = require('node:net');
const { createCipheriv, randomBytes } = require('node:crypto');

class DeviceInputError extends Error {}

async function getDeviceCatalog(pool) {
  const [rows] = await pool.query(`
    SELECT CAST(c.id AS CHAR) AS category_id, c.name AS category,
           CAST(t.id AS CHAR) AS type_id, t.name AS type_name
    FROM device_categories c
    LEFT JOIN device_types t ON t.category_id = c.id AND t.is_active = TRUE
    WHERE c.is_active = TRUE ORDER BY c.name, t.name`);
  const categories = new Map();
  for (const row of rows) {
    if (!categories.has(row.category_id)) {
      categories.set(row.category_id, { id: row.category_id, name: row.category, types: [] });
    }
    if (row.type_id) categories.get(row.category_id).types.push({ id: row.type_id, name: row.type_name });
  }
  return [...categories.values()];
}

function readDeviceForm(body) {
  const values = {};
  for (const key of ['name', 'ipAddress', 'categoryId', 'typeId', 'categoryName', 'typeName', 'username', 'location', 'latitude', 'longitude']) {
    values[key] = typeof body?.[key] === 'string' ? body[key].trim() : '';
  }
  values.password = typeof body?.password === 'string' ? body.password : '';
  return values;
}

function validateDevice(values) {
  if (!values.name || values.name.length > 150) throw new DeviceInputError('Enter a device name of up to 150 characters.');
  if (!isIP(values.ipAddress) || values.ipAddress.includes('%')) throw new DeviceInputError('Enter a valid IPv4 or IPv6 address.');
  for (const [id, name, label] of [
    [values.categoryId, values.categoryName, 'category'], [values.typeId, values.typeName, 'device type']
  ]) {
    if (id === 'new') {
      if (!name || name.length > 100) throw new DeviceInputError(`Enter a new ${label} name of up to 100 characters.`);
    } else if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) {
      throw new DeviceInputError(`Choose a ${label}.`);
    }
  }
  if (values.location.length > 255) throw new DeviceInputError('Use up to 255 characters for the location.');
  if (values.username?.length > 255) throw new DeviceInputError('Use up to 255 characters for the device username.');
  if (values.password?.length > 1024) throw new DeviceInputError('Use up to 1024 characters for the device password.');
  if (Boolean(values.latitude) !== Boolean(values.longitude)) throw new DeviceInputError('Enter both coordinates to place the device on the map.');
  for (const [field, limit] of [['latitude', 90], ['longitude', 180]]) {
    const value = values[field];
    if (value && (!/^[+-]?(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(value) || Math.abs(Number(value)) > limit)) {
      throw new DeviceInputError(`Enter a ${field} between -${limit} and ${limit}, with up to six decimal places.`);
    }
  }
}

function encryptDevicePassword(password, key) {
  if (!/^[0-9a-f]{64}$/i.test(key || '')) {
    throw new DeviceInputError('Configure DEVICE_CREDENTIAL_KEY to save a device password.');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

async function createDevice(pool, values, credentialKey = process.env.DEVICE_CREDENTIAL_KEY) {
  validateDevice(values);
  const encryptedPassword = values.password ? encryptDevicePassword(values.password, credentialKey) : null;
  const db = await pool.getConnection();
  let duplicateMessage;
  try {
    await db.beginTransaction();
    let categoryId = values.categoryId;
    if (categoryId === 'new') {
      duplicateMessage = 'That category name is already in use. Choose an active category or enter a different name.';
      const [result] = await db.execute('INSERT INTO device_categories (name) VALUES (?)', [values.categoryName]);
      categoryId = result.insertId;
    } else {
      const [rows] = await db.execute('SELECT id FROM device_categories WHERE id = ? AND is_active = TRUE FOR SHARE', [categoryId]);
      if (!rows.length) throw new DeviceInputError('Choose an active category.');
    }

    let typeId = values.typeId;
    if (typeId === 'new') {
      duplicateMessage = 'That type name is already in use in this category. Choose an active type or enter a different name.';
      const [result] = await db.execute('INSERT INTO device_types (category_id, name) VALUES (?, ?)', [categoryId, values.typeName]);
      typeId = result.insertId;
    } else {
      const [rows] = await db.execute(`SELECT id FROM device_types
        WHERE id = ? AND category_id = ? AND is_active = TRUE FOR SHARE`, [typeId, categoryId]);
      if (!rows.length) throw new DeviceInputError('Choose an active device type in the selected category.');
    }

    duplicateMessage = 'A device with that IP address is already registered.';
    const address = values.ipAddress;
    if (isIP(address) === 6) {
      const [existing] = await db.execute('SELECT id FROM devices WHERE INET6_ATON(ip_address) = INET6_ATON(?) LIMIT 1', [address]);
      if (existing.length) throw new DeviceInputError(duplicateMessage);
    }
    await db.execute(`INSERT INTO devices (device_type_id, name, ip_address, location, latitude, longitude, device_username, device_password_encrypted)
      VALUES (?, ?, INET6_NTOA(INET6_ATON(?)), ?, ?, ?, ?, ?)`,
    [typeId, values.name, address, values.location || null, values.latitude || null, values.longitude || null,
      values.username || null, encryptedPassword]);
    await db.commit();
  } catch (error) {
    await db.rollback();
    if (error.code === 'ER_DUP_ENTRY' && duplicateMessage) throw new DeviceInputError(duplicateMessage);
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { createDevice, DeviceInputError, getDeviceCatalog, readDeviceForm };
