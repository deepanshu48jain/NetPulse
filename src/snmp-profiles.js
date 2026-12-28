'use strict';

const { getCiphers, getHashes } = require('node:crypto');
const { isIP } = require('node:net');
const snmp = require('net-snmp');

class DiscoveryError extends Error {}

function managementIp(address) {
  if (!isIP(address) || address.includes('%')) throw new DiscoveryError('Discovery switches must use management IP addresses.');
  return isIP(address) === 6 ? new URL('http://[' + address + ']').hostname.slice(1, -1) : address;
}

function discoveryTargets(env) {
  const targets = new Map();
  for (const seed of (env.DISCOVERY_SEEDS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    targets.set(managementIp(seed), { version: 'v2c' });
  }
  if (!env.DISCOVERY_SNMP_PROFILES) return targets;

  let profiles;
  try {
    profiles = JSON.parse(env.DISCOVERY_SNMP_PROFILES);
  } catch {
    throw new DiscoveryError('DISCOVERY_SNMP_PROFILES must be valid JSON keyed by management IP.');
  }
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
    throw new DiscoveryError('DISCOVERY_SNMP_PROFILES must be an object keyed by management IP.');
  }
  const configured = new Set();
  for (const [key, profile] of Object.entries(profiles)) {
    const address = managementIp(key);
    if (configured.has(address)) throw new DiscoveryError('Two SNMP profiles refer to the same management IP.');
    configured.add(address);
    targets.set(address, profile);
  }
  return targets;
}

function sessionProfile(profile, defaultCommunity) {
  if (!profile || !['v1', 'v2c', 'v3'].includes(profile.version)) {
    throw new DiscoveryError('Set the switch profile version to v1, v2c or v3.');
  }
  const { version, port = 161 } = profile;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DiscoveryError('Set the SNMP port to an integer between 1 and 65535.');
  const allowed = new Set(['version', 'port']);
  if (version === 'v3') {
    for (const field of ['username', 'level', 'context']) allowed.add(field);
    if (profile.level !== 'noAuthNoPriv') { allowed.add('authProtocol'); allowed.add('authKey'); }
    if (profile.level === 'authPriv') { allowed.add('privProtocol'); allowed.add('privKey'); }
  } else {
    allowed.add('community');
  }
  if (Object.keys(profile).some(key => !allowed.has(key))) throw new DiscoveryError('The switch profile contains a field that does not apply to its SNMP version or security level.');
  if (version !== 'v3') {
    const community = profile.community === undefined ? defaultCommunity : profile.community;
    if (typeof community !== 'string' || !community.length) throw new DiscoveryError('Set a community for this switch or set DISCOVERY_COMMUNITY.');
    return { version, community, port };
  }

  const { username, level, context = '' } = profile;
  if (typeof username !== 'string' || !username.trim() || Buffer.byteLength(username) > 32) {
    throw new DiscoveryError('Set an SNMPv3 username of 1 to 32 bytes.');
  }
  if (!['noAuthNoPriv', 'authNoPriv', 'authPriv'].includes(level)) {
    throw new DiscoveryError('Set the SNMPv3 level to noAuthNoPriv, authNoPriv or authPriv.');
  }
  if (typeof context !== 'string' || Buffer.byteLength(context) > 32) throw new DiscoveryError('Set an SNMPv3 context of at most 32 bytes.');
  const user = { name: username, level: snmp.SecurityLevel[level] };
  if (level !== 'noAuthNoPriv') {
    const { authProtocol, authKey } = profile;
    if (!['md5', 'sha', 'sha224', 'sha256', 'sha384', 'sha512'].includes(authProtocol)
        || !getHashes().includes(authProtocol === 'sha' ? 'sha1' : authProtocol)) {
      throw new DiscoveryError('Select an SNMPv3 authentication protocol supported by this runtime.');
    }
    if (typeof authKey !== 'string' || Buffer.byteLength(authKey) < 8) throw new DiscoveryError('Set the SNMPv3 authentication passphrase (at least 8 bytes).');
    user.authProtocol = snmp.AuthProtocols[authProtocol];
    user.authKey = authKey;
  }
  if (level === 'authPriv') {
    const { privProtocol, privKey } = profile;
    const ciphers = { des: 'des-cbc', aes: 'aes-128-cfb', aes256b: 'aes-256-cfb', aes256r: 'aes-256-cfb' };
    if (typeof privProtocol !== 'string' || !Object.hasOwn(ciphers, privProtocol) || !getCiphers().includes(ciphers[privProtocol])) {
      throw new DiscoveryError('Select an SNMPv3 privacy protocol supported by this runtime.');
    }
    if (typeof privKey !== 'string' || Buffer.byteLength(privKey) < 8) throw new DiscoveryError('Set the SNMPv3 privacy passphrase (at least 8 bytes).');
    user.privProtocol = snmp.PrivProtocols[privProtocol];
    user.privKey = privKey;
  }
  return { version, user, context, port };
}

module.exports = { DiscoveryError, discoveryTargets, sessionProfile };
