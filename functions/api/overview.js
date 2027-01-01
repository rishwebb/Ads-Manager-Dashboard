const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Permanently excluded internal test orders
const EXCLUDED_ORDER_IDS = new Set([
  'eroxde_1798131264993_1t68a6i',
  'eroxde_1798135342950_1k5y1mp',
  'eroxde_1798144765570_xo52t4',
  'eroxde_1798741592108_xtilpd',
  'eroxde_1798831481411_1pn9zga',
]);

// India GST applied on top of Meta Ads pre-GST spend
const AD_SPEND_GST_MULTIPLIER = 1.18;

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

function enumerateDates(from, to) {
  const dates = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  let guard = 0;
  while (d <= end && guard < 120) {
    dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
    guard++;
  }
  return dates;
}

function toISTDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function parseMetaPurchases(actions = [], actionValues = []) {
  const priority = ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'];
  let purchases = 0;
  let revenue = 0;

  for (const type of priority) {
    const found = actions.find((a) => a.action_type === type);
    if (found) {
      purchases = Number(found.value) || 0;
      break;
    }
  }
  for (const type of priority) {
    const found = actionValues.find((a) => a.action_type === type);
    if (found) {
      revenue = Number(found.value) || 0;
      break;
    }
  }
  return { purchases, revenue };
}

