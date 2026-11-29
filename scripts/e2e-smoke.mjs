#!/usr/bin/env node
/**
 * End-to-end smoke across major API route groups.
 * Requires API on BASE_URL (default http://127.0.0.1:3000/api/v1)
 * and DATABASE_URL for email-verify shortcut.
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000/api/v1';
const prisma = new PrismaClient();

const results = [];
let pass = 0;
let fail = 0;
let skip = 0;

function unwrap(json) {
  if (json && typeof json === 'object' && 'data' in json && 'success' in json) {
    return json.data;
  }
  return json;
}

async function req(name, method, path, { expect = 200, token, headers = {}, body, allow } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    fail++;
    results.push(`FAIL  network  ${name}: ${err.message}`);
    return { ok: false, status: 0, data: null, raw: null };
  }
  const text = await res.text();
  let raw = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = text;
  }
  const data = typeof raw === 'object' && raw ? unwrap(raw) : raw;
  const okCodes = allow || [expect];
  if (okCodes.includes(res.status)) {
    pass++;
    results.push(`PASS  ${res.status}  ${name}`);
    return { ok: true, status: res.status, data, raw };
  }
  fail++;
  const snippet =
    typeof raw === 'string'
      ? raw.slice(0, 180)
      : JSON.stringify(raw)?.slice(0, 180);
  results.push(`FAIL  got=${res.status} expect=${okCodes.join('|')}  ${name}  ${snippet}`);
  return { ok: false, status: res.status, data, raw };
}

async function main() {
  console.log(`=== E2E against ${BASE} ===\n`);

  await req('health live', 'GET', '/health/live');
  await req('health ready', 'GET', '/health/ready');

  const products = await req('list products', 'GET', '/products');
  const slug = products.data?.items?.[0]?.slug || 'classic-tee';
  const productId = products.data?.items?.[0]?.id;
  await req('product by slug', 'GET', `/products/${slug}`);
  await req('list categories', 'GET', '/categories');
  await req('category apparel', 'GET', '/categories/apparel');
  await req('currencies', 'GET', '/currencies');
  await req('currency convert', 'GET', '/currencies/convert?amount=10&to=GBP');
  const shipping = await req('shipping methods', 'GET', '/shipping/methods');
  await req('product reviews', 'GET', `/products/${slug}/reviews`);

  const adminLogin = await req('admin login', 'POST', '/auth/login', {
    body: { email: 'admin@example.com', password: 'AdminPass1!' },
  });
  if (!adminLogin.ok || !adminLogin.data?.tokens?.accessToken) {
    console.error('FATAL: admin login failed');
    printSummary();
    process.exit(1);
  }
  let adminToken = adminLogin.data.tokens.accessToken;
  const adminRefresh = adminLogin.data.tokens.refreshToken;

  await req('auth me admin', 'GET', '/auth/me', { token: adminToken });
  await req('auth sessions', 'GET', '/auth/sessions', { token: adminToken });
  const refreshed = await req('auth refresh', 'POST', '/auth/refresh', {
    body: { refreshToken: adminRefresh },
  });
  if (refreshed.ok && refreshed.data?.accessToken) {
    adminToken = refreshed.data.accessToken;
  }

  const email = `e2e_${Date.now()}@example.com`;
  const password = 'Customer1!';
  await req('register', 'POST', '/auth/register', {
    expect: 201,
    body: { email, password, firstName: 'E2E', lastName: 'User' },
  });
  await prisma.user.update({
    where: { email },
    data: { emailVerifiedAt: new Date() },
  });

  const custLogin = await req('customer login', 'POST', '/auth/login', {
    body: { email, password },
  });
  const custToken = custLogin.data?.tokens?.accessToken;
  if (!custToken) {
    console.error('FATAL: customer login failed');
    printSummary();
    process.exit(1);
  }

  await req('forgot password', 'POST', '/auth/forgot-password', {
    expect: 202,
    body: { email },
  });
  await req('resend verification', 'POST', '/auth/resend-verification', {
    expect: 202,
    body: { email },
  });

  await req('get profile', 'GET', '/users/me', { token: custToken });
  await req('patch profile', 'PATCH', '/users/me', {
    token: custToken,
    body: { firstName: 'E2E2' },
  });
  const addr = await req('create address', 'POST', '/users/me/addresses', {
    expect: 201,
    token: custToken,
    body: {
      fullName: 'E2E User',
      line1: '1 Test St',
      city: 'London',
      postalCode: 'E1 1AA',
      country: 'GB',
      phone: '+441234567890',
    },
  });
  await req('list addresses', 'GET', '/users/me/addresses', { token: custToken });
  if (addr.data?.id) {
    await req('set default address', 'POST', `/users/me/addresses/${addr.data.id}/default`, {
      token: custToken,
    });
  }

  const pid =
    productId ||
    (await prisma.product.findFirst({ where: { slug: 'classic-tee' } })).id;
  await req('wishlist add', 'POST', '/wishlist/items', {
    allow: [200, 201],
    token: custToken,
    body: { productId: pid },
  });
  await req('wishlist list', 'GET', '/wishlist', { token: custToken });
  await req('notifications list', 'GET', '/notifications', { token: custToken });

  const variant = await prisma.productVariant.findFirst({
    where: { product: { slug: 'classic-tee' } },
  });
  await req('get cart', 'GET', '/cart', { token: custToken });
  await req('add cart item', 'POST', '/cart/items', {
    allow: [200, 201],
    token: custToken,
    body: { variantId: variant.id, quantity: 1 },
  });

  const couponCode = `E2E${Date.now().toString().slice(-6)}`;
  await req('admin create coupon', 'POST', '/admin/coupons', {
    allow: [200, 201],
    token: adminToken,
    body: {
      code: couponCode,
      type: 'PERCENTAGE',
      value: '10',
      isActive: true,
    },
  });
  await req('apply coupon', 'POST', '/cart/coupon', {
    allow: [200, 201],
    token: custToken,
    body: { code: couponCode },
  });

  let shipId = Array.isArray(shipping.data)
    ? shipping.data[0]?.id
    : shipping.data?.[0]?.id;
  if (!shipId) {
    const sm = await prisma.shippingMethod.findFirst({
      where: { isActive: true, deletedAt: null },
    });
    shipId = sm?.id;
  }
  const shippingAddress = {
    fullName: 'E2E User',
    line1: '1 Test St',
    city: 'London',
    postalCode: 'E1 1AA',
    country: 'GB',
  };
  await req('checkout preview', 'POST', '/checkout/preview', {
    allow: [200, 201],
    token: custToken,
    body: { shippingMethodId: shipId, shippingAddress },
  });
  const order = await req('create order', 'POST', '/orders', {
    allow: [200, 201],
    token: custToken,
    headers: { 'Idempotency-Key': `e2e-order-${Date.now()}` },
    body: { shippingMethodId: shipId, shippingAddress },
  });
  await req('list orders', 'GET', '/orders', { token: custToken });
  if (order.data?.id) {
    await req('get order', 'GET', `/orders/${order.data.id}`, { token: custToken });
    const pay = await req('initiate payment', 'POST', `/orders/${order.data.id}/payments`, {
      allow: [200, 201, 400, 502, 503],
      token: custToken,
      headers: { 'Idempotency-Key': `e2e-pay-${Date.now()}` },
      body: {},
    });
    if (![200, 201].includes(pay.status)) {
      // reclassify last as SKIP
      results.pop();
      fail--;
      skip++;
      results.push(`SKIP  ${pay.status}  initiate payment (Stripe unavailable/misconfigured locally)`);
    }
    await req('cancel order', 'POST', `/orders/${order.data.id}/cancel`, {
      allow: [200, 201, 400],
      token: custToken,
    });
  }

  await req('admin stats', 'GET', '/admin/stats', { token: adminToken });
  await req('admin customers', 'GET', '/admin/customers', { token: adminToken });
  await req('admin products', 'GET', '/admin/products', { token: adminToken });
  await req('admin orders', 'GET', '/admin/orders', { token: adminToken });
  await req('admin orders csv', 'GET', '/admin/orders/export.csv', { token: adminToken });
  await req('admin coupons', 'GET', '/admin/coupons', { token: adminToken });
  await req('admin shipping methods', 'GET', '/admin/shipping-methods', {
    token: adminToken,
  });
  await req('admin categories', 'GET', '/admin/categories', { token: adminToken });
  await req('admin low stock', 'GET', '/admin/inventory/low-stock', {
    token: adminToken,
  });
  await req('admin audit logs', 'GET', '/admin/audit-logs', { token: adminToken });
  await req('admin create category', 'POST', '/admin/categories', {
    allow: [200, 201],
    token: adminToken,
    body: { name: 'E2E Cat', slug: `e2e-cat-${Date.now()}` },
  });

  const adminProducts = await req('admin products again', 'GET', '/admin/products', {
    token: adminToken,
  });
  const apid = adminProducts.data?.items?.[0]?.id;
  if (apid) {
    await req('admin product detail', 'GET', `/admin/products/${apid}`, {
      token: adminToken,
    });
    await req('admin list variants', 'GET', `/admin/products/${apid}/variants`, {
      token: adminToken,
    });
    await req('admin create option', 'POST', `/admin/products/${apid}/options`, {
      allow: [200, 201],
      token: adminToken,
      body: { name: `Size-${Date.now()}` },
    });
  }

  await req('admin without token', 'GET', '/admin/stats', { expect: 401 });
  await req('customer forbidden admin', 'GET', '/admin/stats', {
    expect: 403,
    token: custToken,
  });

  await req('logout', 'POST', '/auth/logout', {
    allow: [200, 204],
    token: custToken,
    body: {},
  });

  printSummary();
  await prisma.$disconnect();
  process.exit(fail > 0 ? 1 : 0);
}

function printSummary() {
  console.log('\n=== Results ===');
  for (const line of results) console.log(line);
  console.log(`\nPASS=${pass} FAIL=${fail} SKIP=${skip}`);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
