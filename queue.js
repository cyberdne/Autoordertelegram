const Queue = require('better-queue');
const logger = require('../logger');
const { db } = require('../db');
const provider = require('../provider');

class QueueService {
    constructor() {
        // Order processing queue
        this.orderQueue = new Queue(async (order, cb) => {
            try {
                logger.info(`Processing order ${order.id}`);
                
                // Check product availability
                const product = await provider.checkPrice(order.product_id);
                if (!product || !product.available) {
                    throw new Error('Product not available');
                }

                // Process order with provider
                const result = await provider.placeOrder({
                    product_id: order.product_id,
                    details: order.details,
                    callback_url: process.env.WEBHOOK_URL
                });

                // Update order status
                order.status = 'processing';
                order.provider_order_id = result.order_id;
                await db.write();

                logger.success(`Order ${order.id} processed successfully`);
                cb(null, result);
            } catch (error) {
                logger.error(`Order ${order.id} processing failed: ${error.message}`);
                
                // Update order status to failed
                order.status = 'failed';
                order.error = error.message;
                await db.write();
                
                cb(error);
            }
        }, {
            maxRetries: 3,
            retryDelay: 5000,
            concurrent: Number(process.env.QUEUE_CONCURRENCY) || 2
        });

        // Product sync queue
        this.syncQueue = new Queue(async (task, cb) => {
            try {
                logger.info('Starting product sync');
                await provider.syncProducts();
                cb(null);
            } catch (error) {
                logger.error(`Product sync failed: ${error.message}`);
                cb(error);
            }
        }, {
            maxRetries: 2,
            retryDelay: 10000
        });

        // Schedule periodic product sync
        if (process.env.ENABLE_AUTO_SYNC !== 'false') {
            const interval = Number(process.env.SYNC_INTERVAL) || 3600000; // 1 hour
            setInterval(() => {
                this.syncQueue.push({});
            }, interval);
            logger.info(`Automatic product sync scheduled every ${interval/1000} seconds`);
        }
    }

    async addOrder(order) {
        return new Promise((resolve, reject) => {
            this.orderQueue.push(order, (err, result) => {
                if (err) reject(err);
                else resolve(result);
            });
        });
    }

    async syncProducts() {
        return new Promise((resolve, reject) => {
            this.syncQueue.push({}, (err) => {
                if (err) reject(err);
                else resolve();
            });
        });
    }

    getStats() {
        return {
            orderQueue: {
                length: this.orderQueue.length,
                running: this.orderQueue.running,
                failed: this.orderQueue.failed
            },
            syncQueue: {
                length: this.syncQueue.length,
                running: this.syncQueue.running,
                failed: this.syncQueue.failed
            }
        };
    }
}

module.exports = new QueueService();