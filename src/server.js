'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const { database, pool, requiredEnvironmentVariable } = require('./database');
const { discoverySummary, discoverySources, discover, DiscoveryError } = require('./discovery');
const { hashPassword, verifyPassword } = require('./passwords');
const { canManageUsers, validateNewUser } = require('./user-management');
const { getAnalytics, getIncidentSummary, getPriorityAlerts, getTopology, getCollection } = require('./monitoring');
const { startIcmpMonitor } = require('./icmp-monitor');
const { getDeviceHealth } = require('./device-health');
const { getDevicePage } = require('./device-pages');
const { deviceIcon } = require('./device-map');
const { createStatusEvents } = require('./status-events');
const { saveManualLink, LinkInputError, deviceId } = require('./network-topology');
const { getRelatedAlarms, startNotifications } = require('./related-alarms');
const { getDeviceMap } = require('./device-map');
const { createDevice, DeviceInputError, getDeviceCatalog, readDeviceForm } = require('./device-management');
const { reportWindow, readDowntime, duration } = require('./downtime');
const { formatIst } = require('./time');

const app = express();
const statusEvents = createStatusEvents();
let icmpMonitor;
app.locals.formatIst = formatIst;
app.locals.duration = duration;
app.locals.deviceIcon = deviceIcon;
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const secureCookies = process.env.COOKIE_SECURE === 'true';

class MySQLSessionStore extends session.Store {
  get(sessionId, callback) {
    pool.execute('SELECT data FROM user_sessions WHERE session_id = ? AND expires > ?', [sessionId, Date.now()])
      .then(([rows]) => callback(null, rows[0] ? JSON.parse(rows[0].data) : null))
      .catch(callback);
  }

  set(sessionId, sessionData, callback = () => {}) {
    const expires = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 8 * 60 * 60 * 1000;
    pool.execute(
      `INSERT INTO user_sessions (session_id, expires, data) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)`,
      [sessionId, expires, JSON.stringify(sessionData)]
    ).then(() => callback()).catch(callback);
  }

  destroy(sessionId, callback = () => {}) {
    pool.execute('DELETE FROM user_sessions WHERE session_id = ?', [sessionId])
      .then(() => callback())
      .catch(callback);
  }

  touch(sessionId, sessionData, callback = () => {}) {
    const expires = sessionData.cookie?.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 8 * 60 * 60 * 1000;
    pool.execute('UPDATE user_sessions SET expires = ? WHERE session_id = ?', [expires, sessionId])
      .then(() => callback())
      .catch(callback);
  }
}

