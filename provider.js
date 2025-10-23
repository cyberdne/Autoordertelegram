const axios = require('axios');
const logger = require('./logger');
const { db } = require('./db');

class Provider {
  constructor() {
    this.axiosInstance = axios.create({
      baseURL: process.env.PROVIDER_API_URL || '',
      timeout: 10000,
      headers: {
        'Authorization': `Bearer ${process.env.PROVIDER_API_KEY || ''}`,
        'User-Agent': process.env.ORDERKUOTA_USER_AGENT || 'AutoOrderTelegram/1.0'
      }
    });

    // Add response interceptor for error handling
    this.axiosInstance.interceptors.response.use(
      response => response,
      error => {
        logger.error(`Provider API error: ${error.message}`);
        if (error.response?.data) {
          logger.error(`Provider API response: ${JSON.stringify(error.response.data)}`);
        }
        throw error;
      }
    );
  }

  async listProducts() {
    if (!process.env.PROVIDER_API_URL) throw new Error('Provider API URL not configured');
    try {
      const resp = await this.axiosInstance.get('/products');
      return resp.data;
    } catch (e) {
      logger.error('Provider listProducts failed: ' + e.message);
      throw e;
    }
  }

  async checkPrice(productId) {
    try {
      const resp = await this.axiosInstance.get(`/products/${productId}/price`);
      return resp.data;
    } catch (e) {
      logger.error(`Failed to check price for ${productId}: ${e.message}`);
      throw e;
    }
  }

  async placeOrder(orderData) {
    try {
      const resp = await this.axiosInstance.post('/orders', orderData);
      return resp.data;
    } catch (e) {
      logger.error(`Failed to place order: ${e.message}`);
      throw e;
    }
  }

  async checkOrderStatus(orderId) {
    try {
      const resp = await this.axiosInstance.get(`/orders/${orderId}`);
      return resp.data;
    } catch (e) {
      logger.error(`Failed to check order ${orderId}: ${e.message}`);
      throw e;
    }
  }

  async syncProducts() {
    try {
      const products = await this.listProducts();
      const margin = Number(process.env.DEFAULT_PROFIT_MARGIN) || 10;

      // Update local product database
      for (const p of products) {
        const existingProduct = db.data.products.find(
          ep => ep.provider_id === p.id
        );

        const productData = {
          provider_id: p.id,
          name: p.name,
          description: p.description,
          category: p.category,
          base_price: p.price,
          price: Math.ceil(p.price * (1 + margin/100)),
          stock: p.stock,
          published: true,
          updated_at: new Date().toISOString()
        };

        if (existingProduct) {
          Object.assign(existingProduct, productData);
        } else {
          db.data.products.push({
            id: `P-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            created_at: new Date().toISOString(),
            ...productData
          });
        }
      }

      await db.write();
      logger.success(`Synced ${products.length} products from provider`);
      return products;
    } catch (e) {
      logger.error(`Failed to sync products: ${e.message}`);
      throw e;
    }
  }
}

// Create singleton instance
const provider = new Provider();

module.exports = provider;