function normalizeBudget(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num / 100 : null;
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

async function metaFetch(path, params, env) {
  const version = env.META_API_VERSION || 'v21.0';
  const url = new URL(`https://graph.facebook.com/${version}/${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  url.searchParams.set('access_token', env.META_ADS_TOKEN);

  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(data?.error?.message || `Meta API HTTP ${res.status}`);
  }
  return data;
}

async function fetchMetaBundle(from, to, env) {
  const accountId = env.META_AD_ACCOUNT_ID.startsWith('act_')
    ? env.META_AD_ACCOUNT_ID
    : `act_${env.META_AD_ACCOUNT_ID}`;
  const timeRange = JSON.stringify({ since: from, until: to });

  const [campaignsRes, campaignInsightsRes, dailyInsightsRes, accountSummaryRes] = await Promise.all([
    metaFetch(
      `${accountId}/campaigns`,
      {
        fields:
          'id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time,start_time,stop_time',
        limit: 100,
      },
      env
    ),
    metaFetch(
      `${accountId}/insights`,
      {
        level: 'campaign',
        time_range: timeRange,
        fields:
          'campaign_id,campaign_name,spend,impressions,reach,clicks,inline_link_clicks,ctr,cpc,cpm,actions,action_values',
        limit: 100,
      },
      env
    ),
    metaFetch(
      `${accountId}/insights`,
      {
        level: 'account',
        time_increment: 1,
        time_range: timeRange,
        fields: 'date_start,spend,impressions,reach,inline_link_clicks,actions,action_values',
        limit: 120,
      },
      env
    ),
    metaFetch(
      `${accountId}/insights`,
      {
        level: 'account',
        time_range: timeRange,
        fields: 'reach,impressions',
        limit: 1,
      },
      env
    ),
  ]);

  const summaryRow = (accountSummaryRes.data && accountSummaryRes.data[0]) || {};
  const totalReach = Number(summaryRow.reach) || 0;
  const totalImpressions = Number(summaryRow.impressions) || 0;

  const insightMap = new Map((campaignInsightsRes.data || []).map((r) => [r.campaign_id, r]));
  let totalSpend = 0;
  let totalMetaPurchases = 0;
  let totalMetaRevenue = 0;

  const campaigns = (campaignsRes.data || []).map((c) => {
    const ins = insightMap.get(c.id) || {};
    const { purchases, revenue } = parseMetaPurchases(ins.actions, ins.action_values);
    const spendRaw = Number(ins.spend) || 0;
    const spend = spendRaw * AD_SPEND_GST_MULTIPLIER;
    totalSpend += spendRaw;
    totalMetaPurchases += purchases;
    totalMetaRevenue += revenue;

    return {
      id: c.id,
      name: c.name,
      status: c.effective_status || c.status,
      objective: c.objective || '',
      dailyBudget: normalizeBudget(c.daily_budget),
      lifetimeBudget: normalizeBudget(c.lifetime_budget),
      spend: Number(spend.toFixed(2)),
      spendRaw: Number(spendRaw.toFixed(2)),
      impressions: Number(ins.impressions) || 0,
      reach: Number(ins.reach) || 0,
      clicks: Number(ins.clicks) || 0,
      linkClicks: Number(ins.inline_link_clicks) || 0,
      ctr: Number(ins.ctr) || 0,
      cpc: Number(ins.cpc) || 0,
      cpm: Number(ins.cpm) || 0,
      metaPurchases: purchases,
      metaRevenue: revenue,
      metaCpp: purchases > 0 ? spend / purchases : null,
    };
  });

  campaigns.sort((a, b) => {
    if (a.status === 'ACTIVE' && b.status !== 'ACTIVE') return -1;
    if (b.status === 'ACTIVE' && a.status !== 'ACTIVE') return 1;
    return b.spend - a.spend;
  });

  const dailyMap = new Map();
  for (const row of dailyInsightsRes.data || []) {
    const { purchases, revenue } = parseMetaPurchases(row.actions, row.action_values);
    dailyMap.set(row.date_start, {
      spend: Number(row.spend) || 0,
      impressions: Number(row.impressions) || 0,
      reach: Number(row.reach) || 0,
      linkClicks: Number(row.inline_link_clicks) || 0,
      metaPurchases: purchases,
      metaRevenue: revenue,
    });
  }

  return {
    campaigns,
    dailyMap,
    totalSpend,
    totalMetaPurchases,
    totalMetaRevenue,
    totalReach,
    totalImpressions,
  };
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

async function listCashfreeReconRows(from, to, env) {
  const base = getCashfreeBase(env);
  const headers = cashfreeHeaders(env);
  const byId = new Map();
  let cursor = null;

  for (let page = 0; page < 5; page++) {
    const body = {
      pagination: { limit: 100, ...(cursor ? { cursor } : {}) },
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
      if (!id) continue;
      const key = String(id);
      if (EXCLUDED_ORDER_IDS.has(key)) continue;
      const prev = byId.get(key) || { orderId: key, amount: 0, isPaid: false, status: 'UNKNOWN', createdAt: null };
      const amt = Number(
        row?.order_details?.order_amount ??
          row?.payment_details?.payment_amount ??
          row?.event_amount ??
          0
      );
      if (amt > 0) prev.amount = amt;

      const eventType = String(row?.event_type || '').toUpperCase();
      const eventStatus = String(row?.event_status || '').toUpperCase();
      const payStatus = String(row?.payment_details?.payment_status || '').toUpperCase();
      const ordStatus = String(row?.order_details?.order_status || '').toUpperCase();

      if (
        ordStatus === 'PAID' ||
        payStatus === 'SUCCESS' ||
        (eventType === 'PAYMENT' && eventStatus === 'SUCCESS')
      ) {
        prev.isPaid = true;
        prev.status = 'PAID';
      } else if (!prev.isPaid && (ordStatus === 'EXPIRED' || eventStatus === 'EXPIRED')) {
        prev.status = 'EXPIRED';
      }

      const ts =
        row?.order_details?.created_at ||
        row?.payment_details?.payment_time ||
        row?.event_time ||
        null;
      if (ts && (!prev.createdAt || new Date(ts) < new Date(prev.createdAt))) {
        prev.createdAt = ts;
      }
      byId.set(key, prev);
    }
    cursor = data.cursor || null;
    if (!cursor || rows.length === 0) break;
  }
  return [...byId.values()];
}

async function fetchCashfreeOrder(orderId, env) {
  const base = getCashfreeBase(env);
  const res = await fetch(`${base}/pg/orders/${encodeURIComponent(orderId)}`, {
    headers: cashfreeHeaders(env),
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function fetchCashfreeBundle(from, to, env) {
  const productMap = parseProductMap(env);
  const reconRows = await listCashfreeReconRows(from, to, env);

  // Stay strictly below Cloudflare Workers' 50-subrequest free-tier limit:
  // Meta uses 3 + recon uses up to 5 + detail fetches capped at 30 = <= 38 subrequests.
  const MAX_DETAIL_FETCHES = 30;
  const sortedForEnrichment = [...reconRows].sort((a, b) => {
    if (a.isPaid !== b.isPaid) return a.isPaid ? -1 : 1;
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });
  const idsToFetch = sortedForEnrichment.slice(0, MAX_DETAIL_FETCHES).map((r) => r.orderId);
  const reconMap = new Map(reconRows.map((r) => [r.orderId, r]));
  const detailMap = new Map();

  for (let i = 0; i < idsToFetch.length; i += 6) {
    const chunk = idsToFetch.slice(i, i + 6);
    const results = await Promise.all(chunk.map((id) => fetchCashfreeOrder(id, env)));
    for (const o of results) {
      if (o && o.order_id) detailMap.set(String(o.order_id), o);
    }
  }

  const orders = reconRows.map((rec) => {
    const order = detailMap.get(rec.orderId);
    if (order) {
      const tags = order.order_tags || {};
      const productIds = String(tags.effective_products || tags.products || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const products = productIds.map((id) => formatProductId(id, productMap));
      const hasFbc = Boolean(tags.capi_fbc || tags.capi_fbc2);
      const { device, app } = parseDeviceInfo(tags.capi_ua);
      const source = hasFbc
        ? app === 'Instagram In-App'
          ? 'Instagram Ad'
          : 'Meta Ad'
        : 'Direct / Other';
      const status = String(order.order_status || rec.status || 'UNKNOWN').toUpperCase();

      return {
        orderId: order.order_id,
        amount: Number(order.order_amount) || rec.amount || 0,
        status,
        isPaid: status === 'PAID',
        createdAt: order.created_at || rec.createdAt || null,
        dateIST: toISTDate(order.created_at || rec.createdAt),
        products,
        orderBump: String(tags.order_bump || '').toLowerCase() === 'yes',
        campaignTag: tags.utm_c ? String(tags.utm_c) : null,
        device,
        app,
        source,
        hasAdClick: hasFbc,
      };
    }

    // Fallback using recon summary when over the per-invocation detail budget
    const fallbackStatus = rec.isPaid ? 'PAID' : rec.status || 'UNKNOWN';
    return {
      orderId: rec.orderId,
      amount: Number(rec.amount) || 0,
      status: fallbackStatus,
      isPaid: rec.isPaid,
      createdAt: rec.createdAt || null,
      dateIST: toISTDate(rec.createdAt),
      products: [],
      orderBump: false,
      campaignTag: null,
      device: 'Unknown',
      app: 'Unknown',
      source: 'Direct / Other',
      hasAdClick: false,
    };
  });

  orders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return orders;
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const { from, to } = resolveDateRange(url);
  const errors = {};

  const metaPromise =
    env.META_ADS_TOKEN && env.META_AD_ACCOUNT_ID
      ? fetchMetaBundle(from, to, env).catch((err) => {
          errors.meta = err.message;
          return null;
        })
      : Promise.resolve(null);

  const cashfreePromise =
    env.CASHFREE_APP_ID && env.CASHFREE_SECRET_KEY
      ? fetchCashfreeBundle(from, to, env).catch((err) => {
          errors.cashfree = err.message;
          return null;
        })
      : Promise.resolve(null);

  const [meta, orders] = await Promise.all([metaPromise, cashfreePromise]);

  const paidOrders = (orders || []).filter((o) => o.isPaid);
  const abandonedOrders = (orders || []).filter((o) => !o.isPaid);

  const realRevenue = paidOrders.reduce((sum, o) => sum + o.amount, 0);
  const abandonedValue = abandonedOrders.reduce((sum, o) => sum + o.amount, 0);
  const adSpendRaw = meta ? meta.totalSpend : 0;
  const adSpend = adSpendRaw * AD_SPEND_GST_MULTIPLIER;
  const netProfit = realRevenue - adSpend;
  const trueRoas = adSpend > 0 ? realRevenue / adSpend : null;
  const aov = paidOrders.length > 0 ? realRevenue / paidOrders.length : 0;
  const metaPurchases = meta ? meta.totalMetaPurchases : 0;

  // Daily time series
  const dates = enumerateDates(from, to);
  const revenueByDate = new Map();
  const ordersByDate = new Map();
  for (const o of paidOrders) {
    if (!o.dateIST) continue;
    revenueByDate.set(o.dateIST, (revenueByDate.get(o.dateIST) || 0) + o.amount);
    ordersByDate.set(o.dateIST, (ordersByDate.get(o.dateIST) || 0) + 1);
  }

  let runningProfit = 0;
  const daily = dates.map((date) => {
    const rev = revenueByDate.get(date) || 0;
    const spend = (meta?.dailyMap?.get(date)?.spend || 0) * AD_SPEND_GST_MULTIPLIER;
    const profit = rev - spend;
    runningProfit += profit;
    return {
      date,
      revenue: Number(rev.toFixed(2)),
      spend: Number(spend.toFixed(2)),
      profit: Number(profit.toFixed(2)),
      cumulativeProfit: Number(runningProfit.toFixed(2)),
      paidOrders: ordersByDate.get(date) || 0,
      metaPurchases: meta?.dailyMap?.get(date)?.metaPurchases || 0,
    };
  });

  // Breakdowns (paid orders only)
  const productCounts = new Map();
  const deviceCounts = new Map();
  const sourceCounts = new Map();
  for (const o of paidOrders) {
    const bundleLabel = o.products.length ? o.products.join(' + ') : 'Unlabeled Product';
    const curProd = productCounts.get(bundleLabel) || { label: bundleLabel, orders: 0, revenue: 0 };
    curProd.orders += 1;
    curProd.revenue += o.amount;
    productCounts.set(bundleLabel, curProd);

    deviceCounts.set(o.device, (deviceCounts.get(o.device) || 0) + 1);
    sourceCounts.set(o.source, (sourceCounts.get(o.source) || 0) + 1);
  }

  const productBreakdown = [...productCounts.values()].sort((a, b) => b.revenue - a.revenue);
  const deviceBreakdown = [...deviceCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
  const sourceBreakdown = [...sourceCounts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  return json({
    from,
    to,
    updatedAt: new Date().toISOString(),
    configured: {
      meta: Boolean(env.META_ADS_TOKEN && env.META_AD_ACCOUNT_ID),
      cashfree: Boolean(env.CASHFREE_APP_ID && env.CASHFREE_SECRET_KEY),
    },
    errors,
    kpis: {
      realRevenue: Number(realRevenue.toFixed(2)),
      adSpend: Number(adSpend.toFixed(2)),
      adSpendRaw: Number(adSpendRaw.toFixed(2)),
      gstMultiplier: AD_SPEND_GST_MULTIPLIER,
      netProfit: Number(netProfit.toFixed(2)),
      trueRoas: trueRoas !== null ? Number(trueRoas.toFixed(2)) : null,
      paidOrders: paidOrders.length,
      aov: Number(aov.toFixed(2)),
      abandonedOrders: abandonedOrders.length,
      abandonedValue: Number(abandonedValue.toFixed(2)),
      reach: meta ? meta.totalReach : 0,
      impressions: meta ? meta.totalImpressions : 0,
      metaPurchases,
      metaRevenue: meta ? Number(meta.totalMetaRevenue.toFixed(2)) : 0,
      missedByMeta: paidOrders.length - metaPurchases,
    },
    daily,
    breakdowns: {
      products: productBreakdown,
      devices: deviceBreakdown,
      sources: sourceBreakdown,
    },
    campaigns: meta ? meta.campaigns : [],
    orders: orders || [],
  });
}
