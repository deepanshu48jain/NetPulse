'use strict';

const { pool } = require('./database');
const { discoverySummary, discoverySources, discover } = require('./discovery');

async function run() {
  const seeds = discoverySources();
  if (!seeds.length) throw new Error('Configure LLDP switch addresses in DISCOVERY_SEEDS or DISCOVERY_SNMP_PROFILES.');
  for (const seed of seeds) {
    try {
      const result = await discover(pool, seed);
      console.log(`${seed} reported ${discoverySummary(result)}.`);
    } catch (error) {
      console.error(seed, error.message);
      process.exitCode = 1;
    }
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
