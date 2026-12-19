// Minimal Razorpay client using the REST API directly (no SDK needed).
// Docs: https://razorpay.com/docs/api/
const crypto = require('crypto');
const config = require('./config');

function authHeader() {
  const raw = `${config.razorpayKeyId}:${config.razorpayKeySecret}`;
  return 'Basic ' + Buffer.from(raw).toString('base64');
}

async function call(method, path, body) {
  const res = await fetch(`${config.razorpayApiBase}${path}`, {
    method,
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const err = new Error(`Razorpay ${method} ${path} failed (${res.status}): ${json?.error?.description || text}`);
    err.status = res.status;
    err.razorpay = json;
    throw err;
  }
  return json;
}

function createOrder({ amount, currency, receipt, notes }) {
  return call('POST', '/orders', { amount, currency, receipt, notes });
}

function fetchPayment(paymentId) {
  return call('GET', `/payments/${encodeURIComponent(paymentId)}`);
}

function fetchOrderPayments(orderId) {
  return call('GET', `/orders/${encodeURIComponent(orderId)}/payments`);
}

function capturePayment(paymentId, amount, currency) {
  return call('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount, currency });
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// Checkout signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret)
function verifyCheckoutSignature(orderId, paymentId, signature) {
  const expected = crypto
    .createHmac('sha256', config.razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  return safeEqualHex(expected, signature);
}

// Webhook signature = HMAC_SHA256(raw_body, webhook_secret)
function verifyWebhookSignature(rawBody, signature) {
  if (!config.razorpayWebhookSecret) return false;
  const expected = crypto.createHmac('sha256', config.razorpayWebhookSecret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}

module.exports = {
  createOrder,
  fetchPayment,
  fetchOrderPayments,
  capturePayment,
  verifyCheckoutSignature,
  verifyWebhookSignature,
};
