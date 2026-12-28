'use strict';

const { execFile } = require('node:child_process');
const { isIP } = require('node:net');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const eligible = "is_monitored = TRUE AND monitoring_protocol = 'icmp'";

async function measureProbe(address, run = execute, platform = process.platform) {
  const family = isIP(address);
  if (!family || address.includes('%')) throw new Error('Invalid device IP address');
  if (platform === 'win32') {
    // The Windows ping command can exit successfully on an unreachable reply.
    const script = `$p = New-Object Net.NetworkInformation.Ping
      try {
        foreach ($attempt in 1..2) {
          $reply = $p.Send('${address}', 2000)
          $status = $reply.Status
          if ($status -eq 'Success') {
            Write-Output "$attempt $($reply.RoundtripTime)"
            exit 0
          }
          if ($status -notin 'TimedOut','DestinationHostUnreachable','DestinationNetworkUnreachable') { exit 2 }
        }
        exit 1
      } catch { exit 2 } finally { $p.Dispose() }`;
    try {
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true });
      const match = /^([12]) (\d+)$/.exec(stdout.trim());
      if (!match) throw new Error('Invalid ICMP reply measurements');
      return { status: 'up', attempts: Number(match[1]), replies: 1, latency: Number(match[2]) };
    } catch (error) {
      if (error.code === 1) return { status: 'down', attempts: 2, replies: 0, latency: null };
      throw error;
    }
  } else {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await run('ping', [family === 6 ? '-6' : '-4', '-n', '-c', '1', '-W', '2', address],
          { timeout: 4000, env: { ...process.env, LC_ALL: 'C' } });
        const timing = /time=([\d.]+)\s*ms/.exec(result?.stdout);
        return { status: 'up', attempts: attempt + 1, replies: 1, latency: timing ? Number(timing[1]) : null };
      } catch (error) {
        if (error.code !== 1 || !/1 packets? transmitted, 0 (?:packets )?received\b/.test(error.stdout)) throw error;
      }
    }
    return { status: 'down', attempts: 2, replies: 0, latency: null };
  }
}

async function probe(...args) {
  return (await measureProbe(...args)).status;
}

function positiveSetting(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

function startIcmpMonitor(pool, {
  interval = 1000 * positiveSetting('ICMP_INTERVAL_SECONDS', 5, 3600),
  concurrency = positiveSetting('ICMP_MAX_CONCURRENT', process.platform === 'win32' ? 16 : 64, 256),
  check = measureProbe, onObservation = () => {}, now = () => performance.now()
} = {}) {
  const devices = new Map();
  const inFlight = new Map();
  let loading = false;
  let stopped = false;

  async function poll(device) {
    const address = device.ip_address;
    let reading;
    try {
      reading = await check(address);
    } catch (error) {
      console.error(`ICMP check failed for ${device.ip_address}:`, error.message);
      reading = { status: 'unknown', attempts: 0 };
    }
    if (stopped || devices.get(device.id) !== device) return;
    const { status, attempts, replies, latency } = reading;
    const nextStatus = status === 'down' && !device.previousRoundFailed ? null : status;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(`UPDATE devices SET status = COALESCE(?, status),
        last_seen_at = IF(? = 'up', CURRENT_TIMESTAMP, last_seen_at), last_checked_at = UTC_TIMESTAMP(3)
        WHERE id = ? AND ip_address = ? AND ${eligible}`, [nextStatus, status, device.id, address]);
      if (result.affectedRows && attempts) {
        await connection.execute(`INSERT INTO icmp_probe_rounds
          (device_id, ip_address, observed_at, attempts, replies, latency_ms)
          VALUES (?, ?, UTC_TIMESTAMP(3), ?, ?, ?)`, [device.id, address, attempts, replies, latency]);
      }
      await connection.commit();
      if (result.affectedRows) {
        device.previousRoundFailed = status === 'down';
        if (nextStatus) {
          onObservation(nextStatus !== device.status);
          device.status = nextStatus;
        }
        return status;
      }
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  function beginPoll(device) {
    device.due = now() + interval;
    const completion = poll(device).finally(() => inFlight.delete(device.id));
    inFlight.set(device.id, completion);
    return completion;
  }

  function dispatch() {
    const slots = concurrency - inFlight.size;
    if (stopped || !slots) return;
    const time = now();
    const due = [...devices.values()].filter(d => d.due <= time && !inFlight.has(d.id));
    due.sort((a, b) => a.due - b.due);
    for (const device of due.slice(0, slots)) {
      beginPoll(device).catch(error => console.error('ICMP status update failed:', error.message));
    }
  }

  async function syncInventory() {
    if (loading || stopped) return;
    loading = true;
    try {
      const [rows] = await pool.query(`SELECT CAST(id AS CHAR) AS id, ip_address, status FROM devices WHERE ${eligible}`);
      if (stopped) return;
      const eligibleIds = new Set();
      const time = now();
      for (const row of rows) {
        eligibleIds.add(row.id);
        if (devices.get(row.id)?.ip_address !== row.ip_address) {
          devices.set(row.id, { ...row, due: time, previousRoundFailed: false });
        }
      }
      for (const id of devices.keys()) if (!eligibleIds.has(id)) devices.delete(id);
      dispatch();
    } catch (error) {
      console.error('ICMP inventory query failed:', error.message);
    } finally {
      loading = false;
    }
  }
  const inventoryTimer = setInterval(syncInventory, 5000);
  let pruning = false;
  async function prune() {
    if (pruning) return;
    pruning = true;
    try {
      await pool.execute('DELETE FROM icmp_probe_rounds WHERE observed_at < UTC_TIMESTAMP(3) - INTERVAL 5 MINUTE');
    } catch (error) {
      console.error('ICMP history cleanup failed:', error.message);
    } finally {
      pruning = false;
    }
  }
  const cleanupTimer = setInterval(prune, 60000);
  cleanupTimer.unref();
  const dispatchTimer = setInterval(dispatch, 100);
  inventoryTimer.unref();
  dispatchTimer.unref();
  void syncInventory();
  function stop() {
    stopped = true;
    clearInterval(inventoryTimer);
    clearInterval(cleanupTimer);
    clearInterval(dispatchTimer);
  }
  stop.checkNow = async id => {
    const device = devices.get(id);
    if (stopped || !device) return null;
    if (inFlight.has(id)) return inFlight.get(id);
    if (inFlight.size >= concurrency) return 'busy';
    return beginPoll(device);
  };
  return stop;
}

module.exports = { probe, measureProbe, startIcmpMonitor };
