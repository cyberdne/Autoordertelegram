const { Telegraf } = require('telegraf');
const logger = require('../logger');
const { db } = require('../db');

function createChatBot(token) {
  if (!token) {
    logger.warn('Chat bot token not provided - chat bot will not start');
    return null;
  }
  const bot = new Telegraf(token);

  // This bot acts as a relay: admins can accept chat requests and then messages from user id forwarded

  bot.command('accept', async (ctx) => {
    // /accept <userId>
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /accept <userId>');
    const userId = Number(parts[1]);
    const req = db.data.orders.find(o => o.user_id === userId && o.id && o.id.startsWith('CHATREQ-') && o.status === 'open');
    if (!req) return ctx.reply('No open chat request for this user');
    req.status = 'accepted';
    req.admin_id = ctx.from.id;
    await db.write();
    await ctx.reply(`Chat with ${userId} accepted. You can now send messages using /msg ${userId} <text>`);
  });

  bot.command('msg', async (ctx) => {
    // /msg <userId> <text>
    const parts = ctx.message.text.split(' ');
    if (parts.length < 3) return ctx.reply('Usage: /msg <userId> <text>');
    const userId = Number(parts[1]);
    const text = parts.slice(2).join(' ');
    try {
      await bot.telegram.sendMessage(userId, `💬 Admin: ${text}`);
      await ctx.reply('Sent');
    } catch (e) {
      logger.warn('Failed to send to user: ' + e.message);
      await ctx.reply('Failed to send message to user');
    }
  });

  bot.on('message', async (ctx) => {
    // if message from a user (not admin) and there's accepted chat, forward to admin
    const admins = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (admins.includes(ctx.from.id)) return; // admin messages handled by commands
    const userId = ctx.from.id;
    const req = db.data.orders.find(o => o.user_id === userId && o.id && o.id.startsWith('CHATREQ-') && o.status === 'accepted');
    if (!req) return;
    const adminId = req.admin_id;
    if (!adminId) return;
    try {
      await bot.telegram.sendMessage(adminId, `💬 User ${userId}: ${ctx.message.text}`);
    } catch (e) {
      logger.warn('Failed to forward to admin: ' + e.message);
    }
  });

  bot.catch((err) => logger.error('Chat bot error: ' + err.message));
  return bot;
}

module.exports = { createChatBot };
