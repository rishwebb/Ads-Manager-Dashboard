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
    const msg = data?.error?.message || `Meta API HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function fetchDrilldown(campaignId, from, to, env) {
  const timeRange = JSON.stringify({ since: from, until: to });
  const [adsetsRes, adsetInsightsRes, adsRes, adInsightsRes] = await Promise.all([
    metaFetch(
      `${campaignId}/adsets`,
      { fields: 'id,name,status,effective_status,daily_budget,lifetime_budget', limit: 100 },
      env
    ),
    metaFetch(
      `${campaignId}/insights`,
      {
        level: 'adset',
        time_range: timeRange,
        fields: 'adset_id,adset_name,spend,impressions,reach,inline_link_clicks,ctr,cpc,cpm,actions,action_values',
        limit: 100,
      },
      env
    ),
    metaFetch(
      `${campaignId}/ads`,
      { fields: 'id,name,adset_id,status,effective_status', limit: 100 },
      env
    ),
    metaFetch(
      `${campaignId}/insights`,
      {
        level: 'ad',
        time_range: timeRange,
        fields: 'ad_id,ad_name,adset_id,spend,impressions,reach,inline_link_clicks,ctr,cpc,cpm,actions,action_values',
        limit: 100,
      },
      env
    ),
  ]);

  const adsetMap = new Map((adsetInsightsRes.data || []).map((r) => [r.adset_id, r]));
  const adMap = new Map((adInsightsRes.data || []).map((r) => [r.ad_id, r]));

  const adsets = (adsetsRes.data || []).map((s) => {
    const ins = adsetMap.get(s.id) || {};
    const { purchases, revenue } = parseMetaPurchases(ins.actions, ins.action_values);
    const spend = Number(ins.spend) || 0;
    return {
      id: s.id,
      name: s.name,
      status: s.effective_status || s.status,
      dailyBudget: normalizeBudget(s.daily_budget),
      spend,
      impressions: Number(ins.impressions) || 0,
      reach: Number(ins.reach) || 0,
      linkClicks: Number(ins.inline_link_clicks) || 0,
      ctr: Number(ins.ctr) || 0,
      cpc: Number(ins.cpc) || 0,
      cpm: Number(ins.cpm) || 0,
      metaPurchases: purchases,
      metaRevenue: revenue,
      metaCpp: purchases > 0 ? spend / purchases : null,
    };
  });

  const ads = (adsRes.data || []).map((a) => {
    const ins = adMap.get(a.id) || {};
    const { purchases, revenue } = parseMetaPurchases(ins.actions, ins.action_values);
    const spend = Number(ins.spend) || 0;
    return {
      id: a.id,
      adsetId: a.adset_id,
      name: a.name,
      status: a.effective_status || a.status,
      spend,
      impressions: Number(ins.impressions) || 0,
      reach: Number(ins.reach) || 0,
      linkClicks: Number(ins.inline_link_clicks) || 0,
      ctr: Number(ins.ctr) || 0,
      cpc: Number(ins.cpc) || 0,
      cpm: Number(ins.cpm) || 0,
      metaPurchases: purchases,
      metaRevenue: revenue,
      metaCpp: purchases > 0 ? spend / purchases : null,
    };
  });

  adsets.sort((a, b) => b.spend - a.spend);
  ads.sort((a, b) => b.spend - a.spend);
  return { adsets, ads };
}

export async function onRequestGet({ request, env }) {
  if (!env.META_ADS_TOKEN || !env.META_AD_ACCOUNT_ID) {
    return json(
      { error: 'META_ADS_TOKEN and META_AD_ACCOUNT_ID are not configured in Cloudflare Pages.' },
      503
    );
  }

  const url = new URL(request.url);
  const { from, to } = resolveDateRange(url);
  const campaignId = url.searchParams.get('campaign_id');

  try {
    if (campaignId) {
      if (!/^\d+$/.test(campaignId)) {
        return json({ error: 'Invalid campaign_id.' }, 400);
      }
      const drilldown = await fetchDrilldown(campaignId, from, to, env);
      return json({ campaignId, from, to, ...drilldown });
    }

    const accountId = env.META_AD_ACCOUNT_ID.startsWith('act_')
      ? env.META_AD_ACCOUNT_ID
      : `act_${env.META_AD_ACCOUNT_ID}`;
    const timeRange = JSON.stringify({ since: from, until: to });

    const [campaignsRes, insightsRes] = await Promise.all([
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
    ]);

    const insightMap = new Map((insightsRes.data || []).map((r) => [r.campaign_id, r]));

    const campaigns = (campaignsRes.data || []).map((c) => {
      const ins = insightMap.get(c.id) || {};
      const { purchases, revenue } = parseMetaPurchases(ins.actions, ins.action_values);
      const spend = Number(ins.spend) || 0;
      return {
        id: c.id,
        name: c.name,
        status: c.effective_status || c.status,
        objective: c.objective || '',
        dailyBudget: normalizeBudget(c.daily_budget),
        lifetimeBudget: normalizeBudget(c.lifetime_budget),
        createdTime: c.created_time || null,
        spend,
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

    return json({ from, to, campaigns });
  } catch (err) {
    return json({ error: `Meta API error: ${err.message}` }, 502);
  }
}
