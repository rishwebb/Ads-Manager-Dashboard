const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    },
  });
}

function getTodayIST() {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function resolveDateRange(url) {
  const today = getTodayIST();
  const from = DATE_RE.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : today;
  const to = DATE_RE.test(url.searchParams.get('to') || '') ? url.searchParams.get('to') : today;
  return from <= to ? { from, to } : { from: to, to: from };
}

function parseProductMap(env) {
  if (!env.PRODUCT_MAP_JSON) return {};
  try {
    const parsed = JSON.parse(env.PRODUCT_MAP_JSON);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function formatProductId(id, productMap) {
  const clean = id.trim();
  if (!clean) return '';
  if (productMap[clean]) return String(productMap[clean]);
  return clean
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseDeviceInfo(ua) {
  const raw = String(ua || '');
  if (!raw) return { device: 'Unknown', app: 'Unknown' };

  let device = 'Desktop';
  if (/iPhone|iPad|iPod/i.test(raw)) device = 'iPhone (iOS)';
  else if (/Android/i.test(raw)) device = 'Android';
  else if (/Macintosh|Windows|Linux/i.test(raw)) device = 'Desktop';

  let app = 'Browser';
  if (/Instagram/i.test(raw)) app = 'Instagram In-App';
  else if (/FBAN|FBAV|FB_IAB/i.test(raw)) app = 'Facebook In-App';
  else if (/CriOS|Chrome/i.test(raw) && !/Edg/i.test(raw)) app = 'Chrome';
  else if (/Safari/i.test(raw) && !/Chrome|CriOS/i.test(raw)) app = 'Safari';
  else if (/Edg/i.test(raw)) app = 'Edge';
  else if (/Firefox|FxiOS/i.test(raw)) app = 'Firefox';

  return { device, app };
}

function toISTDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function getCashfreeBase(env) {
  return (env.CASHFREE_ENV || 'production').toLowerCase() === 'sandbox'
    ? 'https://sandbox.cashfree.com'
    : 'https://api.cashfree.com';
}

function cashfreeHeaders(env) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-api-version': env.CASHFREE_API_VERSION || '2026-01-01',
    'x-client-id': env.CASHFREE_APP_ID,
    'x-client-secret': env.CASHFREE_SECRET_KEY,
  };
}

async function listOrderIds(from, to, env) {
  const base = getCashfreeBase(env);
  const headers = cashfreeHeaders(env);
  const ids = new Set();
  let cursor = null;

  for (let page = 0; page < 10; page++) {
    const body = {
      pagination: { limit: 50, ...(cursor ? { cursor } : {}) },
      filters: {
        start_date: `${from}T00:00:00+05:30`,
        end_date: `${to}T23:59:59+05:30`,
      },
    };
    const res = await fetch(`${base}/pg/recon`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.message || `Cashfree recon HTTP ${res.status}`);
    }
    const rows = Array.isArray(data.data) ? data.data : [];
    for (const row of rows) {
      const id = row?.order_details?.order_id || row?.order_id;
      if (id) ids.add(String(id));
    }
    cursor = data.cursor || null;
    if (!cursor || rows.length === 0) break;
  }
  return [...ids];
}

async function fetchOrderDetail(orderId, env) {
  const cacheKeyUrl = `https://internal-cache.invalid/cf-order/${encodeURIComponent(orderId)}`;
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) {
    const cached = await cache.match(cacheKeyUrl);
    if (cached) return cached.json();
  }

  const base = getCashfreeBase(env);
  const res = await fetch(`${base}/pg/orders/${encodeURIComponent(orderId)}`, {
    headers: cashfreeHeaders(env),
  });
  if (!res.ok) return null;
  const order = await res.json().catch(() => null);
  if (!order) return null;

  if (cache && (order.order_status === 'PAID' || order.order_status === 'EXPIRED')) {
    const resp = new Response(JSON.stringify(order), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=86400',
      },
    });
    await cache.put(cacheKeyUrl, resp);
  }
  return order;
}

function sanitizeOrder(order, productMap) {
  const tags = order.order_tags || {};
  const rawProducts = String(tags.effective_products || tags.products || '');
  const productIds = rawProducts
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const products = productIds.map((id) => formatProductId(id, productMap));

  const hasFbc = Boolean(tags.capi_fbc || tags.capi_fbc2);
  const { device, app } = parseDeviceInfo(tags.capi_ua);
  const source = hasFbc ? (app === 'Instagram In-App' ? 'Instagram Ad' : 'Meta Ad') : 'Direct / Other';
  const status = String(order.order_status || 'UNKNOWN').toUpperCase();

  return {
    orderId: order.order_id,
    amount: Number(order.order_amount) || 0,
    status,
    isPaid: status === 'PAID',
    createdAt: order.created_at || null,
    dateIST: toISTDate(order.created_at),
    products,
    productIds,
    orderBump: String(tags.order_bump || '').toLowerCase() === 'yes',
    campaignTag: tags.utm_c ? String(tags.utm_c) : null,
    device,
    app,
    source,
    hasAdClick: hasFbc,
  };
}

async function fetchOrdersBatched(ids, env, batchSize = 8) {
  const out = [];
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    const results = await Promise.all(chunk.map((id) => fetchOrderDetail(id, env)));
    for (const o of results) {
      if (o) out.push(o);
    }
  }
  return out;
}

export async function onRequestGet({ request, env }) {
  if (!env.CASHFREE_APP_ID || !env.CASHFREE_SECRET_KEY) {
    return json(
      { error: 'CASHFREE_APP_ID and CASHFREE_SECRET_KEY are not configured in Cloudflare Pages.' },
      503
    );
  }

  const url = new URL(request.url);
  const { from, to } = resolveDateRange(url);
  const statusFilter = (url.searchParams.get('status') || 'all').toLowerCase();
  const productMap = parseProductMap(env);

  try {
    const ids = await listOrderIds(from, to, env);
    const rawOrders = await fetchOrdersBatched(ids, env, 8);
    let orders = rawOrders.map((o) => sanitizeOrder(o, productMap));

    orders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    if (statusFilter === 'paid') {
      orders = orders.filter((o) => o.isPaid);
    } else if (statusFilter === 'abandoned') {
      orders = orders.filter((o) => !o.isPaid);
    }

    return json({ from, to, count: orders.length, orders });
  } catch (err) {
    return json({ error: `Cashfree API error: ${err.message}` }, 502);
  }
}
