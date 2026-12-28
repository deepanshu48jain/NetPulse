'use strict';

const istFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23'
});

// The downtime queries return UTC DATETIME strings. mysql2 supplies Date objects elsewhere.
function formatIst(value) {
  const instant = typeof value === 'string' ? new Date(value.replace(' ', 'T') + 'Z') : value;
  return istFormatter.format(instant) + ' IST';
}

module.exports = { formatIst };
