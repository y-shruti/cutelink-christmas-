// CuteLink Christmas & New Year Maker — HTTP server (no external dependencies; Node 18+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const rzp = require('./razorpay');
const TEMPLATE_IDS = require('./templates');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MUSIC_IDS = ['none', 'jingle-bells', 'we-wish-you', 'deck-the-halls', 'silent-night', 'auld-lang-syne', 'o-christmas-tree'];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes) => crypto.randomBytes(bytes).toString('base64url');

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? headers['Content-Type'] || 'application/octet-stream' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 256 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
}

// Simple fixed-window rate limiter (per process).
const buckets = new Map();
function rateLimit(req, key, max, windowMs) {
  const id = `${key}:${clientIp(req)}`;
  const now = Date.now();
  const b = buckets.get(id);
  if (!b || now > b.reset) { buckets.set(id, { count: 1, reset: now + windowMs }); return; }
  b.count += 1;
  if (b.count > max) throw new HttpError(429, 'Too many requests. Please try again a little later.');
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60_000).unref();

function baseUrl(req) {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0] || (req.socket.encrypted ? 'https' : 'http');
  return `${proto}://${req.headers.host}`;
}

const shareUrlFor = (req, card) => (card.share_token ? `${baseUrl(req)}/c/${card.share_token}` : null);

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max);

function validateContent(content) {
  if (content == null) return {};
  if (typeof content !== 'object' || Array.isArray(content)) throw new HttpError(400, 'content must be an object');
  const out = {};
  const keys = Object.keys(content);
  if (keys.length > 120) throw new HttpError(400, 'Too many fields');
  for (const k of keys) {
    if (!/^p[1-6]\.[a-z0-9_]{1,32}$/.test(k)) throw new HttpError(400, `Invalid field: ${k}`);
    const v = content[k];
    if (Array.isArray(v)) {
      if (v.length > 16) throw new HttpError(400, `Too many items in ${k}`);
      out[k] = v.map((x) => cleanText(x, 600));
    } else {
      out[k] = cleanText(v, 4000);
    }
  }
  if (JSON.stringify(out).length > 80_000) throw new HttpError(400, 'Card content too large');
  return out;
}

function draftView(card) {
  return {
    id: card.id,
    template_id: card.template_id,
    sender_name: card.sender_name,
    receiver_name: card.receiver_name,
    music: card.music,
    content: card.content || {},
    photos: (card.photos || []).map((p) => ({ id: p.id, w: p.w, h: p.h })),
    payment_status: card.payment_status,
    publication_status: card.publication_status,
    created_at: card.created_at,
  };
}

// Public view never includes ids, tokens, payment data or timestamps beyond the publish date.
function publicView(card) {
  return {
    template_id: card.template_id,
    sender_name: card.sender_name,
    receiver_name: card.receiver_name,
    music: card.music,
    content: card.content || {},
    photos: (card.photos || []).map((p) => ({ id: p.id, w: p.w, h: p.h })),
  };
}

/* ------------------------------------------------------------------ */
/* Ownership                                                           */
/* ------------------------------------------------------------------ */
async function loadOwnedCard(req, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Card not found');
  const card = await db.getCard(id);
  const token = req.headers['x-edit-token'];
  if (!card || typeof token !== 'string') throw new HttpError(404, 'Card not found');
  const a = Buffer.from(sha256(token));
  const b = Buffer.from(card.edit_token_hash || '');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'Card not found');
  return card;
}

/* ------------------------------------------------------------------ */
/* Publishing (only ever called after server-side payment verification) */
/* ------------------------------------------------------------------ */
async function publishCard(card, payment) {
  const share = randomToken(12);
  let updated;
  try {
    updated = await db.updateCard(
      card.id,
      {
        publication_status: 'published',
        payment_status: 'paid',
        payment_id: payment.id,
        share_token: share,
        published_at: new Date().toISOString(),
      },
      { publication_status: 'draft' } // atomic guard: only a draft can be published, exactly once
    );
  } catch (e) {
    if (e.status === 409 || /23505|duplicate/i.test(e.body || e.message)) {
      throw new HttpError(409, 'This payment has already been used for another card.');
    }
    throw e;
  }
  await db.upsertPayment({
    razorpay_order_id: payment.order_id,
    razorpay_payment_id: payment.id,
    card_id: card.id,
    status: payment.status,
    amount: payment.amount,
    currency: payment.currency,
    method: payment.method || null,
  }).catch((e) => console.error('payment log failed', e.message));

  if (updated) return updated;
  // Someone else (webhook / parallel request) published it first — return the stored state.
  return db.getCard(card.id);
}

function paymentMatchesCard(payment, card) {
  return (
    payment &&
    payment.order_id === card.razorpay_order_id &&
    Number(payment.amount) === Number(card.amount_paise) &&
    String(payment.currency).toUpperCase() === String(config.currency).toUpperCase()
  );
}

