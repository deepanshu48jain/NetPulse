'use strict';

const MANAGEABLE_ROLES = new Set(['operator', 'viewer']);

function canManageUsers(user) {
  return user?.role === 'administrator';
}

function validateNewUser(input) {
  const values = {
    username: String(input?.username || '').trim(),
    email: String(input?.email || '').trim().toLowerCase(),
    role: String(input?.role || '').trim(),
    password: String(input?.password || '')
  };

  if (!values.username || !values.email || !values.password || !values.role) {
    return { values, error: 'Enter a username, email address, password, and role.' };
  }

  if (values.username.length > 100) {
    return { values, error: 'The username must be 100 characters or fewer.' };
  }

  if (values.email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    return { values, error: 'Enter a valid email address.' };
  }

  if (values.password.length < 8 || values.password.length > 128) {
    return { values, error: 'The password must contain between 8 and 128 characters.' };
  }

  if (!MANAGEABLE_ROLES.has(values.role)) {
    return { values, error: 'Administrators can add only operator or viewer accounts.' };
  }

  return { values, error: null };
}

module.exports = { MANAGEABLE_ROLES, canManageUsers, validateNewUser };
