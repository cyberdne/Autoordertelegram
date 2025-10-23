const { Telegraf } = require('telegraf');
const logger = require('../logger');
const { db } = require('../db');
const admin = require('../admin');
const { sendToLog } = require('../logChannel');
const payment = require('../payment');
const provider = require('../provider');

function createNotifBot(token) {
  if (!token) {
    logger.warn('Notifier bot token not provided - notifier bot will not start');
    return null;
  }
  const bot = new Telegraf(token);

  bot.command('sendpromo', async (ctx) => {
    // admin only - quick check
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.reply('Forbidden');
    const promoText = ctx.message.text.split(' ').slice(1).join(' ');
    if (!promoText) return ctx.reply('Usage: /sendpromo <message>');
    // store promo
    db.data.promos.push({ id: `PR-${Date.now()}`, text: promoText, created_at: new Date().toISOString() });
    await db.write();
    // broadcast to users
    const users = db.data.users;
    let sent = 0;
    for (const u of users) {
      try {
        await bot.telegram.sendMessage(u.id, `📣 PROMO:\n${promoText}`);
        sent++;
      } catch (e) {
        logger.warn(`Failed to send promo to ${u.id}: ${e.message}`);
      }
    }
    await ctx.reply(`Promo terkirim ke ${sent} users`);
  });

  bot.command('addproduct', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    // expected format: /addproduct id|name|price|category
    const parts = ctx.message.text.split(' ').slice(1).join(' ').split('|');
    if (parts.length < 4) return ctx.reply('Usage: /addproduct id|name|price|category');
    const [id, name, priceStr, category] = parts.map(p => p.trim());
    const price = Number(priceStr) || 0;
    try {
      await admin.addProductManually(ctx.from.id, { id, name, price, category, published: true, created_at: new Date().toISOString() });
      await ctx.reply(`Product ${name} added.`);
    } catch (e) {
      await ctx.reply('Error: ' + e.message);
    }
  });

  bot.command('setprofit', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /setprofit <percent>');
    const percent = Number(parts[1]);
    try {
      await admin.setProfitMargin(ctx.from.id, percent);
      await ctx.reply(`Profit margin set to ${percent}%`);
    } catch (e) {
      await ctx.reply('Error: ' + e.message);
    }
  });

  bot.command('setlogchannel', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /setlogchannel <chatId>');
    const chatId = parts[1].trim();
    db.data.config.log_channel = chatId;
    await db.write();
    await ctx.reply(`Log channel set to ${chatId}`);
  });

  bot.command('setpaymentkey', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /setpaymentkey <key>');
    const key = parts[1].trim();
    db.data.config.payment_key = key;
    await db.write();
    await ctx.reply(`Payment key configured (hidden)`);
  });

  bot.command('setprovider', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 3) return ctx.reply('Usage: /setprovider <apiUrl> <apiKey>');
    const url = parts[1].trim();
    const key = parts[2].trim();
    db.data.config.provider_api_url = url;
    db.data.config.provider_api_key = key;
    await db.write();
    await ctx.reply('Provider API configured');
  });

  bot.command('setpayeremail', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /setpayeremail <email>');
    const email = parts[1].trim();
    db.data.config.payer_email = email;
    await db.write();
    await ctx.reply('Payer email configured');
  });

  bot.command('createinvoice', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 3) return ctx.reply('Usage: /createinvoice <userId> <amount>');
    const userId = Number(parts[1]);
    const amount = Number(parts[2]);
    try {
      // choose gateway method if payment key configured
      const hasKey = db.data.config && db.data.config.payment_key || process.env.XENDIT_API_KEY || process.env.PAYMENT_API_KEY;
      const method = hasKey ? 'xendit' : 'manual';
      const inv = await payment.createInvoice(userId, amount, method);
      let reply = `Invoice created ${inv.id}`;
      if (inv.gateway && inv.gateway.invoice_url) reply += `\nLink: ${inv.gateway.invoice_url}`;
      await ctx.reply(reply);
      await sendToLog(`Invoice created: ${inv.id} for user ${userId} amount ${amount}`);
    } catch (e) {
      await ctx.reply('Error: ' + e.message);
    }
  });

  bot.command('confirminvoice', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /confirminvoice <invoiceId>');
    const id = parts[1].trim();
    try {
      const inv = await payment.confirmInvoice(id);
      await ctx.reply(`Invoice ${id} confirmed and user ${inv.user_id} credited.`);
      await sendToLog(`Invoice ${id} manually confirmed by admin ${ctx.from.id}`);
    } catch (e) {
      await ctx.reply('Error: ' + e.message);
    }
  });

  bot.command('fetchprovider', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    try {
      const products = await provider.listProducts();
      if (!Array.isArray(products) || products.length === 0) return ctx.reply('No products from provider');
      // list first 10 and allow admin to import by id via /importproduct <providerId>
      const list = products.slice(0, 10).map(p => `${p.id} | ${p.name} | ${p.price}`).join('\n');
      await ctx.reply(`Provider products (showing up to 10):\n${list}\nUse /importproduct <providerId> to import.`);
      // cache provider list in db for admin import
      db.data._last_provider_list = products;
      await db.write();
    } catch (e) {
      await ctx.reply('Failed to fetch provider products: ' + e.message);
    }
  });

  bot.command('importproduct', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /importproduct <providerId>');
    const pid = parts[1].trim();
    const cached = db.data._last_provider_list || [];
    const p = cached.find(x => String(x.id) === String(pid));
    if (!p) return ctx.reply('Provider product not found in cache. Run /fetchprovider first.');
    // add to products
    const prod = { id: `P-${Date.now()}`, provider_id: p.id, name: p.name, price: p.price, base_price: p.price, category: p.category || 'uncategorized', published: true, created_at: new Date().toISOString() };
    db.data.products.push(prod);
    await db.write();
    await ctx.reply(`Product imported: ${prod.name}`);
  });

  bot.command('listproducts', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const prods = db.data.products || [];
    if (!prods.length) return ctx.reply('No products');
    const list = prods.map(p => `${p.id} | ${p.name} | ${p.price} | ${p.published ? 'published' : 'draft'}`).join('\n');
    await ctx.reply(`Products:\n${list}`);
  });

  bot.command('publish', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /publish <productId>');
    const id = parts[1].trim();
    const p = db.data.products.find(x => x.id === id);
    if (!p) return ctx.reply('Product not found');
    p.published = true;
    await db.write();
    await ctx.reply(`Product ${id} published`);
  });

  bot.command('unpublish', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /unpublish <productId>');
    const id = parts[1].trim();
    const p = db.data.products.find(x => x.id === id);
    if (!p) return ctx.reply('Product not found');
    p.published = false;
    await db.write();
    await ctx.reply(`Product ${id} unpublished`);
  });

  bot.command('setcategory', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 3) return ctx.reply('Usage: /setcategory <productId> <category>');
    const id = parts[1].trim();
    const cat = parts.slice(2).join(' ');
    const p = db.data.products.find(x => x.id === id);
    if (!p) return ctx.reply('Product not found');
    p.category = cat;
    await db.write();
    await ctx.reply(`Product ${id} category set to ${cat}`);
  });

  bot.command('delproduct', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /delproduct <productId>');
    const id = parts[1].trim();
    const idx = (db.data.products || []).findIndex(x => x.id === id);
    if (idx === -1) return ctx.reply('Product not found');
    db.data.products.splice(idx, 1);
    await db.write();
    await ctx.reply(`Product ${id} deleted`);
  });

  bot.command('confirmtopup', async (ctx) => {
    if (!admin.isAdmin(ctx.from.id)) return ctx.reply('Forbidden');
    const parts = ctx.message.text.split(' ');
    if (parts.length < 2) return ctx.reply('Usage: /confirmtopup <topupId>');
    const topupId = parts[1].trim();
    const tp = db.data.orders.find(o => o.id === topupId && o.type === 'topup');
    if (!tp) return ctx.reply('Topup record not found');
    if (tp.status === 'done') return ctx.reply('Topup already confirmed');
    tp.status = 'done';
    // credit user
    const user = db.data.users.find(u => u.id === tp.user_id);
    if (user) user.balance = (user.balance || 0) + (tp.amount || 0);
    await db.write();
    await ctx.reply(`Topup ${topupId} confirmed and credited to user ${tp.user_id}`);
    try { await bot.telegram.sendMessage(tp.user_id, `✅ Topup ${topupId} sebesar ${tp.amount} telah dikonfirmasi oleh admin.`); } catch (e) { logger.warn('Failed to message user after topup confirmation: ' + e.message); }
  });

  bot.catch((err) => logger.error('Notif bot error: ' + err.message));
  return bot;
}

module.exports = { createNotifBot };
