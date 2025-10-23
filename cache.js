const NodeCache = require('node-cache');
const logger = require('../logger');

class CacheService {
    constructor() {
        this.cache = new NodeCache({
            stdTTL: Number(process.env.CACHE_TTL) || 300, // 5 minutes default
            checkperiod: 120,
            useClones: false
        });

        // Cache statistics
        this.stats = {
            hits: 0,
            misses: 0,
            keys: 0
        };
    }

    async get(key) {
        const value = this.cache.get(key);
        if (value === undefined) {
            this.stats.misses++;
            return null;
        }
        this.stats.hits++;
        return value;
    }

    async set(key, value, ttl = undefined) {
        this.cache.set(key, value, ttl);
        this.stats.keys = this.cache.keys().length;
    }

    async del(key) {
        this.cache.del(key);
        this.stats.keys = this.cache.keys().length;
    }

    async flush() {
        this.cache.flushAll();
        this.stats.keys = 0;
    }

    getStats() {
        return {
            ...this.stats,
            hitRate: this.stats.hits / (this.stats.hits + this.stats.misses) || 0
        };
    }
}

module.exports = new CacheService();