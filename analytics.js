const { db } = require('../db');
const logger = require('./logger');
const dayjs = require('dayjs');

class Analytics {
    constructor() {
        this.metrics = {
            users: new Map(),
            products: new Map(),
            orders: new Map(),
            sessions: new Map()
        };
        
        // Initialize analytics collection
        this.initializeMetrics();
        
        // Schedule daily report
        if (process.env.ENABLE_DAILY_REPORT === 'true') {
            setInterval(() => this.generateDailyReport(), 24 * 60 * 60 * 1000);
        }
    }

    async initializeMetrics() {
        // Track user metrics
        db.data.users.forEach(user => {
            this.metrics.users.set(user.id, {
                registered: user.created_at,
                lastActive: user.last_active || user.created_at,
                totalOrders: 0,
                totalSpent: 0,
                preferredCategory: null,
                interactions: 0
            });
        });

        // Track product metrics
        db.data.products.forEach(product => {
            this.metrics.products.set(product.id, {
                views: 0,
                orders: 0,
                revenue: 0,
                lastOrdered: null
            });
        });

        // Analyze historical orders
        db.data.orders.forEach(order => {
            this.trackOrder(order);
        });
    }

    trackUserAction(userId, action, data = {}) {
        let userMetrics = this.metrics.users.get(userId);
        if (!userMetrics) {
            userMetrics = {
                registered: new Date().toISOString(),
                lastActive: new Date().toISOString(),
                totalOrders: 0,
                totalSpent: 0,
                preferredCategory: null,
                interactions: 0
            };
            this.metrics.users.set(userId, userMetrics);
        }

        userMetrics.lastActive = new Date().toISOString();
        userMetrics.interactions++;

        // Track session
        const sessionKey = `${userId}-${dayjs().format('YYYY-MM-DD')}`;
        let session = this.metrics.sessions.get(sessionKey) || {
            actions: [],
            startTime: new Date().toISOString()
        };
        session.actions.push({ action, timestamp: new Date().toISOString(), ...data });
        this.metrics.sessions.set(sessionKey, session);
    }

    trackOrder(order) {
        // Update user metrics
        const userMetrics = this.metrics.users.get(order.user_id);
        if (userMetrics) {
            userMetrics.totalOrders++;
            userMetrics.totalSpent += order.amount;

            // Update preferred category
            if (order.product_id) {
                const product = db.data.products.find(p => p.id === order.product_id);
                if (product) {
                    const categories = userMetrics.categories || {};
                    categories[product.category] = (categories[product.category] || 0) + 1;
                    userMetrics.categories = categories;
                    userMetrics.preferredCategory = Object.entries(categories)
                        .sort((a, b) => b[1] - a[1])[0][0];
                }
            }
        }

        // Update product metrics
        if (order.product_id) {
            const productMetrics = this.metrics.products.get(order.product_id);
            if (productMetrics) {
                productMetrics.orders++;
                productMetrics.revenue += order.amount;
                productMetrics.lastOrdered = order.created_at;
            }
        }

        // Track daily orders
        const dateKey = dayjs(order.created_at).format('YYYY-MM-DD');
        const dailyOrders = this.metrics.orders.get(dateKey) || {
            count: 0,
            total: 0,
            products: new Map()
        };
        dailyOrders.count++;
        dailyOrders.total += order.amount;
        if (order.product_id) {
            dailyOrders.products.set(
                order.product_id,
                (dailyOrders.products.get(order.product_id) || 0) + 1
            );
        }
        this.metrics.orders.set(dateKey, dailyOrders);
    }

    async generateDailyReport() {
        const yesterday = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
        const dailyMetrics = this.metrics.orders.get(yesterday) || {
            count: 0,
            total: 0,
            products: new Map()
        };

        // Get top products
        const topProducts = Array.from(dailyMetrics.products.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(([productId, count]) => {
                const product = db.data.products.find(p => p.id === productId);
                return `${product ? product.name : productId}: ${count} orders`;
            });

        // Get active users
        const activeUsers = Array.from(this.metrics.sessions.entries())
            .filter(([key]) => key.endsWith(yesterday))
            .length;

        const report = {
            date: yesterday,
            metrics: {
                orders: dailyMetrics.count,
                revenue: dailyMetrics.total,
                activeUsers,
                topProducts,
                averageOrderValue: dailyMetrics.count > 0 ? 
                    dailyMetrics.total / dailyMetrics.count : 0
            }
        };

        // Save report to database
        if (!db.data.analytics) db.data.analytics = [];
        db.data.analytics.push(report);
        await db.write();

        // Send report to admin channel
        if (process.env.ADMIN_CHANNEL) {
            const { Telegram } = require('telegraf');
            const telegram = new Telegram(process.env.BOT_NOTIF_TOKEN);
            
            const message = `📊 Daily Report (${yesterday})\n\n` +
                `Orders: ${report.metrics.orders}\n` +
                `Revenue: ${report.metrics.revenue}\n` +
                `Active Users: ${report.metrics.activeUsers}\n` +
                `Avg Order Value: ${report.metrics.averageOrderValue}\n\n` +
                `Top Products:\n${topProducts.join('\n')}`;

            try {
                await telegram.sendMessage(process.env.ADMIN_CHANNEL, message);
            } catch (e) {
                logger.error('Failed to send daily report:', e);
            }
        }

        return report;
    }

    getUserInsights(userId) {
        const metrics = this.metrics.users.get(userId);
        if (!metrics) return null;

        return {
            userId,
            metrics,
            insights: {
                engagement: this.calculateEngagementScore(metrics),
                loyalty: this.calculateLoyaltyScore(metrics),
                value: this.calculateCustomerValue(metrics)
            }
        };
    }

    getProductInsights(productId) {
        const metrics = this.metrics.products.get(productId);
        if (!metrics) return null;

        return {
            productId,
            metrics,
            insights: {
                popularity: this.calculatePopularityScore(metrics),
                performance: this.calculatePerformanceScore(metrics)
            }
        };
    }

    private calculateEngagementScore(metrics) {
        const daysSinceRegistration = dayjs().diff(dayjs(metrics.registered), 'day');
        return (metrics.interactions / daysSinceRegistration) * 100;
    }

    private calculateLoyaltyScore(metrics) {
        const daysSinceRegistration = dayjs().diff(dayjs(metrics.registered), 'day');
        return (metrics.totalOrders / daysSinceRegistration) * 100;
    }

    private calculateCustomerValue(metrics) {
        const daysSinceRegistration = dayjs().diff(dayjs(metrics.registered), 'day');
        return metrics.totalSpent / (daysSinceRegistration || 1);
    }

    private calculatePopularityScore(metrics) {
        return (metrics.views * 0.3) + (metrics.orders * 0.7);
    }

    private calculatePerformanceScore(metrics) {
        return (metrics.revenue / (metrics.views || 1)) * 100;
    }
}

module.exports = new Analytics();