const sessionStore = new MySQLSessionStore();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');
if (isProduction) app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      "script-src": ["'self'"],
      "style-src": ["'self'"],
      "img-src": ["'self'", 'data:', 'https://tile.openstreetmap.org']
    }
  }
}));
app.use(express.urlencoded({ extended: false }));
app.use('/assets/leaflet', express.static(path.dirname(require.resolve('leaflet'))));
app.use(express.static(path.join(__dirname, '..', 'public'), {
  maxAge: isProduction ? '1d' : 0
}));
app.use(session({
  name: 'netpulse.sid',
  secret: requiredEnvironmentVariable('SESSION_SECRET'),
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function newCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

function csrfIsValid(sessionToken, submittedToken) {
  if (!sessionToken || !submittedToken) return false;
  const expected = Buffer.from(sessionToken);
  const actual = Buffer.from(submittedToken);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function requireAuthentication(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  const [rows] = await pool.execute(
    'SELECT id, username, email, role FROM users WHERE id = ? AND is_active = TRUE',
    [req.session.user.id]
  );
  if (!rows.length) {
    return req.session.destroy((error) => error ? next(error) : res.redirect('/login'));
  }
  req.session.user = rows[0];
  next();
}

function requireAdministrator(req, res, next) {
  if (!canManageUsers(req.session.user)) {
    return res.status(403).render('error', {
      status: 403,
      message: 'This action requires an administrator account.'
    });
  }
  next();
}

function redirectIfAuthenticated(req, res, next) {
  if (req.session.user) return res.redirect('/dashboard');
  next();
}

function redirectToLoginWithError(req, res, next, error) {
  req.session.csrfToken = newCsrfToken();
  req.session.loginFeedback = {
    error,
    identifier: String(req.body?.identifier || '').trim()
  };
  req.session.save((saveError) => {
    if (saveError) return next(saveError);
    res.redirect(303, '/login');
  });
}

function redirectToUsersWithFeedback(req, res, next, feedback, destination = '/users') {
  if (destination === '/users/new') req.session.newUserFeedback = feedback;
  else req.session.usersFeedback = feedback;
  req.session.save((saveError) => {
    if (saveError) return next(saveError);
    res.redirect(303, destination);
  });
}

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

app.get('/', (req, res) => {
  res.redirect(req.session.user ? '/dashboard' : '/login');
});

app.get('/login', redirectIfAuthenticated, (req, res, next) => {
  const feedback = req.session.loginFeedback || {};
  delete req.session.loginFeedback;
  req.session.csrfToken = newCsrfToken();
  req.session.save((saveError) => {
    if (saveError) return next(saveError);
    res.render('login', {
      csrfToken: req.session.csrfToken,
      identifier: feedback.identifier || '',
      error: feedback.error || null
    });
  });
});

app.post('/login', redirectIfAuthenticated, async (req, res, next) => {
  const identifier = String(req.body.identifier || '').trim();
  const password = String(req.body.password || '');

  if (!csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return redirectToLoginWithError(
      req,
      res,
      next,
      'This sign-in request expired. Refresh the page and try again.'
    );
  }

  if (!identifier || !password) {
    return redirectToLoginWithError(
      req,
      res,
      next,
      'Enter your username or email address and password.'
    );
  }

  try {
    const [rows] = await pool.execute(
      `SELECT id, username, email, password_hash, role, is_active
       FROM users
       WHERE username = ? OR email = ?
       LIMIT 1`,
      [identifier, identifier]
    );
    const user = rows[0];
    const validPassword = user ? await verifyPassword(password, user.password_hash) : false;

    if (!user || !user.is_active || !validPassword) {
      return redirectToLoginWithError(
        req,
        res,
        next,
        'The username, email address, or password is incorrect.'
      );
    }

    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.user = {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role
      };
      req.session.csrfToken = newCsrfToken();
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        res.redirect('/dashboard');
      });
    });
  } catch (error) {
    next(error);
  }
});

const dashboardViews = new Map([
  ['gis', getDeviceMap],
  ['analytics', getAnalytics],
  ['topology', getTopology],
  ['operations', getPriorityAlerts]
]);

app.get('/dashboard', requireAuthentication, async (req, res) => {
  const view = dashboardViews.has(req.query.view) ? req.query.view : 'gis';
  const [data, incidents, groups] = await Promise.all([
    dashboardViews.get(view)(pool, view === 'topology' ? req.query.device : req.query.location), getIncidentSummary(pool),
    view === 'topology' ? getRelatedAlarms(pool) : []
  ]);
  let seeds = [];
  let feedback;
  if (view === 'topology') {
    feedback = req.session.discoveryFeedback;
    delete req.session.discoveryFeedback;
  }
  if (view === 'topology' && canManageUsers(req.session.user)) {
    try {
      seeds = discoverySources();
    } catch (error) {
      if (!(error instanceof DiscoveryError)) throw error;
      feedback = { error: error.message };
    }
  }
  res.render('dashboard', {
    view, data, incidents, seeds, feedback, groups,
    user: req.session.user,
    csrfToken: req.session.csrfToken
  });
});

app.post('/topology/discover', requireAuthentication, requireAdministrator, async (req, res) => {
  if (typeof req.body?.csrfToken !== 'string' || !csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return res.status(403).render('error', { status: 403, message: 'Reopen Network Topology and try again.' });
  }
  let destination = '/dashboard?view=topology';
  try {
    const result = await discover(pool, req.body.seed);
    req.session.discoveryFeedback = {
      success: `Discovery completed for ${req.body.seed} with ${discoverySummary(result)}.`
    };
    destination += '&device=' + result.sourceId;
  } catch (error) {
    if (!(error instanceof DiscoveryError)) throw error;
    req.session.discoveryFeedback = { error: error.message };
  }
  res.redirect(303, destination);
});

