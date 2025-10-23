const logger = require('./logger');
const { db } = require('./db');

// Simple admin helpers used by bots

function isAdmin(id) {
  const admins = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
  return admins.includes(id);
}

async function addProductManually(adminId, product) {
  if (!isAdmin(adminId)) throw new Error('Forbidden');
  // product: { id, name, price, category, providerId, published }
  const exists = db.data.products.find(p => p.id === product.id);
  if (exists) throw new Error('Product ID already exists');
  db.data.products.push(product);
  await db.write();
  logger.success(`Product added: ${product.id} - ${product.name}`);
}

async function setProfitMargin(adminId, percent) {
  if (!isAdmin(adminId)) throw new Error('Forbidden');
  const margin = Number(percent) || 0;
  db.data.config.profit_margin = margin;
  // apply to all products (adjust displayed price)
  for (const p of db.data.products) {
    const base = p.base_price || p.price || 0;
    p.base_price = base;
    p.price = Math.round(base * (1 + margin / 100));
  }
  await db.write();
  logger.success(`Profit margin set to ${margin}%`);
}

const provider = require('./provider');

async function listProviderProducts(adminId) {
  if (!isAdmin(adminId)) throw new Error('Forbidden');
  // use configured provider API if available
  try {
    const products = await provider.listProducts();
    return products;
  } catch (e) {
    throw new Error('Failed to fetch provider products: ' + e.message);
  }
}

module.exports = { isAdmin, addProductManually, setProfitMargin, listProviderProducts };
