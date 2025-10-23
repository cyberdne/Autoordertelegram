const { Telegraf, Markup } = require('telegraf');
const logger = require('../logger');
const { db } = require('../db');
const { formatCurrency, now } = require('../utils');
const { sendToLog } = require('../logChannel');

function createMainBot(token, opts = {}) {
  if (!token) {
    logger.warn('Main bot token not provided - main bot will not start');
    return null;
  }

  // Initialize bot with session support
  const bot = new Telegraf(token, {
    ...opts,
    handlerTimeout: Number(process.env.SESSION_TIMEOUT) || 3600
  });

  // Shared state
  const state = {
    pendingActions: {},
    rateLimit: {},
    sessionTimeout: Number(process.env.SESSION_TIMEOUT) || 3600,
    minTopup: Number(process.env.MIN_TOPUP_AMOUNT) || 5000,
    defaultProfit: Number(process.env.DEFAULT_PROFIT_MARGIN) || 10,
    features: {
      chat: process.env.ENABLE_CHAT !== 'false',
      onlinePayment: process.env.ENABLE_ONLINE_PAYMENT !== 'false',
      manualPayment: process.env.ENABLE_MANUAL_PAYMENT !== 'false',
      autoConfirm: process.env.ENABLE_AUTO_CONFIRM === 'true',
      promo: process.env.ENABLE_PROMO !== 'false'
    }
  };

  // middleware to register user
  // Middleware for rate limiting
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (userId) {
      const now = Date.now();
      state.rateLimit[userId] = state.rateLimit[userId] || { count: 0, reset: now + 60000 };
      
      if (now > state.rateLimit[userId].reset) {
        state.rateLimit[userId] = { count: 1, reset: now + 60000 };
      } else if (state.rateLimit[userId].count >= (Number(process.env.API_RATE_LIMIT) || 60)) {
        return ctx.reply('Too many requests. Please wait a minute.');
      } else {
        state.rateLimit[userId].count++;
      }
    }
    return next();
  });

  // Middleware for user registration and session management
  bot.use(async (ctx, next) => {
    try {
      // Skip middleware for non-user updates
      if (!ctx.from) return next();

      const userId = ctx.from.id;
      const users = db.data.users;
      const exists = users.find(u => u.id === userId);

      // Register new user
      if (!exists) {
        const newUser = {
          id: userId,
          username: ctx.from.username || null,
          first_name: ctx.from.first_name || null,
          balance: 0,
          created_at: now(),
          settings: {
            language: ctx.from.language_code || 'en',
            notifications: true
          }
        };
        users.push(newUser);
        await db.write();
        logger.info(`New user registered: ${userId} (${ctx.from.username || ctx.from.first_name})`);
        await sendToLog(`🆕 User registered: ${userId} (${ctx.from.username || ctx.from.first_name})`).catch(() => {});
      }

      // Update user activity
      const user = exists || users[users.length - 1];
      user.last_active = now();
      user.username = ctx.from.username || user.username;
      user.first_name = ctx.from.first_name || user.first_name;
      
      // Clear expired sessions
      if (state.pendingActions[userId] && 
          Date.now() - state.pendingActions[userId].timestamp > state.sessionTimeout * 1000) {
        delete state.pendingActions[userId];
      }

      return next();
    } catch (e) {
      logger.error(`Middleware error for user ${ctx.from?.id}: ${e.message}`);
      return next();
    }
  });

  bot.start((ctx) => {
    const text = `👋 Hai ${ctx.from.first_name || ''}!\nSelamat datang di AutoOrder Bot.\nPilih menu di bawah untuk mulai.`;
    return ctx.reply(text, mainMenu());
  });

  function mainMenu(ctx) {
    const buttons = [
      [Markup.button.callback('🛒 Order', 'order')],
    ];
    
    // Add buttons based on feature flags
    if (process.env.ENABLE_MANUAL_PAYMENT !== 'false' || process.env.ENABLE_ONLINE_PAYMENT !== 'false') {
      buttons.push([Markup.button.callback('💳 Top Up', 'topup')]);
    }
    
    buttons.push([Markup.button.callback('📜 History', 'history')]);
    
    if (process.env.ENABLE_CHAT !== 'false') {
      buttons.push([Markup.button.callback('💬 Chat CS', 'chatcs')]);
    }
    // show admin button if user is admin
    const admins = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (admins.includes((ctx && ctx.from && ctx.from.id) || 0)) {
      buttons.push([Markup.button.callback('⚙️ Admin Panel', 'admin_panel')]);
    }
    return Markup.inlineKeyboard(buttons);
  }

  bot.action('order', async (ctx) => {
    const products = db.data.products.filter(p => p.published);
    if (!products.length) return ctx.answerCbQuery('Belum ada produk tersedia.');
    const keyboard = products.map(p => [Markup.button.callback(`${p.name} - ${formatCurrency(p.price)}`, `buy:${p.id}`)]);
    keyboard.push([Markup.button.callback('🔙 Kembali', 'back_main')]);
    await ctx.editMessageText('Pilih produk:', { reply_markup: Markup.inlineKeyboard(keyboard).reply_markup });
  });

  bot.action(/buy:(.+)/, async (ctx) => {
    const id = ctx.match[1];
    const product = db.data.products.find(p => p.id === id);
    if (!product) return ctx.answerCbQuery('Produk tidak ditemukan');
    // expect order details from user in next text message
    pendingActions[ctx.from.id] = { type: 'expect_order_details', productId: product.id };
    await ctx.editMessageText(`Anda memilih *${product.name}*\nHarga: ${formatCurrency(product.price)}\nKetikkan detail pesanan Anda (contoh: nomor tujuan/username) atau tekan Batal.`, { parse_mode: 'Markdown', reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali', 'order')]]) });
  });

  bot.action(/confirmbuy:(.+)/, async (ctx) => {
    const id = ctx.match[1];
    const product = db.data.products.find(p => p.id === id);
    if (!product) return ctx.answerCbQuery('Produk tidak ditemukan');
    const user = db.data.users.find(u => u.id === ctx.from.id);
    if (user.balance < product.price) return ctx.answerCbQuery('Saldo tidak cukup. Silakan top up.');
    // create order
    const order = { id: `ORD-${Date.now()}`, user_id: user.id, product_id: product.id, price: product.price, status: 'pending', created_at: now() };
    db.data.orders.push(order);
    user.balance -= product.price;
    await db.write();
    logger.success(`Order created ${order.id} by ${user.id} product ${product.id}`);
    // send log to configured channel
    try { await sendToLog(`🛒 Order *${order.id}* dibuat oleh *${user.id}*\nProduk: ${product.name} - ${formatCurrency(product.price)}`); } catch (e) { logger.warn('Failed to send order log: ' + e.message); }
    await ctx.editMessageText(`✅ Pesanan dibuat: ${order.id}\nProduk: ${product.name}\nHarga: ${formatCurrency(product.price)}`);
  });

  bot.action('topup', async (ctx) => {
    const minTopup = Number(process.env.MIN_TOPUP_AMOUNT) || 5000;
    const buttons = [];
    
    // Add manual payment options if enabled
    if (process.env.ENABLE_MANUAL_PAYMENT !== 'false') {
      buttons.push([
        Markup.button.callback(`Rp ${(minTopup).toLocaleString('id')}`, `topup_${minTopup}`),
        Markup.button.callback(`Rp ${(minTopup * 2).toLocaleString('id')}`, `topup_${minTopup * 2}`)
      ]);
    }
    
    // Add online payment if enabled and gateway configured
    const hasGateway = process.env.ENABLE_ONLINE_PAYMENT !== 'false' && !!(
      process.env.XENDIT_API_KEY || 
      process.env.MIDTRANS_SERVER_KEY || 
      process.env.TRIPAY_API_KEY || 
      process.env.ORDERKUOTA_API_KEY ||
      (db.data && db.data.config && db.data.config.payment_key)
    );
    
    if (hasGateway) {
      buttons.push([Markup.button.callback('💳 Bayar Online', 'topup_online')]);
    }
    
    buttons.push([Markup.button.callback('🔙 Kembali', 'back_main')]);
    
    return ctx.editMessageText(`Pilih nominal top up atau ketik manual (min Rp${minTopup.toLocaleString('id')}):`, 
      { reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
  });

  bot.action('topup_5000', async (ctx) => {
    const user = db.data.users.find(u => u.id === ctx.from.id);
    const topup = { id: `TP-${Date.now()}`, type: 'topup', user_id: user.id, amount: 5000, status: 'waiting', created_at: now(), method: 'manual' };
    db.data.orders.push(topup);
    await db.write();
    await ctx.editMessageText(`🔔 Instruksi top up:\nTransfer Rp5.000 ke rekening admin. Setelah transfer, kirim bukti ke admin dan gunakan /confirmtopup ${topup.id} di chat admin.\nTopup ID: ${topup.id}`);
    try { await sendToLog(`💳 Topup request ${topup.id} oleh ${user.id} amount ${formatCurrency(topup.amount)}`); } catch (e) { logger.warn('Failed to send topup log: ' + e.message); }
  });

  bot.action('topup_online', async (ctx) => {
    // mark pending to expect amount in next text message
    pendingActions[ctx.from.id] = { type: 'topup_online' };
    await ctx.reply('Ketik jumlah top up yang ingin Anda bayar secara online (contoh: 50000)');
  });

  // Admin panel action
  bot.action('admin_panel', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    const kb = Markup.inlineKeyboard([
      [Markup.button.callback('➕ Add Product', 'admin_add_product')],
      [Markup.button.callback('📦 List Products', 'admin_list_products')],
      [Markup.button.callback('⚖️ Set Profit', 'admin_set_profit')],
      [Markup.button.callback('🔧 Config', 'admin_config')],
      [Markup.button.callback('📣 Send Promo', 'admin_send_promo')],
      [Markup.button.callback('🔙 Kembali', 'back_main')]
    ]);
    await ctx.editMessageText('Admin Panel - pilih aksi:', kb);
  });

  bot.action('admin_add_product', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    pendingActions[ctx.from.id] = { type: 'admin_add_product' };
    await ctx.reply('Kirim detail produk dengan format: id|name|price|category');
  });

  bot.action('admin_list_products', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    const prods = db.data.products || [];
    if (!prods.length) return ctx.reply('No products');
    const list = prods.map(p => `${p.id} | ${p.name} | ${p.price} | ${p.published ? 'published' : 'draft'}`).slice(0,50).join('\n');
    await ctx.reply(`Products:\n${list}`);
  });

  bot.action('admin_set_profit', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    pendingActions[ctx.from.id] = { type: 'admin_set_profit' };
    await ctx.reply('Ketikkan persentase keuntungan (contoh: 5 untuk 5%)');
  });

  bot.action('admin_config', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    await ctx.reply('Gunakan perintah: /setprovider <url> <key> , /setpaymentkey <key> , /setlogchannel <chatId> , /setpayeremail <email>');
  });

  bot.action('admin_send_promo', async (ctx) => {
    const adminIds = (process.env.ADMINS || '').split(',').filter(Boolean).map(s => Number(s));
    if (!adminIds.includes(ctx.from.id)) return ctx.answerCbQuery('Forbidden');
    pendingActions[ctx.from.id] = { type: 'admin_send_promo' };
    await ctx.reply('Ketik teks promo yang akan dikirim ke semua user:');
  });

  bot.action('history', async (ctx) => {
    const user = db.data.users.find(u => u.id === ctx.from.id);
    const entries = db.data.orders.filter(o => o.user_id === user.id);
    if (!entries.length) return ctx.answerCbQuery('Belum ada riwayat');
    const text = entries.map(o => {
      if (o.type === 'topup') return `${o.id} - TOPUP ${formatCurrency(o.amount)} - ${o.status} - ${o.created_at}`;
      return `${o.id} - ${o.product_id || ''} - ${o.status} - ${o.created_at}`;
    }).slice(0,50).join('\n');
    await ctx.editMessageText(`Riwayat terbaru Anda (ketik /history YYYY-MM-DD YYYY-MM-DD untuk filter):\n${text}`, { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali', 'back_main')]]).reply_markup });
  });

  // command-based history filter: /history YYYY-MM-DD YYYY-MM-DD
  bot.command('history', async (ctx) => {
    const parts = ctx.message.text.split(' ').slice(1);
    const user = db.data.users.find(u => u.id === ctx.from.id);
    let entries = db.data.orders.filter(o => o.user_id === user.id);
    if (parts.length >= 2) {
      const start = new Date(parts[0]);
      const end = new Date(parts[1]);
      if (isNaN(start) || isNaN(end)) return ctx.reply('Tanggal tidak valid. Gunakan format YYYY-MM-DD');
      entries = entries.filter(o => { const d = new Date(o.created_at); return d >= start && d <= (new Date(end.getTime() + 24*60*60*1000)); });
    }
    if (!entries.length) return ctx.reply('Tidak ada riwayat di rentang waktu tersebut');
    const text = entries.map(o => o.type === 'topup' ? `${o.id} - TOPUP ${formatCurrency(o.amount)} - ${o.status} - ${o.created_at}` : `${o.id} - ${o.product_id || ''} - ${o.status} - ${o.created_at}`).join('\n');
    await ctx.reply(`Riwayat:\n${text}`);
  });

  // single text handler to process pending actions
  bot.on('text', async (ctx) => {
    const p = pendingActions[ctx.from.id];
    if (!p) return; // nothing pending
    try {
      if (p.type === 'expect_order_details') {
        const product = db.data.products.find(x => x.id === p.productId);
        if (!product) return ctx.reply('Produk tidak ditemukan');
        const user = db.data.users.find(u => u.id === ctx.from.id);
        // create order with details
        const order = { id: `ORD-${Date.now()}`, user_id: user.id, product_id: product.id, price: product.price, status: 'pending', created_at: now(), details: ctx.message.text };
        db.data.orders.push(order);
        await db.write();
        delete pendingActions[ctx.from.id];
        await ctx.reply(`✅ Pesanan dibuat: ${order.id}\nProduk: ${product.name}\nHarga: ${formatCurrency(product.price)}`);
        try { await sendToLog(`🛒 Order ${order.id} by ${user.id} product ${product.name} details: ${order.details}`); } catch (e) { logger.debug('log send failed'); }
        return;
      }
      if (p.type === 'topup_online') {
        const amt = Number(ctx.message.text.replace(/[^0-9]/g, ''));
        if (!amt || amt < 5000) return ctx.reply('Nominal tidak valid. Minimal Rp5.000');
        const inv = await require('../payment').createInvoice(ctx.from.id, amt, 'xendit');
        delete pendingActions[ctx.from.id];
        if (inv.gateway && inv.gateway.invoice_url) {
          await ctx.reply(`🔗 Silakan selesaikan pembayaran di: ${inv.gateway.invoice_url}`);
          try { await sendToLog(`💳 Online invoice ${inv.id} dibuat untuk user ${ctx.from.id} amount ${formatCurrency(amt)}`); } catch (e) { logger.debug('log send failed'); }
        } else {
          await ctx.reply('Gagal membuat invoice gateway. Silakan coba metode manual atau hubungi admin.');
        }
        return;
      }
      if (p.type === 'admin_add_product') {
        const parts = ctx.message.text.split('|').map(s => s.trim());
        if (parts.length < 4) return ctx.reply('Format salah. Gunakan id|name|price|category');
        const [id, name, priceStr, category] = parts;
        const price = Number(priceStr) || 0;
        db.data.products.push({ id, name, price, base_price: price, category, published: true, created_at: now() });
        await db.write();
        delete pendingActions[ctx.from.id];
        await ctx.reply(`Product ${name} ditambahkan`);
        try { await sendToLog(`➕ Product added ${id} ${name}`); } catch (e) { logger.debug('log send failed'); }
        return;
      }
      if (p.type === 'admin_set_profit') {
        const percent = Number(ctx.message.text.replace(/[^0-9.-]/g, '')) || 0;
        db.data.config.profit_margin = percent;
        for (const pr of db.data.products) {
          pr.base_price = pr.base_price || pr.price || 0;
          pr.price = Math.round(pr.base_price * (1 + percent/100));
        }
        await db.write();
        delete pendingActions[ctx.from.id];
        await ctx.reply(`Profit margin diset ke ${percent}% dan diterapkan ke semua produk`);
        try { await sendToLog(`⚖️ Profit margin set to ${percent}% by admin ${ctx.from.id}`); } catch (e) { logger.debug('log send failed'); }
        return;
      }
      if (p.type === 'admin_send_promo') {
        const promoText = ctx.message.text;
        db.data.promos.push({ id: `PR-${Date.now()}`, text: promoText, created_at: now() });
        await db.write();
        // broadcast
        let sent = 0;
        for (const u of db.data.users) {
          try { await bot.telegram.sendMessage(u.id, `📣 PROMO:\n${promoText}`); sent++; } catch (e) { logger.warn(`Failed to send promo to ${u.id}: ${e.message}`); }
        }
        delete pendingActions[ctx.from.id];
        await ctx.reply(`Promo terkirim ke ${sent} users`);
        try { await sendToLog(`📣 Promo sent by admin ${ctx.from.id}: ${promoText}`); } catch (e) { logger.debug('log send failed'); }
        return;
      }
    } catch (e) {
      logger.error('Pending action failed: ' + e.message);
      delete pendingActions[ctx.from.id];
      await ctx.reply('Terjadi kesalahan saat memproses aksi. Coba lagi.');
    }
  });

  bot.action('chatcs', async (ctx) => {
    // send request for live chat
    const user = db.data.users.find(u => u.id === ctx.from.id);
    const req = { id: `CHATREQ-${Date.now()}`, user_id: user.id, status: 'open', created_at: now() };
    db.data.orders.push(req);
    await db.write();
    await ctx.answerCbQuery('Permintaan chat dikirim ke admin. Tunggu konfirmasi.');
  });

  bot.action('back_main', async (ctx) => {
    await ctx.editMessageText('Kembali ke menu utama', mainMenu());
  });

  bot.catch((err) => logger.error('Main bot error: ' + err.message));

  return bot;
}

module.exports = { createMainBot };
