const { init, db } = require('../src/db');
const payment = require('../src/payment');
const logger = require('../src/logger');

async function smoke() {
  await init();
  logger.info('DB initialized for smoke test');
  // ensure test user
  db.data.users.push({ id: 999999999, username: 'smoke', first_name: 'smoke', balance: 0, created_at: new Date().toISOString() });
  // add product
  db.data.products.push({ id: 'SMOKE-1', name: 'Test Product', price: 1000, base_price: 1000, published: true, created_at: new Date().toISOString() });
  await db.write();
  logger.info('Added test user and product');
  // create invoice manual
  const inv = await payment.createInvoice(999999999, 5000, 'manual');
  logger.info('Created invoice: ' + inv.id);
  // confirm invoice
  const conf = await payment.confirmInvoice(inv.id);
  logger.info('Confirmed invoice: ' + conf.id);
  const user = db.data.users.find(u => u.id === 999999999);
  logger.info('User balance after confirm: ' + user.balance);
}

smoke().catch(e => { console.error(e); process.exit(1); });