// Takes a payment entity fetched from Razorpay and settles the card accordingly.
async function settlePayment(card, payment) {
  if (!paymentMatchesCard(payment, card)) throw new HttpError(400, 'Payment does not match this card.');

  if (payment.status === 'authorized') {
    try {
      payment = await rzp.capturePayment(payment.id, payment.amount, payment.currency);
    } catch (e) {
      // Already captured elsewhere (auto-capture) or a transient error — re-fetch the truth.
      payment = await rzp.fetchPayment(payment.id);
    }
  }

  if (payment.status === 'captured') {
    const published = await publishCard(card, payment);
    return { state: 'published', card: published };
  }
  if (payment.status === 'failed') {
    await db.updateCard(card.id, { payment_status: 'failed' }, { publication_status: 'draft' });
    return { state: 'failed' };
  }
  await db.updateCard(card.id, { payment_status: 'pending' }, { publication_status: 'draft' });
  return { state: 'pending' };
}

/* ------------------------------------------------------------------ */
/* API routes                                                          */
/* ------------------------------------------------------------------ */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

route('GET', /^\/api\/config$/, async () => ({
  brand: config.brandName,
  amount: config.pricePaise,
  currency: config.currency,
  paymentsEnabled: config.paymentsEnabled,
  razorpayKeyId: config.razorpayKeyId || null, // the key id is public by design; the secret never leaves the server
  templates: TEMPLATE_IDS,
}));

// Create a draft card. Returns a secret edit token that only the creator holds.
route('POST', /^\/api\/cards$/, async (req) => {
  rateLimit(req, 'create', 30, 60 * 60 * 1000);
  const body = await readJson(req);
  if (!TEMPLATE_IDS.includes(body.template_id)) throw new HttpError(400, 'Unknown template');
  const editToken = randomToken(32);
  const now = new Date().toISOString();
  const card = await db.createCard({
    id: crypto.randomUUID(),
    template_id: body.template_id,
    sender_name: cleanText(body.sender_name, 60),
    receiver_name: cleanText(body.receiver_name, 60),
    music: MUSIC_IDS.includes(body.music) ? body.music : 'jingle-bells',
    content: validateContent(body.content),
    photos: [],
    edit_token_hash: sha256(editToken),
    payment_status: 'unpaid',
    publication_status: 'draft',
    amount_paise: config.pricePaise,
    created_at: now,
    updated_at: now,
  });
  return { status: 201, body: { card: draftView(card), editToken } };
});

route('GET', /^\/api\/cards\/([^/]+)$/, async (req, [id]) => {
  const card = await loadOwnedCard(req, id);
  return { card: draftView(card), shareUrl: shareUrlFor(req, card) };
});

route('PUT', /^\/api\/cards\/([^/]+)$/, async (req, [id]) => {
  const card = await loadOwnedCard(req, id);
  if (card.publication_status !== 'draft') throw new HttpError(409, 'Published cards can no longer be edited.');
  const body = await readJson(req);
  const patch = {};
  if ('template_id' in body) {
    if (!TEMPLATE_IDS.includes(body.template_id)) throw new HttpError(400, 'Unknown template');
    patch.template_id = body.template_id;
  }
  if ('sender_name' in body) patch.sender_name = cleanText(body.sender_name, 60);
  if ('receiver_name' in body) patch.receiver_name = cleanText(body.receiver_name, 60);
  if ('music' in body) patch.music = MUSIC_IDS.includes(body.music) ? body.music : 'none';
  if ('content' in body) {
    const content = validateContent(body.content);
    const known = new Set((card.photos || []).map((p) => p.id));
    for (const [k, v] of Object.entries(content)) {
      if (k.endsWith('.photos') && Array.isArray(v)) content[k] = v.filter((pid) => known.has(pid));
    }
    patch.content = content;
  }
  const updated = await db.updateCard(card.id, patch, { publication_status: 'draft' });
  if (!updated) throw new HttpError(409, 'Published cards can no longer be edited.');
  return { card: draftView(updated) };
});

const IMAGE_TYPES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP',
};

