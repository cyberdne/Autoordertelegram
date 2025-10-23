const { Telegram } = require('telegraf');
const logger = require('./logger');
const { db } = require('../db');
const dayjs = require('dayjs');

class NotificationService {
    constructor() {
        this.telegram = new Telegram(process.env.BOT_NOTIF_TOKEN);
        this.queue = [];
        this.isProcessing = false;
        this.batchSize = Number(process.env.NOTIFICATION_BATCH_SIZE) || 10;
        this.delay = Number(process.env.NOTIFICATION_DELAY) || 1000;

        // Initialize notification templates
        this.templates = {
            orderSuccess: (order) => `✅ Pesanan Berhasil!\n\nID: ${order.id}\nTotal: ${this.formatCurrency(order.amount)}\nStatus: Sukses\n\nTerima kasih telah berbelanja!`,
            orderFailed: (order) => `❌ Pesanan Gagal\n\nID: ${order.id}\nTotal: ${this.formatCurrency(order.amount)}\nStatus: Gagal\n\nSilakan hubungi admin.`,
            lowBalance: (balance) => `⚠️ Saldo Menipis!\n\nSaldo Anda tinggal: ${this.formatCurrency(balance)}\nSilakan top up untuk melanjutkan transaksi.`,
            promo: (promo) => `🎉 Promo Spesial!\n\n${promo.text}\n\nBerlaku hingga: ${dayjs(promo.expires_at).format('DD/MM/YYYY')}`,
            maintenance: (msg) => `🔧 Pemberitahuan Maintenance\n\n${msg}\n\nMohon maaf atas ketidaknyamanannya.`,
            productUpdate: (product) => `📦 Update Produk\n\n${product.name}\nHarga Baru: ${this.formatCurrency(product.price)}\n\nSegera dapatkan sekarang!`
        };

        // Start queue processing
        this.processQueue();
    }

    formatCurrency(amount) {
        return new Intl.NumberFormat('id-ID', {
            style: 'currency',
            currency: 'IDR'
        }).format(amount);
    }

    async sendNotification(userId, template, data) {
        // Add to queue
        this.queue.push({
            userId,
            message: this.templates[template](data),
            timestamp: Date.now()
        });
    }

    async broadcastToUsers(template, data, filter = {}) {
        const users = db.data.users.filter(user => {
            if (filter.minBalance && user.balance < filter.minBalance) return false;
            if (filter.lastActive && dayjs().diff(dayjs(user.last_active), 'days') > filter.lastActive) return false;
            if (filter.hasOrders && !db.data.orders.some(o => o.user_id === user.id)) return false;
            return true;
        });

        for (const user of users) {
            this.queue.push({
                userId: user.id,
                message: this.templates[template](data),
                timestamp: Date.now()
            });
        }
    }

    async processQueue() {
        if (this.isProcessing || this.queue.length === 0) {
            setTimeout(() => this.processQueue(), this.delay);
            return;
        }

        this.isProcessing = true;
        const batch = this.queue.splice(0, this.batchSize);

        for (const notification of batch) {
            try {
                await this.telegram.sendMessage(notification.userId, notification.message, {
                    parse_mode: 'Markdown'
                });
                
                // Log successful notification
                logger.info('Notification sent', {
                    userId: notification.userId,
                    timestamp: notification.timestamp,
                    deliveredAt: Date.now()
                });
            } catch (error) {
                logger.error(`Failed to send notification to ${notification.userId}:`, error);
                
                // Handle user blocked bot
                if (error.description === 'Forbidden: bot was blocked by the user') {
                    await this.handleBlockedUser(notification.userId);
                } 
                // Retry on rate limit
                else if (error.description.includes('Too Many Requests')) {
                    this.queue.unshift(notification);
                    await new Promise(resolve => setTimeout(resolve, 5000));
                }
            }

            // Delay between messages in batch
            await new Promise(resolve => setTimeout(resolve, 100));
        }

        this.isProcessing = false;
        setTimeout(() => this.processQueue(), this.delay);
    }

    async handleBlockedUser(userId) {
        // Update user preferences
        const user = db.data.users.find(u => u.id === userId);
        if (user) {
            user.settings = user.settings || {};
            user.settings.notifications = false;
            user.settings.blocked_bot = true;
            await db.write();
        }

        // Log blocked status
        logger.warn(`User ${userId} has blocked the bot`);
    }

    // Special notification methods
    async notifyLowBalance(userId, balance) {
        const threshold = Number(process.env.LOW_BALANCE_THRESHOLD) || 10000;
        if (balance < threshold) {
            await this.sendNotification(userId, 'lowBalance', balance);
        }
    }

    async notifyOrderStatus(order) {
        const template = order.status === 'success' ? 'orderSuccess' : 'orderFailed';
        await this.sendNotification(order.user_id, template, order);
    }

    async sendPromoNotification(promo) {
        // Only send to users who haven't received a promo recently
        const recentPromoLimit = dayjs().subtract(1, 'day');
        const filter = {
            lastActive: 7, // active in last 7 days
            hasOrders: true // has made at least one order
        };

        await this.broadcastToUsers('promo', promo, filter);
    }

    async notifyMaintenance(message) {
        // Notify all users about maintenance
        await this.broadcastToUsers('maintenance', { text: message });
    }

    async notifyPriceUpdate(product) {
        // Notify users who have bought this product before
        const buyers = new Set(
            db.data.orders
                .filter(o => o.product_id === product.id)
                .map(o => o.user_id)
        );

        for (const userId of buyers) {
            await this.sendNotification(userId, 'productUpdate', product);
        }
    }
}

module.exports = new NotificationService();