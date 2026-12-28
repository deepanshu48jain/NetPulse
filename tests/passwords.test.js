'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { hashPassword, verifyPassword } = require('../src/passwords');

test('each valid database password hash authenticates only its own password', async () => {
  const firstHash = await hashPassword('first unique password');
  const secondHash = await hashPassword('second unique password');

  assert.notEqual(firstHash, secondHash);
  assert.equal(await verifyPassword('first unique password', firstHash), true);
  assert.equal(await verifyPassword('second unique password', secondHash), true);
  assert.equal(await verifyPassword('first unique password', secondHash), false);
  assert.equal(await verifyPassword('incorrect password', firstHash), false);
});

test('malformed or unsupported database password hashes are rejected', async () => {
  assert.equal(await verifyPassword('password', ''), false);
  assert.equal(await verifyPassword('password', 'plain-text-password'), false);
  assert.equal(await verifyPassword('password', 'bcrypt$salt$key'), false);
  assert.equal(await verifyPassword('password', 'scrypt$salt$not-hex'), false);
});

test('existing bcrypt database hashes authenticate correctly', async () => {
  const hash = await bcrypt.hash('existing account password', 10);

  assert.equal(await verifyPassword('existing account password', hash), true);
  assert.equal(await verifyPassword('incorrect password', hash), false);
});
