'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const bcrypt = require('bcryptjs');

const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
  if (typeof password !== 'string' || !password) {
    throw new TypeError('Password must be a non-empty string.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  const normalizedHash = String(storedHash);
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(normalizedHash)) {
    return bcrypt.compare(password, normalizedHash);
  }

  const [algorithm, salt, encodedKey] = normalizedHash.split('$');
  if (algorithm !== 'scrypt' || !salt || !/^[a-f\d]{128}$/i.test(encodedKey || '')) {
    return false;
  }

  const derivedKey = await scrypt(password, salt, 64);
  const savedKey = Buffer.from(encodedKey, 'hex');
  return crypto.timingSafeEqual(savedKey, derivedKey);
}

module.exports = { hashPassword, verifyPassword };