route('POST', /^\/api\/cards\/([^/]+)\/photos$/, async (req, [id]) => {
  rateLimit(req, 'upload', 200, 60 * 60 * 1000);
  const card = await loadOwnedCard(req, id);
  if (card.publication_status !== 'draft') throw new HttpError(409, 'Published cards can no longer be edited.');
  if ((card.photos || []).length >= config.maxPhotosPerCard) throw new HttpError(400, `You can add up to ${config.maxPhotosPerCard} photos.`);
  const type = (req.headers['content-type'] || '').split(';')[0].trim();
  if (!IMAGE_TYPES[type]) throw new HttpError(415, 'Please upload a JPEG, PNG or WebP image.');
  const buf = await readBody(req, config.maxPhotoBytes);
  if (!IMAGE_TYPES[type](buf)) throw new HttpError(415, 'That file does not look like a valid image.');
  const photoId = randomToken(9);
  const ext = type.split('/')[1].replace('jpeg', 'jpg');
  const objectPath = `${card.id}/${photoId}.${ext}`;
  await db.putPhoto(objectPath, buf, type);
  const w = parseInt(req.headers['x-image-width'] || '0', 10) || null;
  const h = parseInt(req.headers['x-image-height'] || '0', 10) || null;
  const photos = [...(card.photos || []), { id: photoId, path: objectPath, type, bytes: buf.length, w, h }];
  const updated = await db.updateCard(card.id, { photos }, { publication_status: 'draft' });
  if (!updated) { await db.deletePhoto(objectPath); throw new HttpError(409, 'Published cards can no longer be edited.'); }
  return { status: 201, body: { photo: { id: photoId, w, h } } };
});

route('DELETE', /^\/api\/cards\/([^/]+)\/photos\/([A-Za-z0-9_-]+)$/, async (req, [id, pid]) => {
  const card = await loadOwnedCard(req, id);
  if (card.publication_status !== 'draft') throw new HttpError(409, 'Published cards can no longer be edited.');
  const photo = (card.photos || []).find((p) => p.id === pid);
  if (!photo) throw new HttpError(404, 'Photo not found');
  const content = { ...(card.content || {}) };
  for (const k of Object.keys(content)) if (Array.isArray(content[k])) content[k] = content[k].filter((x) => x !== pid);
  await db.updateCard(card.id, { photos: card.photos.filter((p) => p.id !== pid), content }, { publication_status: 'draft' });
  await db.deletePhoto(photo.path).catch(() => {});
  return { ok: true };
});

route('GET', /^\/api\/cards\/([^/]+)\/photos\/([A-Za-z0-9_-]+)$/, async (req, [id, pid]) => {
  const card = await loadOwnedCard(req, id);
  return servePhoto(card, pid, 'private, max-age=300');
});

async function servePhoto(card, pid, cache) {
  const photo = (card.photos || []).find((p) => p.id === pid);
  if (!photo) throw new HttpError(404, 'Photo not found');
  const file = await db.getPhoto(photo.path);
  if (!file) throw new HttpError(404, 'Photo not found');
  return { raw: file.buffer, headers: { 'Content-Type': file.contentType, 'Cache-Control': cache, 'Content-Disposition': 'inline' } };
}

// Step 1 of payment: create (or reuse) a Razorpay order bound to this card.
route('POST', /^\/api\/cards\/([^/]+)\/order$/, async (req, [id]) => {
  if (!config.paymentsEnabled) throw new HttpError(503, 'Payments are not configured on this server yet.');
  rateLimit(req, 'order', 40, 60 * 60 * 1000);
  const card = await loadOwnedCard(req, id);
  if (card.publication_status === 'published') return { state: 'published', shareUrl: shareUrlFor(req, card) };
  if (!card.receiver_name || !card.sender_name) throw new HttpError(400, 'Please add both names before unlocking your card.');

  let orderId = card.razorpay_order_id;
  const amount = config.pricePaise;
  if (!orderId || Number(card.amount_paise) !== amount) {
    const order = await rzp.createOrder({
      amount,
      currency: config.currency,
      receipt: `card_${card.id.slice(0, 30)}`,
      notes: { card_id: card.id, template: card.template_id },
    });
    orderId = order.id;
    await db.updateCard(card.id, { razorpay_order_id: orderId, amount_paise: amount, payment_status: 'created' }, { publication_status: 'draft' });
    await db.upsertPayment({ razorpay_order_id: orderId, card_id: card.id, status: 'created', amount, currency: config.currency });
  }
  return {
    state: 'order',
    order: { id: orderId, amount, currency: config.currency },
    keyId: config.razorpayKeyId,
    name: config.brandName,
    description: 'Christmas & New Year card — unlock & publish',
  };
});

// Step 2 of payment: verify the checkout signature AND the payment status with Razorpay's API.
route('POST', /^\/api\/cards\/([^/]+)\/verify$/, async (req, [id]) => {
  if (!config.paymentsEnabled) throw new HttpError(503, 'Payments are not configured on this server yet.');
  rateLimit(req, 'verify', 60, 60 * 60 * 1000);
  const card = await loadOwnedCard(req, id);
  if (card.publication_status === 'published') return { state: 'published', shareUrl: shareUrlFor(req, card) };

  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = await readJson(req);
  if (!orderId || !paymentId || !signature) throw new HttpError(400, 'Missing payment details.');
  if (orderId !== card.razorpay_order_id) throw new HttpError(400, 'This payment belongs to a different order.');
  if (!rzp.verifyCheckoutSignature(orderId, paymentId, String(signature))) {
    throw new HttpError(400, 'Payment signature could not be verified.');
  }
  const payment = await rzp.fetchPayment(paymentId);
  const result = await settlePayment(card, payment);
  if (result.state === 'published') return { state: 'published', shareUrl: shareUrlFor(req, result.card) };
  return { state: result.state };
});

