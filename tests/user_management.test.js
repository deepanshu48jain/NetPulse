'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { canManageUsers, validateNewUser } = require('../src/user-management');

test('only administrators can manage users', () => {
  assert.equal(canManageUsers({ role: 'administrator' }), true);
  assert.equal(canManageUsers({ role: 'operator' }), false);
  assert.equal(canManageUsers({ role: 'viewer' }), false);
  assert.equal(canManageUsers(null), false);
});

test('new accounts are limited to operator and viewer roles', () => {
  const base = {
    username: 'new-user',
    email: 'NEW-USER@example.com',
    password: 'temporary-password'
  };

  assert.equal(validateNewUser({ ...base, role: 'operator' }).error, null);
  assert.equal(validateNewUser({ ...base, role: 'viewer' }).error, null);
  assert.match(validateNewUser({ ...base, role: 'administrator' }).error, /only operator or viewer/i);
});

test('new account input is normalized and validated', () => {
  const result = validateNewUser({
    username: '  new-user  ',
    email: ' NEW-USER@EXAMPLE.COM ',
    password: 'temporary-password',
    role: 'viewer'
  });

  assert.equal(result.error, null);
  assert.equal(result.values.username, 'new-user');
  assert.equal(result.values.email, 'new-user@example.com');
  assert.match(validateNewUser({ ...result.values, password: 'short' }).error, /between 8 and 128/);
  assert.match(validateNewUser({ ...result.values, email: 'not-an-email' }).error, /valid email/);
});
