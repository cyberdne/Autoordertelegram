const logger = require('./logger');
const { db } = require('./db');
const { sendToLog } = require('./logChannel');
const axios = require('axios');
const crypto = require('crypto');

// Payment gateway implementations
const gateways = {
  xendit: async (invoice, amount) => {
    const key = process.env.XENDIT_API_KEY;
    if (!key) throw new Error('Xendit API key not configured');
    const resp = await axios.post('https://api.xendit.co/v2/invoices', {
      external_id: invoice.id,
      payer_email: process.env.PAYER_EMAIL || 'no-reply@domain.com',
      description: `Topup ${invoice.id}`,
      amount: amount
    }, { auth: { username: key, password: '' } });
    return { provider: 'xendit', invoice_url: resp.data.invoice_url, invoice_id: resp.data.id };
  },
  
  midtrans: async (invoice, amount) => {
    const key = process.env.MIDTRANS_SERVER_KEY;
    if (!key) throw new Error('Midtrans server key not configured');
    const resp = await axios.post('https://api.midtrans.com/v2/charge', {
      payment_type: 'bank_transfer',
      transaction_details: {
        order_id: invoice.id,
        gross_amount: amount
      },
      customer_details: {
        email: process.env.PAYER_EMAIL || 'no-reply@domain.com'
      }
    }, { headers: { Authorization: `Basic ${Buffer.from(key).toString('base64')}` } });
    return { provider: 'midtrans', invoice_url: resp.data.redirect_url, invoice_id: resp.data.transaction_id };
  },

  tripay: async (invoice, amount) => {
    const key = process.env.TRIPAY_API_KEY;
    if (!key) throw new Error('Tripay API key not configured');
    const resp = await axios.post('https://tripay.co.id/api/transaction/create', {
      method: 'QRIS',
      merchant_ref: invoice.id,
      amount: amount,
      customer_email: process.env.PAYER_EMAIL || 'no-reply@domain.com'
    }, { headers: { Authorization: `Bearer ${key}` } });
    return { provider: 'tripay', invoice_url: resp.data.data.checkout_url, invoice_id: resp.data.data.reference };
  },

  orderkuota: async (invoice, amount) => {
    const key = process.env.ORDERKUOTA_API_KEY;
    if (!key) throw new Error('OrderKuota API key not configured');
    const resp = await axios.post('https://api.orderkuota.com/pay', {
      order_id: invoice.id,
      amount: amount,
      email: process.env.PAYER_EMAIL || 'no-reply@domain.com'
    }, { headers: { 'X-Api-Key': key } });
    return { provider: 'orderkuota', invoice_url: resp.data.payment_url, invoice_id: resp.data.id };
  }
};

// createInvoice: creates invoice record and calls configured gateway
async function createInvoice(userId, amount, method = process.env.PAYMENT_GATEWAY || 'manual') {
  const minAmount = Number(process.env.MIN_TOPUP_AMOUNT) || 5000;
  if (amount < minAmount) throw new Error(`Minimum amount is ${minAmount}`);

  const invId = `INV-${Date.now()}`;
  const inv = { id: invId, type: 'invoice', user_id: userId, amount, method, status: 'pending', created_at: new Date().toISOString() };
  db.data.orders.push(inv);
  await db.write();
  logger.info(`Invoice created ${inv.id} for user ${userId} amount ${amount}`);

  // Get the configured payment gateway and keys
  const gateway = process.env.PAYMENT_GATEWAY || 'xendit';
  const xKey = process.env.XENDIT_API_KEY || (db.data && db.data.config && db.data.config.xendit_key);
  const mKey = process.env.MIDTRANS_SERVER_KEY || (db.data && db.data.config && db.data.config.midtrans_key);
  const tKey = process.env.TRIPAY_API_KEY || (db.data && db.data.config && db.data.config.tripay_key);
  const oKey = process.env.ORDERKUOTA_API_KEY || (db.data && db.data.config && db.data.config.orderkuota_key);
  
  // Handle different payment gateways
  if (method === gateway || method === 'xendit') {
    if (!xKey) {
      logger.warn('Xendit key not configured');
      return inv;
    }
    try {
      const externalId = invId;
      const payerEmail = process.env.PAYER_EMAIL || (db.data.config && db.data.config.payer_email) || 'no-reply@yourdomain.com';
      const resp = await axios.post('https://api.xendit.co/v2/invoices', {
        external_id: externalId,
        payer_email: payerEmail,
        description: `Topup ${invId}`,
        amount: amount
      }, {
        auth: { username: xKey, password: '' }
      });
      inv.gateway = { provider: 'xendit', invoice_id: resp.data.id, external_id: externalId, invoice_url: resp.data.invoice_url };
      await db.write();
      logger.info(`Created Xendit invoice ${resp.data.id} for ${invId}`);
      return inv;
    } catch (e) {
      logger.error('Failed to create Xendit invoice: ' + e.message);
      return inv;
    }
  }

  // manual fallback
  return inv;
}