app.post(['/topology/links', '/topology/links/:id/remove'], requireAuthentication, async (req, res) => {
  if (!['administrator', 'operator'].includes(req.session.user.role)) {
    return res.status(403).render('error', { status: 403, message: 'Manual links require an operator or administrator account.' });
  }
  if (typeof req.body?.csrfToken !== 'string' || !csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return res.status(403).render('error', { status: 403, message: 'Reopen Network Topology and try again.' });
  }
  try {
    if (req.params.id !== undefined) {
      if (!deviceId(req.params.id)) throw new LinkInputError('Invalid manual link.');
      const [result] = await pool.execute('DELETE FROM manual_links WHERE id=?', [req.params.id]);
      if (!result.affectedRows) throw new LinkInputError('This link was already removed.');
    } else await saveManualLink(pool, req.body);
    req.session.discoveryFeedback = { success: req.params.id ? 'Manual link removed.' : 'Manual link saved.' };
  } catch (error) {
    if (!(error instanceof LinkInputError)) throw error;
    req.session.discoveryFeedback = { error: error.message };
  }
  const focus = req.body.focus || req.body.upstream;
  res.redirect(303, '/dashboard?view=topology' + (deviceId(focus) ? '&device=' + focus : ''));
});

app.get('/monitoring/events', requireAuthentication, statusEvents.connect);

app.get('/devices/status', requireAuthentication, async (req, res) => {
  const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
  if (!ids.length || ids.length > 50 || !ids.every(id => /^[1-9]\d{0,19}$/.test(id))) {
    return res.sendStatus(400);
  }
  const rows = await getDeviceHealth(pool, ids);
  res.set('Cache-Control', 'private, no-store').json(rows.map(row => ({
    id: row.id, status: row.status, ...row.health
  })));
});

for (const section of ['devices', 'performance', 'alerts']) {
  app.get('/' + section, requireAuthentication, async (req, res) => {
    const result = await getCollection(pool, section, req.query.page, req.query);
    if (!result) return res.status(404).render('error', { status: 404, message: 'This page of results could not be found.' });
    const feedback = section === 'devices' ? req.session.deviceFeedback : null;
    if (feedback) delete req.session.deviceFeedback;
    const groups = section === 'alerts' && result.page === 1 ? await getRelatedAlarms(pool) : [];
    res.render('monitoring', { section, groups, ...result, expandedDevice: req.query.device,
      user: req.session.user, csrfToken: req.session.csrfToken, feedback });
  });
}

async function renderDeviceForm(req, res, values = {}, error = null) {
  const categories = await getDeviceCatalog(pool);
  res.status(error ? 422 : 200).render('new-device', {
    categories, values, feedback: { error }, user: req.session.user, csrfToken: req.session.csrfToken
  });
}

app.get('/devices/new', requireAuthentication, requireAdministrator, (req, res) => renderDeviceForm(req, res));

app.post('/devices', requireAuthentication, requireAdministrator, async (req, res) => {
  if (typeof req.body?.csrfToken !== 'string' || !csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return res.status(403).render('error', { status: 403, message: 'Reopen the Add device form and try again.' });
  }
  const values = readDeviceForm(req.body);
  try {
    await createDevice(pool, values);
  } catch (error) {
    if (error instanceof DeviceInputError) {
      const { password, ...formValues } = values;
      const message = password ? error.message + ' Re-enter the password to include it.' : error.message;
      return renderDeviceForm(req, res, formValues, message);
    }
    throw error;
  }
  req.session.deviceFeedback = { success: `${values.name} was added to the inventory.` };
  res.redirect(303, '/devices');
});

const deviceTabs = ['overview', 'performance', 'diagnostics', 'history'];
for (const tab of deviceTabs) {
  const path = '/devices/:id' + (tab === 'overview' ? '' : '/' + tab);
  app.get(path, requireAuthentication, async (req, res) => {
    const id = req.params.id;
    const model = deviceId(id) && await getDevicePage(pool, id, tab, req.query);
    if (!model) return res.status(404).render('error', { status: 404, message: 'This device or page could not be found.' });
    const feedback = req.session.deviceAction?.id === id ? req.session.deviceAction : null;
    if (feedback) delete req.session.deviceAction;
    res.render('device', { ...model, user: req.session.user, csrfToken: req.session.csrfToken, feedback,
      canCheck: Boolean(icmpMonitor && model.device.is_monitored && model.device.monitoring_protocol === 'icmp') });
  });
}

