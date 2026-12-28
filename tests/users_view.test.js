'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { formatIst } = require('../src/time');

const viewsDirectory = path.join(__dirname, '..', 'views');

test('user details renders database account fields without sensitive credentials', async () => {
  const html = await ejs.renderFile(path.join(viewsDirectory, 'users.ejs'), {
    user: { username: 'operator', role: 'operator' },
    formatIst,
    csrfToken: 'test-csrf-token',
    feedback: {},
    users: [{
      id: 7,
      username: 'network-admin',
      email: 'network-admin@example.com',
      password_hash: 'must-not-be-rendered',
      role: 'administrator',
      is_active: 1,
      created_at: new Date('2026-11-01T09:30:00Z'),
      updated_at: new Date('2026-11-15T12:00:00Z')
    }]
  });

  assert.match(html, /User details/);
  assert.match(html, /network-admin@example\.com/);
  assert.match(html, /15:00:00 IST/);
  assert.match(html, /administrator/);
  assert.doesNotMatch(html, /must-not-be-rendered/);
  assert.doesNotMatch(html, /href="\/users\/new"/);
  assert.doesNotMatch(html, /\/delete"|>Actions</);
});

test('administrator can add and remove operators and viewers but not administrators', async () => {
  const html = await ejs.renderFile(path.join(viewsDirectory, 'users.ejs'), {
    user: { username: 'network-admin', role: 'administrator' },
    formatIst,
    csrfToken: 'test-csrf-token',
    feedback: {},
    users: [
      {
        id: 1,
        username: 'network-admin',
        email: 'network-admin@example.com',
        role: 'administrator',
        is_active: 1,
        created_at: new Date('2026-11-01T09:30:00Z'),
        updated_at: new Date('2026-11-15T12:00:00Z')
      },
      {
        id: 2,
        username: 'night-operator',
        email: 'night-operator@example.com',
        role: 'operator',
        is_active: 1,
        created_at: new Date('2026-11-02T09:30:00Z'),
        updated_at: new Date('2026-11-16T12:00:00Z')
      },
      {
        id: 3,
        username: 'auditor',
        email: 'auditor@example.com',
        role: 'viewer',
        is_active: 1,
        created_at: new Date('2026-11-03T09:30:00Z'),
        updated_at: new Date('2026-11-17T12:00:00Z')
      }
    ]
  });

  assert.match(html, /href="\/users\/new">Add new user</);
  assert.doesNotMatch(html, /name="password"/);
  assert.match(html, /action="\/users\/2\/delete"/);
  assert.match(html, /action="\/users\/3\/delete"/);
  assert.doesNotMatch(html, /action="\/users\/1\/delete"/);
  assert.match(html, /Protected/);
});

test('new user page renders the account form and validation feedback', async () => {
  const html = await ejs.renderFile(path.join(viewsDirectory, 'new-user.ejs'), {
    user: { username: 'network-admin', role: 'administrator' },
    csrfToken: 'test-csrf-token',
    feedback: { error: 'Choose another username.', formValues: { username: 'operator1' } }
  });

  assert.match(html, /action="\/users" method="post"/);
  assert.match(html, /role="alert">Choose another username/);
  assert.match(html, /value="operator1"/);
  assert.match(html, /type="password"/);
  assert.match(html, /<option value="operator"/);
  assert.match(html, /<option value="viewer"/);
  assert.doesNotMatch(html, /<option value="administrator"/);
});

test('dashboard renders the GIS map on entry and includes user details navigation', async () => {
  const html = await ejs.renderFile(path.join(viewsDirectory, 'dashboard.ejs'), {
    view: 'gis',
    data: { sites: [], locations: [], location: '', mapped: 0, missing: 0, total: 0 },
    incidents: { total: 0, critical: 0 },
    user: { username: 'operator', role: 'operator' },
    csrfToken: 'test-csrf-token'
  });

  assert.match(html, /href="\/users"/);
  assert.match(html, />User details</);
  assert.match(html, /<h1>Dashboard<\/h1>/);
  assert.match(html, /id="device-map"/);
  assert.match(html, /src="\/dashboard-refresh\.js\?v=live-1"/);
  assert.doesNotMatch(html, /Refresh now|Auto-refresh every|Last refreshed/i);
  assert.doesNotMatch(html, /<h2>(Priority alerts|Device health|Core topology)<\/h2>/);
  assert.match(html, /src="\/assets\/leaflet\/leaflet.js"/);
});