// generatePaymentLink: returns gateway URL if available, otherwise instruct admin to confirm
function generatePaymentLink(invoice) {
  if (invoice && invoice.gateway && invoice.gateway.invoice_url) return invoice.gateway.invoice_url;
  throw new Error('Payment gateway URL not available. Configure gateway and create invoice with gateway method.');
}

// confirmInvoice: mark invoice done and credit user
async function confirmInvoice(invoiceId) {
  const inv = db.data.orders.find(o => (o.id === invoiceId || (o.gateway && o.gateway.invoice_id === invoiceId) || (o.gateway && o.gateway.external_id === invoiceId)) && o.type === 'invoice');
  if (!inv) throw new Error('Invoice not found');
  if (inv.status === 'done') return inv;
  inv.status = 'done';
  const user = db.data.users.find(u => u.id === inv.user_id);
  if (user) user.balance = (user.balance || 0) + (inv.amount || 0);
  await db.write();
  logger.success(`Invoice ${invoiceId} confirmed and credited`);
  await sendToLog(`💰 Invoice ${invoiceId} confirmed for user ${inv.user_id} amount ${inv.amount}`);
  return inv;
}

// Webhook handler for different payment gateways
const webhookHandlers = {
  xendit: (body) => ({
    invoiceId: body.external_id,
    status: body.status,
    amount: body.amount,
    paid: body.status?.toLowerCase() === 'paid'
  }),

  midtrans: (body) => ({
    invoiceId: body.order_id,
    status: body.transaction_status,
    amount: body.gross_amount,
    paid: ['capture', 'settlement', 'settled'].includes(body.transaction_status?.toLowerCase())
  }),

  tripay: (body) => ({
    invoiceId: body.merchant_ref,
    status: body.status,
    amount: body.amount,
    paid: body.status?.toLowerCase() === 'paid'
  }),

  orderkuota: (body) => ({
    invoiceId: body.order_id,
    status: body.status,
    amount: body.amount,
    paid: body.status?.toLowerCase() === 'success'
  })
};

// Verify webhook signatures
function verifyWebhookSignature(body, headers) {
  const gateway = process.env.PAYMENT_GATEWAY?.toLowerCase() || 'xendit';
  const secret = process.env.WEBHOOK_SECRET;

  if (!secret) return true; // Skip verification if no secret configured

  const signature = headers['x-callback-signature'] || 
                   headers['x-webhook-signature'] || 
                   headers['signature_key'] ||
                   headers['x-hub-signature'];

  if (!signature) return false;

  // Calculate expected signature based on gateway
  let expected;
  switch (gateway) {
    case 'xendit':
      expected = crypto.createHmac('sha256', secret)
        .update(JSON.stringify(body))
        .digest('hex');
      break;
    case 'midtrans':
      const orderId = body.order_id || '';
      const statusCode = String(body.status_code || '');
      const grossAmount = String(body.gross_amount || '');
      expected = crypto.createHash('sha512')
        .update(orderId + statusCode + grossAmount + secret)
        .digest('hex');
      break;
    default:
      expected = signature; // Direct comparison for other gateways
  }

  return signature === expected;
}

// handleWebhook: process webhooks from any configured gateway
async function handleWebhook(body) {
  if (!body) throw new Error('Invalid webhook payload');
  
  const gateway = process.env.PAYMENT_GATEWAY?.toLowerCase() || 'xendit';
  const handler = webhookHandlers[gateway];
  if (!handler) throw new Error(`No webhook handler for gateway ${gateway}`);

  const result = handler(body);
  if (!result.invoiceId) throw new Error('Could not determine invoice ID from webhook');

  // Log webhook event
  logger.info(`Webhook received from ${gateway}: ${JSON.stringify(result)}`);
  
  // Auto-confirm if payment successful
  if (result.paid) {
    try {
      const inv = await confirmInvoice(result.invoiceId);
      await sendToLog(`💰 Payment confirmed via ${gateway} webhook: ${result.invoiceId}`);
      return inv;
    } catch (e) {
      logger.error(`Failed to confirm invoice ${result.invoiceId}: ${e.message}`);
      throw e;
    }
  }

  return null;
}

// verify midtrans signature (body and serverKey) - returns true/false
function verifyMidtransSignature(body, serverKey, providedSignature) {
  // midtrans may send signature_key in body or header; compute sha512(order_id + status_code + gross_amount + server_key)
  try {
    const orderId = body.order_id || '';
    const statusCode = String(body.status_code || '');
    const grossAmount = String(body.gross_amount || '');
    const expected = crypto.createHash('sha512').update(orderId + statusCode + grossAmount + serverKey).digest('hex');
    return expected === providedSignature;
  } catch (e) {
    return false;
  }
}

module.exports = { createInvoice, confirmInvoice, generatePaymentLink, handleWebhook };
