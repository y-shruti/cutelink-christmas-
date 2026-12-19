// End-to-end API test against a local mock of the Razorpay REST API.
// Run: npm test   (no real payments, no network needed)
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const SECRET = 'test_key_secret';
const WEBHOOK_SECRET = 'test_webhook_secret';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutelink-test-'));

Object.assign(process.env, {
  RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: SECRET,
  RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
  LOCAL_DATA_DIR: dataDir, SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', CARD_PRICE_PAISE: '4900',
});

/* ---------------- mock Razorpay ---------------- */
const orders = {}, payments = {};
let seq = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const auth = Buffer.from(`rzp_test_mock:${SECRET}`).toString('base64');
    if (req.headers.authorization !== `Basic ${auth}`) return json(401, { error: { description: 'bad auth' } });
    let m;
    if (req.method === 'POST' && req.url === '/orders') {
      const b = JSON.parse(body); const id = `order_T${++seq}`;
      orders[id] = { id, amount: b.amount, currency: b.currency, status: 'created', notes: b.notes };
      return json(200, orders[id]);
    }
    if (req.method === 'GET' && (m = req.url.match(/^\/payments\/([^/]+)$/))) return payments[m[1]] ? json(200, payments[m[1]]) : json(400, { error: { description: 'no such payment' } });
    if (req.method === 'POST' && (m = req.url.match(/^\/payments\/([^/]+)\/capture$/))) { const p = payments[m[1]]; p.status = 'captured'; return json(200, p); }
    if (req.method === 'GET' && (m = req.url.match(/^\/orders\/([^/]+)\/payments$/))) return json(200, { items: Object.values(payments).filter((p) => p.order_id === m[1]) });
    json(404, { error: { description: 'not found' } });
  });
});

/* ---------------- helpers ---------------- */
let base = '';
async function call(method, url, { body, token, raw, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Edit-Token': token } : {}), ...headers },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
}
const sign = (o, p) => crypto.createHmac('sha256', SECRET).update(`${o}|${p}`).digest('hex');
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(200), Buffer.from([0xff, 0xd9])]);
let passed = 0;
const ok = (name) => { passed++; console.log(`  ✓ ${name}`); };

async function newCard(names = true) {
  const r = await call('POST', '/api/cards', { body: { template_id: 'golden-new-year' } });
  assert.strictEqual(r.status, 201);
  const { card, editToken } = r.body;
  if (names) await call('PUT', `/api/cards/${card.id}`, { token: editToken, body: { sender_name: 'Aarav', receiver_name: 'Riya' } });
  return { id: card.id, token: editToken };
}

