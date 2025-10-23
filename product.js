const { db } = require('../db');
const provider = require('../provider');
const cacheService = require('./cache');
const logger = require('../logger');

class ProductService {
    constructor() {
        this.CACHE_PREFIX = 'product:';
        this.CATEGORY_CACHE_KEY = 'product:categories';
    }

    async getProduct(productId) {
        // Try cache first
        const cached = await cacheService.get(`${this.CACHE_PREFIX}${productId}`);
        if (cached) return cached;

        const product = db.data.products.find(p => p.id === productId);
        if (product) {
            await cacheService.set(`${this.CACHE_PREFIX}${productId}`, product);
        }
        return product;
    }

    async listProducts(filter = {}) {
        let products = db.data.products;

        // Apply filters
        if (filter.published !== undefined) {
            products = products.filter(p => p.published === filter.published);
        }
        if (filter.category) {
            products = products.filter(p => p.category === filter.category);
        }
        if (filter.minPrice) {
            products = products.filter(p => p.price >= filter.minPrice);
        }
        if (filter.maxPrice) {
            products = products.filter(p => p.price <= filter.maxPrice);
        }

        // Sort products
        if (filter.sort) {
            const [field, order] = filter.sort.split(':');
            products.sort((a, b) => {
                if (order === 'desc') {
                    return b[field] - a[field];
                }
                return a[field] - b[field];
            });
        }

        return products;
    }

    async updateProduct(productId, updates) {
        const product = await this.getProduct(productId);
        if (!product) throw new Error('Product not found');

        // Update product
        Object.assign(product, {
            ...updates,
            updated_at: new Date().toISOString()
        });

        // Update cache
        await cacheService.set(`${this.CACHE_PREFIX}${productId}`, product);

        // Save to DB
        await db.write();
        return product;
    }

    async getCategories() {
        // Try cache first
        const cached = await cacheService.get(this.CATEGORY_CACHE_KEY);
        if (cached) return cached;

        // Get unique categories
        const categories = [...new Set(db.data.products.map(p => p.category))];
        
        // Cache categories
        await cacheService.set(this.CATEGORY_CACHE_KEY, categories);
        
        return categories;
    }

    async updatePrices() {
        const margin = Number(process.env.DEFAULT_PROFIT_MARGIN) || 10;
        let updated = 0;

        for (const product of db.data.products) {
            try {
                const providerPrice = await provider.checkPrice(product.provider_id);
                if (providerPrice && providerPrice.price !== product.base_price) {
                    product.base_price = providerPrice.price;
                    product.price = Math.ceil(providerPrice.price * (1 + margin/100));
                    product.updated_at = new Date().toISOString();
                    updated++;
                }
            } catch (error) {
                logger.error(`Failed to update price for ${product.id}: ${error.message}`);
            }
        }

        if (updated > 0) {
            await db.write();
            // Invalidate product cache
            await cacheService.flush();
        }

        return updated;
    }

    async searchProducts(query) {
        const searchTerms = query.toLowerCase().split(' ');
        return db.data.products.filter(product => {
            const searchText = `${product.name} ${product.category} ${product.id}`.toLowerCase();
            return searchTerms.every(term => searchText.includes(term));
        });
    }
}

module.exports = new ProductService();