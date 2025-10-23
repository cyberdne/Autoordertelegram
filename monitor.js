const express = require('express');
const router = express.Router();
const cacheService = require('../services/cache');
const queueService = require('../services/queue');
const { db } = require('../db');
const os = require('os');

// Basic auth middleware
const auth = (req, res, next) => {
    const key = req.headers['x-api-key'];
    if (key !== process.env.MONITOR_API_KEY) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
};

// System metrics
router.get('/metrics', auth, (req, res) => {
    const metrics = {
        system: {
            uptime: process.uptime(),
            memory: {
                total: os.totalmem(),
                free: os.freemem(),
                used: process.memoryUsage()
            },
            cpu: os.loadavg(),
            platform: os.platform(),
            nodejs: process.version
        },
        database: {
            users: db.data.users.length,
            products: db.data.products.length,
            orders: db.data.orders.length,
            promos: db.data.promos.length
        },
        cache: cacheService.getStats(),
        queues: queueService.getStats(),
        config: {
            payment_gateway: process.env.PAYMENT_GATEWAY || 'manual',
            features: {
                chat: process.env.ENABLE_CHAT !== 'false',
                online_payment: process.env.ENABLE_ONLINE_PAYMENT !== 'false',
                auto_confirm: process.env.ENABLE_AUTO_CONFIRM === 'true',
                auto_sync: process.env.ENABLE_AUTO_SYNC !== 'false'
            }
        }
    };
    
    res.json(metrics);
});

// Health check with detailed status
router.get('/health', auth, (req, res) => {
    const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        components: {
            database: {
                status: 'ok',
                last_write: db.data.lastWrite || null
            },
            queue: {
                status: queueService.orderQueue.length < 100 ? 'ok' : 'warning',
                pending_orders: queueService.orderQueue.length
            },
            cache: {
                status: 'ok',
                hit_rate: cacheService.getStats().hitRate
            }
        }
    };

    // Check if any component is not ok
    if (Object.values(health.components).some(c => c.status !== 'ok')) {
        health.status = 'warning';
    }

    res.json(health);
});

// Recent orders with pagination
router.get('/orders', auth, (req, res) => {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const orders = db.data.orders
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .slice((page - 1) * limit, page * limit);
    
    res.json({
        orders,
        pagination: {
            page,
            limit,
            total: db.data.orders.length,
            pages: Math.ceil(db.data.orders.length / limit)
        }
    });
});

module.exports = router;