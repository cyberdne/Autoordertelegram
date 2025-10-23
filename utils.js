const logger = require('./logger');
const dayjs = require('dayjs');

function formatCurrency(num) {
  return 'Rp ' + Number(num).toLocaleString('id-ID');
}

function now() {
  return dayjs().toISOString();
}

module.exports = { formatCurrency, now };
