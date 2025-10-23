const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DB_FILE = process.env.DB_FILE || path.resolve(__dirname, '..', 'data', 'db.json');

// Database schema version
const CURRENT_SCHEMA_VERSION = 2;

// Schema validation rules
const schemas = {
  user: {
    required: ['id', 'created_at'],
    types: {
      id: 'number',
      username: ['string', 'null'],
      first_name: ['string', 'null'],
      balance: 'number',
      created_at: 'string',
      settings: 'object'
    }
  },
  product: {
    required: ['id', 'name', 'price', 'created_at'],
    types: {
      id: 'string',
      name: 'string',
      price: 'number',
      base_price: 'number',
      category: 'string',
      published: 'boolean',
      created_at: 'string'
    }
  },
  order: {
    required: ['id', 'user_id', 'created_at'],
    types: {
      id: 'string',
      user_id: 'number',
      amount: 'number',
      status: 'string',
      created_at: 'string'
    }
  }
};

// Validate a single record against its schema
function validateRecord(record, schema) {
  // Check required fields
  for (const field of schema.required) {
    if (!(field in record)) {
      throw new Error(`Missing required field: ${field}`);
    }
  }

  // Check types
  for (const [field, expectedType] of Object.entries(schema.types)) {
    if (field in record) {
      const value = record[field];
      const types = Array.isArray(expectedType) ? expectedType : [expectedType];
      
      if (!types.some(type => 
        type === 'null' ? value === null : 
        type === 'object' ? typeof value === 'object' :
        typeof value === type
      )) {
        throw new Error(`Invalid type for ${field}: expected ${types.join('|')}, got ${typeof value}`);
      }
    }
  }
}

// Initialize or migrate database
function ensureDbFile(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  let data = {
    schema_version: CURRENT_SCHEMA_VERSION,
    users: [],
    products: [],
    orders: [],
    config: {
      profit_margin: Number(process.env.DEFAULT_PROFIT_MARGIN) || 10,
      min_topup: Number(process.env.MIN_TOPUP_AMOUNT) || 5000,
      payer_email: process.env.PAYER_EMAIL || 'no-reply@domain.com',
      log_channel: process.env.LOG_CHANNEL || '',
      payment_gateway: process.env.PAYMENT_GATEWAY || 'xendit',
      xendit_key: process.env.XENDIT_API_KEY || '',
      midtrans_key: process.env.MIDTRANS_SERVER_KEY || '',
      tripay_key: process.env.TRIPAY_API_KEY || '',
      orderkuota_key: process.env.ORDERKUOTA_API_KEY || '',
      provider_api_url: process.env.PROVIDER_API_URL || '',
      provider_api_key: process.env.PROVIDER_API_KEY || ''
    },
    promos: []
  };

  // Read existing file if it exists
  if (fs.existsSync(file)) {
    try {
      const existingData = JSON.parse(fs.readFileSync(file, 'utf8'));
      
      // Perform migrations if needed
      if (!existingData.schema_version || existingData.schema_version < CURRENT_SCHEMA_VERSION) {
        logger.info(`Migrating database from version ${existingData.schema_version || 1} to ${CURRENT_SCHEMA_VERSION}`);
        
        // Migrate users: add settings field
        existingData.users = existingData.users.map(user => ({
          ...user,
          settings: user.settings || {
            language: 'en',
            notifications: true
          }
        }));

        // Migrate products: ensure base_price
        existingData.products = existingData.products.map(product => ({
          ...product,
          base_price: product.base_price || product.price
        }));

        data = {
          ...data,
          ...existingData,
          schema_version: CURRENT_SCHEMA_VERSION
        };
      } else {
        data = existingData;
      }
    } catch (e) {
      logger.error(`Failed to read database: ${e.message}`);
      // Keep default data if read fails
    }
  }

  // Validate all records
  try {
    data.users.forEach(user => validateRecord(user, schemas.user));
    data.products.forEach(product => validateRecord(product, schemas.product));
    data.orders.forEach(order => validateRecord(order, schemas.order));
  } catch (e) {
    logger.error(`Database validation failed: ${e.message}`);
    throw e;
  }

  // Write back to file
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  logger.info(`Database initialized at ${file} (schema version ${CURRENT_SCHEMA_VERSION})`);
  
  return data;
}

ensureDbFile(DB_FILE);

let data = null;

async function init() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    data = JSON.parse(raw || '{}');
  } catch (e) {
    logger.warn('Failed to read DB file, initializing new DB: ' + e.message);
    data = { users: [], products: [], orders: [], config: {}, promos: [] };
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  }
  // ensure structure
  data.users = data.users || [];
  data.products = data.products || [];
  data.orders = data.orders || [];
  data.config = data.config || {};
  data.promos = data.promos || [];
  await write();
}

// Create a backup of the database
async function backup() {
  const backupDir = path.join(path.dirname(DB_FILE), 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `db-${timestamp}.json`);
  
  try {
    fs.copyFileSync(DB_FILE, backupFile);
    logger.info(`Database backup created: ${backupFile}`);
    
    // Clean up old backups (keep last 10)
    const backups = fs.readdirSync(backupDir)
      .filter(f => f.startsWith('db-'))
      .sort()
      .reverse();
    
    if (backups.length > 10) {
      backups.slice(10).forEach(backup => {
        fs.unlinkSync(path.join(backupDir, backup));
      });
    }
  } catch (e) {
    logger.error(`Backup failed: ${e.message}`);
  }
}

// Enhanced write with backup and validation
async function write() {
  return new Promise((resolve, reject) => {
    try {
      // Validate all records before writing
      data.users.forEach(user => validateRecord(user, schemas.user));
      data.products.forEach(product => validateRecord(product, schemas.product));
      data.orders.forEach(order => validateRecord(order, schemas.order));

      // Create backup if file exists
      if (fs.existsSync(DB_FILE)) {
        backup();
      }

      // Write new data
      fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
      resolve();
    } catch (e) {
      reject(e);
    }
  });
}

const db = {
  data,
  write,
  backup,
  schemas // Export schemas for external validation
};

module.exports = {
  db,
  init: async () => {
    await init();
    db.data = data;
    
    // Schedule regular backups if enabled
    if (process.env.ENABLE_AUTO_BACKUP !== 'false') {
      const interval = Number(process.env.BACKUP_INTERVAL) || 3600000; // Default 1 hour
      setInterval(backup, interval);
      logger.info(`Automatic backups scheduled every ${interval/1000} seconds`);
    }
  },
};