app.post('/devices/:id/:action', requireAuthentication, requireAdministrator, async (req, res) => {
  const { id, action } = req.params;
  if (!deviceId(id) || !['check', 'pause', 'resume'].includes(action)) return res.sendStatus(404);
  if (typeof req.body?.csrfToken !== 'string' || !csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return res.status(403).render('error', { status: 403, message: 'Reopen the device page and try again.' });
  }
  const feedback = { id };
  if (action === 'check') {
    const result = await icmpMonitor?.checkNow(id);
    if (result === 'up') feedback.success = 'ICMP check completed. The device replied.';
    else if (result === 'down') feedback.error = 'ICMP check completed. Both echo attempts timed out.';
    else if (result === 'busy') feedback.error = 'All collector slots are busy. Try again shortly.';
    else feedback.error = 'The collector could not complete this check. Review the monitoring configuration.';
  } else {
    const enabled = action === 'resume' ? 1 : 0;
    await pool.execute(`UPDATE devices SET is_monitored = ?, status = 'unknown'
      WHERE id = ? AND is_monitored <> ?`, [enabled, id, enabled]);
    statusEvents.changed();
    feedback.success = enabled ? 'Monitoring resumed.' : 'Monitoring paused.';
  }
  req.session.deviceAction = feedback;
  const tab = deviceTabs.includes(req.body.tab) ? req.body.tab : 'overview';
  const range = tab === 'performance' && ['live','day','week'].includes(req.body.range) ? '?range=' + req.body.range : '';
  res.redirect(303, '/devices/' + id + (tab === 'overview' ? '' : '/' + tab) + range);
});

app.get('/downtime', requireAuthentication, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [[clock]] = await connection.query('SELECT CAST(UTC_TIMESTAMP(3) AS CHAR) AS utc_now');
    const range = reportWindow(req.query, new Date(clock.utc_now.replace(' ', 'T') + 'Z'));
    if (!range) {
      await connection.rollback();
      return res.status(400).render('error', { status: 400, message: 'Choose a valid IST date range ending today or earlier and a positive page number.' });
    }
    const report = await readDowntime(connection, range);
    await connection.commit();
    if (range.page > 1 && !report.outages.length) {
      return res.status(404).render('error', { status: 404, message: 'This page of outages could not be found.' });
    }
    res.render('downtime', { ...report, range, user: req.session.user, csrfToken: req.session.csrfToken });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

app.get('/users', requireAuthentication, async (req, res, next) => {
  try {
    const [users] = await pool.query(
      `SELECT id, username, email, role, is_active,
         CONVERT_TZ(created_at, @@session.time_zone, '+00:00') AS created_at,
         CONVERT_TZ(updated_at, @@session.time_zone, '+00:00') AS updated_at
       FROM users
       ORDER BY username, id`
    );

    const feedback = req.session.usersFeedback || {};
    delete req.session.usersFeedback;
    req.session.save((saveError) => {
      if (saveError) return next(saveError);
      res.render('users', {
        user: req.session.user,
        users,
        csrfToken: req.session.csrfToken,
        feedback
      });
    });
  } catch (error) {
    next(error);
  }
});

app.get('/users/new', requireAuthentication, requireAdministrator, (req, res) => {
  const feedback = req.session.newUserFeedback || {};
  delete req.session.newUserFeedback;
  res.render('new-user', { user: req.session.user, csrfToken: req.session.csrfToken, feedback });
});

app.post('/users', requireAuthentication, requireAdministrator, async (req, res, next) => {
  if (!csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return redirectToUsersWithFeedback(req, res, next, {
      error: 'This add-user request expired. Refresh the page and try again.'
    }, '/users/new');
  }

  const { values, error } = validateNewUser(req.body);
  const formValues = { username: values.username, email: values.email, role: values.role };
  if (error) {
    return redirectToUsersWithFeedback(req, res, next, { error, formValues }, '/users/new');
  }

  try {
    const passwordHash = await hashPassword(values.password);
    await pool.execute(
      `INSERT INTO users (username, email, password_hash, role, is_active)
       VALUES (?, ?, ?, ?, TRUE)`,
      [values.username, values.email, passwordHash, values.role]
    );
    return redirectToUsersWithFeedback(req, res, next, {
      success: `${values.username} was added as a ${values.role}.`
    });
  } catch (insertError) {
    if (insertError.code === 'ER_DUP_ENTRY') {
      return redirectToUsersWithFeedback(req, res, next, {
        error: 'That username or email address is already in use.',
        formValues
      }, '/users/new');
    }
    return next(insertError);
  }
});

app.post('/users/:id/delete', requireAuthentication, requireAdministrator, async (req, res, next) => {
  if (!csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return redirectToUsersWithFeedback(req, res, next, {
      error: 'This remove-user request expired. Refresh the page and try again.'
    });
  }

  const userId = String(req.params.id || '');
  if (!/^\d+$/.test(userId)) {
    return res.status(400).render('error', { status: 400, message: 'Invalid user account.' });
  }

  try {
    const connection = await pool.getConnection();
    let accountRemoved = false;
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        `DELETE FROM users
         WHERE id = ? AND role IN ('operator', 'viewer')`,
        [userId]
      );

      if (result.affectedRows > 0) {
        await connection.execute(
          `DELETE FROM user_sessions
           WHERE CASE
             WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.id'))
             ELSE NULL
           END = ?`,
          [userId]
        );
        await connection.commit();
        accountRemoved = true;
      } else {
        await connection.rollback();
      }
    } catch (deleteError) {
      await connection.rollback();
      throw deleteError;
    } finally {
      connection.release();
    }

    if (!accountRemoved) {
      return redirectToUsersWithFeedback(req, res, next, {
        error: 'That account was not found or is an administrator. Administrators cannot be removed.'
      });
    }

    return redirectToUsersWithFeedback(req, res, next, {
      success: 'The user account was removed.'
    });
  } catch (error) {
    return next(error);
  }
});

