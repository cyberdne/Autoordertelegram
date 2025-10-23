const { Telegram } = require('telegraf');
const logger = require('./logger');
const { db } = require('./db');

const token = process.env.BOT_NOTIF_TOKEN || '';
let telegram = null;
if (token) telegram = new Telegram(token);

// Queue for rate limiting notifications
let notificationQueue = [];
let isProcessingQueue = false;

async function processNotificationQueue() {
  if (isProcessingQueue || notificationQueue.length === 0) return;
  
  isProcessingQueue = true;
  const delay = Number(process.env.NOTIFICATION_DELAY) || 5000;

  while (notificationQueue.length > 0) {
    const { message, chatId } = notificationQueue.shift();
    try {
      await telegram.sendMessage(chatId, message, { parse_mode: 'Markdown' });
      logger.info(`Sent log to channel ${chatId}`);
      // Wait before sending next message
      if (notificationQueue.length > 0) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } catch (e) {
      logger.warn('Failed to send log to channel: ' + e.message);
    }
  }
  
  isProcessingQueue = false;
}

async function sendToLog(message, chatIdOverride) {
  const chatId = chatIdOverride || process.env.LOG_CHANNEL || db.data.config.log_channel;
  if (!chatId) {
    logger.debug('Log channel not configured; skipping log send');
    return;
  }
  if (!telegram) {
    logger.warn('Notifier token not set; cannot send log to channel');
    return;
  }

  // Add to queue and process
  notificationQueue.push({ message, chatId });
  processNotificationQueue();
}

module.exports = { sendToLog };
