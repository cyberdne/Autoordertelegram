const express = require('express');
const bodyParser = require('body-parser');
const rateLimit = require('express-rate-limit');
const logger = require('./logger');
const payment = require('./payment');
const { db } = require('./db');

const app = express();

// Basic security middleware
app.set('trust proxy', 1);
app.use(bodyParser.json());

// Rate limiting
const limiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: Number(process.env.API_RATE_LIMIT) || 60,
  message: { error: 'Too many requests' }
});
app.use(limiter);

// Health check endpoint
app.get('/healthz', (req, res) => res.json({ 
  ok: true, 
  env: process.env.NODE_ENV,
  gateway: process.env.PAYMENT_GATEWAY || 'manual'
}));

// Payment gateway webhooks
app.post('/webhook/:gateway', async (req, res) => {
  const gateway = req.params.gateway;
  try {
    const payload = req.body;
    logger.info(`${gateway} webhook received: ${JSON.stringify(payload)}`);

    // Verify webhook signature
    if (!payment.verifyWebhookSignature(payload, req.headers)) {
      logger.warn(`Invalid ${gateway} webhook signature`);
      return res.status(403).json({ error: 'Invalid signature' });
    }

    const resp = await payment.handleWebhook(payload);
    res.status(200).json({ ok: true, result: resp });
  } catch (e) {
    logger.error(`${gateway} webhook error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

function startServer(port = process.env.WEBHOOK_PORT || 3000) {
  // Apply security middleware
  if (process.env.API_RATE_LIMIT) {
    const rateLimit = Number(process.env.API_RATE_LIMIT) || 60;
    app.set('trust proxy', 1);
    // Basic rate limiting
    const requests = {};
    app.use((req, res, next) => {
      const ip = req.ip;
      const now = Date.now();
      requests[ip] = requests[ip] || { count: 0, reset: now + 60000 };
      if (now > requests[ip].reset) {
        requests[ip] = { count: 1, reset: now + 60000 };
      } else if (requests[ip].count >= rateLimit) {
        return res.status(429).json({ error: 'Too many requests' });
      } else {
        requests[ip].count++;
      }
      next();
    });
  }

  // Apply webhook secret verification if configured
  const webhookSecret = process.env.WEBHOOK_SECRET;
  if (webhookSecret) {
    app.use('/webhook/*', (req, res, next) => {
      const signature = req.headers['x-webhook-signature'] || req.headers['x-hub-signature'];
      if (!signature || signature !== webhookSecret) {
        return res.status(403).json({ error: 'Invalid signature' });
      }
      next();
    });
  }

  return app.listen(port, () => {
    logger.success(`Webhook server listening on port ${port}`);
    if (process.env.WEBHOOK_URL) {
      logger.info(`Webhook URL: ${process.env.WEBHOOK_URL}`);
    }
  });
}

module.exports = { startServer };
