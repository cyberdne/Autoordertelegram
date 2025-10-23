require('dotenv').config();
const logger = require('./logger');
const { init, db } = require('./db');
const { createMainBot } = require('./bots/mainBot');
const { createNotifBot } = require('./bots/notifBot');
const { createChatBot } = require('./bots/chatBot');
const payment = require('./payment');

// Validate required environment variables
function validateEnv() {
  const required = [
    'BOT_MAIN_TOKEN',
    'BOT_NOTIF_TOKEN',
    'ADMINS'
  ];

  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  // Validate payment configuration
  if (process.env.ENABLE_ONLINE_PAYMENT !== 'false') {
    const gateway = process.env.PAYMENT_GATEWAY?.toLowerCase() || 'xendit';
    const keyMap = {
      xendit: 'XENDIT_API_KEY',
      midtrans: 'MIDTRANS_SERVER_KEY',
      tripay: 'TRIPAY_API_KEY',
      orderkuota: 'ORDERKUOTA_API_KEY'
    };
    
    if (!process.env[keyMap[gateway]]) {
      logger.warn(`${gateway} selected but ${keyMap[gateway]} not configured - falling back to manual payments`);
      process.env.ENABLE_ONLINE_PAYMENT = 'false';
    }
  }
}

async function main() {
  try {
    // Validate environment
    validateEnv();

    // Initialize database
    await init();

    // Create bots with environment configuration
    const mainBot = createMainBot(process.env.BOT_MAIN_TOKEN);
    const notifBot = createNotifBot(process.env.BOT_NOTIF_TOKEN);
    const chatBot = process.env.ENABLE_CHAT !== 'false' ? createChatBot(process.env.BOT_CHAT_TOKEN) : null;

    // Launch bots
    if (mainBot) {
      await mainBot.launch();
      logger.success('Main bot started');
    }
    
    if (notifBot) {
      await notifBot.launch();
      logger.success('Notifier bot started');
    }
    
    if (chatBot) {
      await chatBot.launch();
      logger.success('Chat bot started');
    }

    // Start webhook server if online payments enabled
    if (process.env.ENABLE_ONLINE_PAYMENT !== 'false') {
      const { startServer } = require('./server');
      startServer(process.env.WEBHOOK_PORT || 3000);
      logger.success('Webhook server started');
    }

    // Graceful shutdown
    const shutdown = () => {
      logger.info('Shutting down...');
      mainBot?.stop();
      notifBot?.stop();
      chatBot?.stop();
      process.exit(0);
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    logger.success('System initialized successfully');
    
  } catch (error) {
    logger.error('Fatal error: ' + error.message);
    process.exit(1);
  }
}

// Start the application
main();