app.post('/logout', requireAuthentication, (req, res, next) => {
  if (!csrfIsValid(req.session.csrfToken, req.body.csrfToken)) {
    return res.status(403).render('error', { status: 403, message: 'Invalid logout request.' });
  }

  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('netpulse.sid', {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookies
    });
    res.redirect('/login');
  });
});

app.use((_req, res) => {
  res.status(404).render('error', { status: 404, message: 'The requested page was not found.' });
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).render('error', { status: 500, message: 'NetPulse could not complete that request.' });
});

async function ensureUsersUsernameColumn() {
  const [columns] = await pool.execute(
    `SELECT COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME = 'users'
       AND COLUMN_NAME IN ('name', 'username')`,
    [database]
  );
  const columnNames = new Set(columns.map((column) => column.COLUMN_NAME));

  if (columnNames.has('name') && columnNames.has('username')) {
    throw new Error('The users table contains both name and username columns; resolve the duplicate columns before starting NetPulse.');
  }

  if (columnNames.has('name')) {
    await pool.query(
      'ALTER TABLE users CHANGE COLUMN name username VARCHAR(100) NOT NULL'
    );
    columnNames.delete('name');
    columnNames.add('username');
    console.log('Migrated users.name to users.username');
  }

  if (!columnNames.has('username')) {
    throw new Error('The users table must contain a username column.');
  }

  const [indexes] = await pool.execute(
    `SELECT INDEX_NAME
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME = 'users'
       AND COLUMN_NAME = 'username'
       AND NON_UNIQUE = 0`,
    [database]
  );

  if (indexes.length === 0) {
    const [duplicates] = await pool.query(
      `SELECT username
       FROM users
       GROUP BY username
       HAVING COUNT(*) > 1
       LIMIT 1`
    );
    if (duplicates.length > 0) {
      throw new Error('Duplicate usernames exist. Make every username unique before starting NetPulse.');
    }
    await pool.query('ALTER TABLE users ADD UNIQUE KEY uq_users_username (username)');
    console.log('Added a unique index to users.username');
  }
}

async function start() {
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      await ensureUsersUsernameColumn();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS user_sessions (
          session_id VARCHAR(128) NOT NULL PRIMARY KEY,
          expires BIGINT UNSIGNED NOT NULL,
          data MEDIUMTEXT NOT NULL,
          KEY idx_user_sessions_expires (expires)
        ) ENGINE=InnoDB
      `);
      startNotifications(pool, process.env.TOPOLOGY_WEBHOOK_URL);
      app.listen(port, '0.0.0.0', () => {
        if (process.env.ICMP_MONITOR_ENABLED !== 'false') {
          icmpMonitor = startIcmpMonitor(pool, { onObservation: changed => { if (changed) statusEvents.changed(); } });
        }
        console.log(`NetPulse listening on port ${port}`);
      });
      return;
    } catch (error) {
      if (attempt === 20) throw error;
      console.log(`Database not ready (attempt ${attempt}/20)`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

start().catch((error) => {
  console.error('Unable to start NetPulse:', error);
  process.exit(1);
});