// Polling endpoint for pending payments. Also reconciles with Razorpay directly.
route('GET', /^\/api\/cards\/([^/]+)\/status$/, async (req, [id]) => {
  let card = await loadOwnedCard(req, id);
  if (card.publication_status === 'draft' && card.razorpay_order_id && config.paymentsEnabled && ['pending', 'created', 'failed'].includes(card.payment_status)) {
    try {
      const list = await rzp.fetchOrderPayments(card.razorpay_order_id);
      const items = list?.items || [];
      const good = items.find((p) => p.status === 'captured' && paymentMatchesCard(p, card))
        || items.find((p) => p.status === 'authorized' && paymentMatchesCard(p, card));
      if (good) { await settlePayment(card, good); card = await db.getCard(card.id); }
    } catch (e) { console.error('reconcile failed', e.message); }
  }
  return {
    publication_status: card.publication_status,
    payment_status: card.payment_status,
    shareUrl: shareUrlFor(req, card),
  };
});

// Razorpay webhook (configure in Dashboard → Webhooks: payment.captured, order.paid, payment.failed).
route('POST', /^\/api\/webhooks\/razorpay$/, async (req) => {
  const raw = await readBody(req, 512 * 1024);
  const sig = req.headers['x-razorpay-signature'];
  if (!rzp.verifyWebhookSignature(raw, String(sig || ''))) throw new HttpError(400, 'Invalid webhook signature');
  const event = JSON.parse(raw.toString('utf8'));
  const payment = event?.payload?.payment?.entity;
  if (!payment?.order_id) return { ok: true };
  const card = await db.getCardByOrderId(payment.order_id);
  if (!card || card.publication_status === 'published') return { ok: true };
  if (event.event === 'payment.captured' || event.event === 'order.paid' || event.event === 'payment.authorized') {
    // Re-fetch from the API rather than trusting the payload alone.
    const fresh = await rzp.fetchPayment(payment.id);
    await settlePayment(card, fresh).catch((e) => console.error('webhook settle failed', e.message));
  } else if (event.event === 'payment.failed') {
    await db.updateCard(card.id, { payment_status: 'failed' }, { publication_status: 'draft' });
  }
  return { ok: true };
});

// Public, read-only access — only for verified, published cards.
route('GET', /^\/api\/public\/([A-Za-z0-9_-]{16})$/, async (req, [share]) => {
  const card = await db.getCardByShareToken(share);
  if (!card) throw new HttpError(404, 'This card does not exist or is not published yet.');
  return { card: publicView(card) };
});

route('GET', /^\/api\/public\/([A-Za-z0-9_-]{16})\/photos\/([A-Za-z0-9_-]+)$/, async (req, [share, pid]) => {
  const card = await db.getCardByShareToken(share);
  if (!card) throw new HttpError(404, 'Not found');
  return servePhoto(card, pid, 'public, max-age=86400, immutable');
});

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain',
};

function serveStatic(req, res, pathname) {
  let file;
  if (pathname === '/' || pathname === '/index.html') file = 'index.html';
  else if (/^\/c\/[A-Za-z0-9_-]{16}\/?$/.test(pathname)) file = 'card.html';
  else file = decodeURIComponent(pathname.slice(1));
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return send(res, 404, { error: 'Not found' });
  }
  const ext = path.extname(full);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  };
  if (file === 'card.html') headers['Referrer-Policy'] = 'no-referrer';
  res.writeHead(200, headers);
  fs.createReadStream(full).pipe(res);
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")');

  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(req, res, pathname);
  }

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = pathname.match(r.pattern);
    if (!m) continue;
    try {
      const out = await r.handler(req, m.slice(1));
      if (out && out.raw) return send(res, 200, out.raw, out.headers);
      if (out && out.status && out.body) return send(res, out.status, out.body);
      return send(res, 200, out);
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 && e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: status === 500 ? 'Something went wrong. Please try again.' : e.message, ...(e.extra || {}) });
    }
  }
  return send(res, 404, { error: 'Not found' });
});

if (require.main === module) {
  server.listen(config.port, () => {
    console.log(`CuteLink Christmas & New Year Maker running on http://localhost:${config.port}`);
    console.log(`  storage:  ${db.kind}${db.kind === 'local' ? ' (development only — set SUPABASE_* for production)' : ''}`);
    console.log(`  payments: ${config.paymentsEnabled ? 'Razorpay enabled' : 'NOT configured (set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)'}`);
  });
}

module.exports = server;