(async () => {
  // Free ports chosen by the OS, so the test never clashes with a running dev server.
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.RAZORPAY_API_BASE = `http://127.0.0.1:${mock.address().port}`;
  const server = require('../server/index.js');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log('API tests');
  try {
    let r = await call('GET', '/api/config');
    assert.strictEqual(r.body.paymentsEnabled, true); assert.strictEqual(r.body.amount, 4900); assert.ok(!JSON.stringify(r.body).includes(SECRET));
    ok('config exposes key id + price but never the secret');

    r = await call('POST', '/api/cards', { body: { template_id: 'nope' } });
    assert.strictEqual(r.status, 400); ok('rejects unknown template');

    const { id, token } = await newCard(false);
    r = await call('GET', `/api/cards/${id}`, { token: 'wrong' });
    assert.strictEqual(r.status, 404); ok('wrong edit token cannot read a draft');
    r = await call('PUT', `/api/cards/${id}`, { body: { sender_name: 'x' } });
    assert.strictEqual(r.status, 404); ok('no token cannot edit a draft');

    r = await call('PUT', `/api/cards/${id}`, { token, body: { content: { 'bad key': 'x' } } });
    assert.strictEqual(r.status, 400); ok('rejects invalid content keys');
    r = await call('PUT', `/api/cards/${id}`, { token, body: { content: { 'p4.body': 'Hello <script>alert(1)</script>', 'p2.items': ['1|one'] } } });
    assert.strictEqual(r.status, 200); ok('owner can edit content');

    r = await call('POST', `/api/cards/${id}/photos`, { token, raw: true, body: Buffer.from('not an image'), headers: { 'Content-Type': 'image/jpeg' } });
    assert.strictEqual(r.status, 415); ok('rejects fake image bytes');
    r = await call('POST', `/api/cards/${id}/photos`, { token, raw: true, body: jpeg, headers: { 'Content-Type': 'image/jpeg', 'X-Image-Width': '10', 'X-Image-Height': '10' } });
    assert.strictEqual(r.status, 201); const pid = r.body.photo.id; ok('uploads a photo');
    await call('PUT', `/api/cards/${id}`, { token, body: { content: { 'p3.photos': [pid, 'forged-id'] } } });
    r = await call('GET', `/api/cards/${id}`, { token });
    assert.deepStrictEqual(r.body.card.content['p3.photos'], [pid]); assert.strictEqual(r.body.shareUrl, null);
    ok('forged photo ids are dropped; no share URL while draft');

    r = await call('POST', `/api/cards/${id}/order`, { token });
    assert.strictEqual(r.status, 400); ok('cannot order before both names are set');
    await call('PUT', `/api/cards/${id}`, { token, body: { sender_name: 'Aarav', receiver_name: 'Riya' } });
    r = await call('POST', `/api/cards/${id}/order`, { token });
    assert.strictEqual(r.status, 200); const orderId = r.body.order.id; assert.strictEqual(r.body.order.amount, 4900);
    r = await call('POST', `/api/cards/${id}/order`, { token });
    assert.strictEqual(r.body.order.id, orderId); ok('creates a server-side order (and reuses it on retry)');

    payments.pay_A = { id: 'pay_A', order_id: orderId, amount: 4900, currency: 'INR', status: 'authorized', method: 'upi' };
    r = await call('POST', `/api/cards/${id}/verify`, { token, body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_A', razorpay_signature: 'f'.repeat(64) } });
    assert.strictEqual(r.status, 400); ok('rejects a forged signature');
    r = await call('POST', `/api/cards/${id}/verify`, { token, body: { razorpay_order_id: 'order_other', razorpay_payment_id: 'pay_A', razorpay_signature: sign('order_other', 'pay_A') } });
    assert.strictEqual(r.status, 400); ok('rejects a signature for a different order');
    r = await call('GET', `/api/cards/${id}`, { token });
    assert.strictEqual(r.body.card.publication_status, 'draft'); ok('card stays private after failed verification');

    r = await call('POST', `/api/cards/${id}/verify`, { token, body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_A', razorpay_signature: sign(orderId, 'pay_A') } });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.state, 'published'); const shareUrl = r.body.shareUrl;
    assert.ok(/\/c\/[A-Za-z0-9_-]{16}$/.test(shareUrl)); assert.strictEqual(payments.pay_A.status, 'captured');
    ok('valid signature + authorized payment → captured → published with share URL');

    r = await call('POST', `/api/cards/${id}/verify`, { token, body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_A', razorpay_signature: sign(orderId, 'pay_A') } });
    assert.strictEqual(r.body.shareUrl, shareUrl); ok('duplicate verification is idempotent (same link)');

    const share = shareUrl.split('/c/')[1];
    r = await call('GET', `/api/public/${share}`);
    assert.strictEqual(r.status, 200);
    const pub = JSON.stringify(r.body);
    for (const leak of [id, token, orderId, 'pay_A', 'edit_token_hash', 'payment']) assert.ok(!pub.includes(leak), `public view leaks ${leak}`);
    ok('public view contains no ids, tokens or payment data');
    r = await call('GET', `/api/public/${share}/photos/${pid}`);
    assert.strictEqual(r.status, 200); assert.ok(r.body.equals(jpeg)); ok('published photos are served via the share link');
    r = await call('GET', `/c/${share}`);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('referrer-policy'), 'no-referrer'); ok('card page served with no-referrer');

    r = await call('PUT', `/api/cards/${id}`, { token, body: { sender_name: 'Hacker' } });
    assert.strictEqual(r.status, 409); ok('published card is locked against edits');

    // One payment cannot unlock a second card
    const c2 = await newCard();
    const o2 = (await call('POST', `/api/cards/${c2.id}/order`, { token: c2.token })).body.order.id;
    r = await call('POST', `/api/cards/${c2.id}/verify`, { token: c2.token, body: { razorpay_order_id: o2, razorpay_payment_id: 'pay_A', razorpay_signature: sign(o2, 'pay_A') } });
    assert.strictEqual(r.status, 400); ok('a payment for another order cannot unlock this card');

    // Wrong amount
    payments.pay_low = { id: 'pay_low', order_id: o2, amount: 100, currency: 'INR', status: 'captured' };
    r = await call('POST', `/api/cards/${c2.id}/verify`, { token: c2.token, body: { razorpay_order_id: o2, razorpay_payment_id: 'pay_low', razorpay_signature: sign(o2, 'pay_low') } });
    assert.strictEqual(r.status, 400); ok('rejects a payment with the wrong amount');

    // Pending then reconciled via status polling
    payments.pay_P = { id: 'pay_P', order_id: o2, amount: 4900, currency: 'INR', status: 'created' };
    r = await call('POST', `/api/cards/${c2.id}/verify`, { token: c2.token, body: { razorpay_order_id: o2, razorpay_payment_id: 'pay_P', razorpay_signature: sign(o2, 'pay_P') } });
    assert.strictEqual(r.body.state, 'pending'); ok('pending payment does not publish');
    delete payments.pay_low;
    payments.pay_P.status = 'captured';
    r = await call('GET', `/api/cards/${c2.id}/status`, { token: c2.token });
    assert.strictEqual(r.body.publication_status, 'published'); assert.ok(r.body.shareUrl); ok('status polling reconciles a captured payment → published');

    // Failed payment
    const c3 = await newCard();
    const o3 = (await call('POST', `/api/cards/${c3.id}/order`, { token: c3.token })).body.order.id;
    payments.pay_F = { id: 'pay_F', order_id: o3, amount: 4900, currency: 'INR', status: 'failed' };
    r = await call('POST', `/api/cards/${c3.id}/verify`, { token: c3.token, body: { razorpay_order_id: o3, razorpay_payment_id: 'pay_F', razorpay_signature: sign(o3, 'pay_F') } });
    assert.strictEqual(r.body.state, 'failed'); ok('failed payment is recorded, card stays draft');

    // Webhook
    const evt = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_W', order_id: o3 } } } });
    payments.pay_W = { id: 'pay_W', order_id: o3, amount: 4900, currency: 'INR', status: 'captured' };
    r = await call('POST', '/api/webhooks/razorpay', { raw: true, body: evt, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'bad' } });
    assert.strictEqual(r.status, 400); ok('webhook with bad signature rejected');
    const wsig = crypto.createHmac('sha256', WEBHOOK_SECRET).update(evt).digest('hex');
    r = await call('POST', '/api/webhooks/razorpay', { raw: true, body: evt, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': wsig } });
    assert.strictEqual(r.status, 200);
    r = await call('GET', `/api/cards/${c3.id}`, { token: c3.token });
    assert.strictEqual(r.body.card.publication_status, 'published'); ok('signed webhook publishes after re-fetching the payment');

    r = await call('GET', '/../server/config.js');
    assert.notStrictEqual(r.status, 200); ok('static server blocks path traversal');

    console.log(`\nAll ${passed} checks passed.`);
  } catch (e) {
    console.error('\n✗ FAILED:', e.message);
    process.exitCode = 1;
  } finally {
    server.close(); mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})();
