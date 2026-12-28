'use strict';

const mysql = require('mysql2/promise');

function requiredEnvironmentVariable(name) {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(name + ' must be set in the environment.');
  return value;
}

const database = process.env.DB_NAME || 'nms_db';
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: requiredEnvironmentVariable('DB_USER'),
  password: requiredEnvironmentVariable('DB_PASSWORD'),
  database, timezone: 'Z', allowPublicKeyRetrieval: true,
  waitForConnections: true, connectionLimit: 10, queueLimit: 0
});

module.exports = { database, pool, requiredEnvironmentVariable };
