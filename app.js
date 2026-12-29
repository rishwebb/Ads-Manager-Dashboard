(() => {
  const state = {
    currency: '₹',
    title: 'Ads Manager Dashboard',
    range: 'today',
    from: '',
    to: '',
    orderFilter: 'all',
    data: null,
    loading: false,
    realityDismissed: false,
    refreshTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function getTodayIST() {
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    return ist.toISOString().slice(0, 10);
  }

  function shiftDate(isoDate, days) {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function computeRange(rangeKey) {
    const today = getTodayIST();
    if (rangeKey === 'today') return { from: today, to: today };
    if (rangeKey === 'yesterday') {
      const y = shiftDate(today, -1);
      return { from: y, to: y };
    }
    if (rangeKey === '7d') return { from: shiftDate(today, -6), to: today };
    if (rangeKey === '30d') return { from: shiftDate(today, -29), to: today };
    return { from: state.from || today, to: state.to || today };
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtMoney(val, showSign = false) {
    const n = Number(val) || 0;
    const abs = Math.abs(n).toLocaleString('en-IN', {
      minimumFractionDigits: n % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
    if (showSign) return `${n >= 0 ? '+' : '−'}${state.currency}${abs}`;
    return `${n < 0 ? '−' : ''}${state.currency}${abs}`;
  }

  function fmtInt(val) {
    return (Number(val) || 0).toLocaleString('en-IN');
  }

  function fmtTimeIST(isoStr) {
    if (!isoStr) return '—';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  }

  function fmtShortDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return isoDate;
    return d.toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('amd_theme', theme);
    $('theme-btn').textContent = theme === 'dark' ? 'Light' : 'Dark';
  }

  function showLogin(config = {}) {
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    stopAutoRefresh();

    if (config.title) {
      document.title = config.title;
      $('login-title').textContent = config.title;
    }

    const warn = $('login-unconfigured');
    if (config.configured === false) {
      warn.textContent =
        'DASHBOARD_PASSWORD and SESSION_SECRET are not set yet in Cloudflare Pages environment variables.';
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }
  }

  function showApp(config = {}) {
    if (config.title) {
      state.title = config.title;
      document.title = config.title;
      $('brand-title').textContent = config.title;
    }
    if (config.currencySymbol) state.currency = config.currencySymbol;

    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    startAutoRefresh();
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.refreshTimer = setInterval(() => {
      if (!document.hidden && !$('app-view').classList.contains('hidden')) {
        loadOverview(true);
      }
    }, 60_000);
  }

  function stopAutoRefresh() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  async function checkSession() {
    try {
      const res = await fetch('/api/auth', { cache: 'no-store' });
      const data = await res.json();
      if (data.authenticated) {
        showApp(data);
        const r = computeRange(state.range);
        state.from = r.from;
        state.to = r.to;
        $('date-from').value = state.from;
        $('date-to').value = state.to;
        await loadOverview();
      } else {
        showLogin(data);
      }
    } catch {
      showLogin({ configured: true });
      $('login-error').textContent = 'Unable to reach /api/auth.';
      $('login-error').classList.remove('hidden');
    }
  }

  async function loadOverview(silent = false) {
    if (state.loading) return;
    state.loading = true;
    if (!silent) {
      $('refresh-btn').disabled = true;
      $('live-text').textContent = 'Syncing…';
    }

    try {
      const url = `/api/overview?from=${encodeURIComponent(state.from)}&to=${encodeURIComponent(state.to)}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 401) {
        showLogin({ title: state.title, configured: true });
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.data = data;
      renderDashboard(data);

      const updated = new Date(data.updatedAt || Date.now());
      $('live-text').textContent = updated.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch (err) {
      $('live-text').textContent = 'Error';
      const box = $('alerts-box');
      box.textContent = `Failed to load dashboard data: ${err.message}`;
      box.classList.remove('hidden');
    } finally {
      state.loading = false;
      $('refresh-btn').disabled = false;
    }
  }

  function renderDashboard(data) {
    const messages = [];
    if (!data.configured?.meta) messages.push('Meta Ads credentials (META_ADS_TOKEN / META_AD_ACCOUNT_ID) are not configured.');
    if (!data.configured?.cashfree) messages.push('Cashfree credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY) are not configured.');
    if (data.errors?.meta) messages.push(`Meta API: ${data.errors.meta}`);
    if (data.errors?.cashfree) messages.push(`Cashfree API: ${data.errors.cashfree}`);

    const alertsBox = $('alerts-box');
    if (messages.length) {
      alertsBox.innerHTML = messages.map((m) => `<div>${esc(m)}</div>`).join('');
      alertsBox.classList.remove('hidden');
    } else {
      alertsBox.classList.add('hidden');
    }

    const k = data.kpis || {};
    $('kpi-revenue').textContent = fmtMoney(k.realRevenue);
    $('kpi-spend').textContent = fmtMoney(k.adSpend);
    const spendSub = $('kpi-spend-sub');
    if (spendSub) {
      spendSub.textContent =
        k.adSpendRaw !== undefined && k.adSpendRaw !== null
          ? `Incl. 18% GST · ${fmtMoney(k.adSpendRaw)} base`
          : 'Incl. 18% GST';
    }

    const profitEl = $('kpi-profit');
    profitEl.textContent = fmtMoney(k.netProfit, true);
    profitEl.className = `kpi-value ${k.netProfit >= 0 ? 'val-pos' : 'val-neg'}`;

    const roasEl = $('kpi-roas');
    roasEl.textContent = k.trueRoas !== null && k.trueRoas !== undefined ? `${k.trueRoas.toFixed(2)}x` : '—';
    roasEl.className = `kpi-value ${k.trueRoas >= 1 ? 'val-pos' : k.trueRoas !== null ? 'val-gold' : ''}`;

    $('kpi-orders').textContent = fmtInt(k.paidOrders);
    $('kpi-aov').textContent = `Avg order value: ${k.paidOrders > 0 ? fmtMoney(k.aov) : '—'}`;
    $('kpi-abandoned').textContent = fmtInt(k.abandonedOrders);
    $('kpi-abandoned-val').textContent = `Potential value: ${fmtMoney(k.abandonedValue)}`;

    // Reality Check Banner
    const rc = $('reality-check');
    if (data.configured?.meta && data.configured?.cashfree && !state.realityDismissed) {
      const diff = k.missedByMeta || 0;
      const diffNote =
        diff > 0
          ? `<strong>${diff} missed by Meta attribution</strong>`
          : diff < 0
            ? `${Math.abs(diff)} more reported by Meta than paid in gateway`
            : 'Exact match with Meta reporting';
      $('reality-text').innerHTML = `Gateway: <strong>${fmtInt(k.paidOrders)} paid (${esc(
        fmtMoney(k.realRevenue)
      )})</strong> vs. Meta reported: <strong>${fmtInt(k.metaPurchases)}</strong> — ${diffNote}`;
      rc.classList.remove('hidden');
    } else {
      rc.classList.add('hidden');
    }

    renderRevSpendChart(data.daily || []);
    renderProfitCurve(data.daily || []);
    renderProductBars(data.breakdowns?.products || []);
    renderDeviceSourceSplit(data.breakdowns?.devices || [], data.breakdowns?.sources || []);
    renderCampaignsTable(data.campaigns || []);
    renderOrdersTable(data.orders || []);
  }

  function renderRevSpendChart(daily) {
    const el = $('chart-rev-spend');
    if (!daily.length) {
      el.innerHTML = '<div class="chart-empty">No daily data for this range.</div>';
      return;
    }

    const w = 600;
    const h = 220;
    const padL = 48;
    const padR = 14;
    const padT = 16;
    const padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxVal = Math.max(1, ...daily.map((d) => Math.max(d.revenue, d.spend)));
    const stepX = plotW / daily.length;
    const barW = Math.max(4, Math.min(20, stepX * 0.34));

    const gridLines = [0, 0.5, 1].map((t) => {
      const y = padT + plotH - t * plotH;
      const label = fmtMoney(maxVal * t);
      return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${esc(label)}</text>`;
    });

    const showEvery = Math.ceil(daily.length / 7);
    const bars = daily.map((d, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const revH = (d.revenue / maxVal) * plotH;
      const spendH = (d.spend / maxVal) * plotH;
      const revY = padT + plotH - revH;
      const spendY = padT + plotH - spendH;
      const showLabel = i % showEvery === 0 || i === daily.length - 1;
      return `
        <rect x="${cx - barW - 1}" y="${revY}" width="${barW}" height="${Math.max(revH, 0)}" rx="3" fill="var(--green)">
          <title>${esc(d.date)} · Revenue: ${esc(fmtMoney(d.revenue))}</title>
        </rect>
        <rect x="${cx + 1}" y="${spendY}" width="${barW}" height="${Math.max(spendH, 0)}" rx="3" fill="var(--accent)">
          <title>${esc(d.date)} · Spend: ${esc(fmtMoney(d.spend))}</title>
        </rect>
        ${
          showLabel
            ? `<text x="${cx}" y="${h - 8}" text-anchor="middle" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${esc(fmtShortDate(d.date))}</text>`
            : ''
        }`;
    });

    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Daily revenue vs ad spend">${gridLines.join('')}${bars.join('')}</svg>`;
  }

  function renderProfitCurve(daily) {
    const el = $('chart-profit');
    const metaEl = $('profit-curve-meta');
    if (!daily.length) {
      el.innerHTML = '<div class="chart-empty">No profit data for this range.</div>';
      metaEl.textContent = '';
      return;
    }

    const last = daily[daily.length - 1];
    metaEl.textContent = `Net: ${fmtMoney(last.cumulativeProfit, true)}`;

    const w = 600;
    const h = 220;
    const padL = 54;
    const padR = 14;
    const padT = 16;
    const padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const vals = daily.map((d) => d.cumulativeProfit);
    const minVal = Math.min(0, ...vals);
    const maxVal = Math.max(0, ...vals);
    const span = Math.max(1, maxVal - minVal);
    const yOf = (v) => padT + plotH - ((v - minVal) / span) * plotH;
    const xOf = (i) => (daily.length === 1 ? padL + plotW / 2 : padL + (i / (daily.length - 1)) * plotW);

    const zeroY = yOf(0);
    const points = daily.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.cumulativeProfit).toFixed(1)}`);
    const lineColor = last.cumulativeProfit >= 0 ? 'var(--green)' : 'var(--red)';
    const showEvery = Math.ceil(daily.length / 7);

    const labels = daily
      .map((d, i) =>
        i % showEvery === 0 || i === daily.length - 1
          ? `<text x="${xOf(i)}" y="${h - 8}" text-anchor="middle" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${esc(fmtShortDate(d.date))}</text>`
          : ''
      )
      .join('');

    const dots = daily
      .map(
        (d, i) =>
          `<circle cx="${xOf(i)}" cy="${yOf(d.cumulativeProfit)}" r="3.5" fill="${lineColor}"><title>${esc(d.date)} · Cumulative Profit: ${esc(fmtMoney(d.cumulativeProfit, true))}</title></circle>`
      )
      .join('');

    el.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative profit curve">
        <line x1="${padL}" y1="${zeroY}" x2="${w - padR}" y2="${zeroY}" stroke="var(--border)" stroke-width="1.2" />
        <text x="${padL - 8}" y="${yOf(maxVal) + 4}" text-anchor="end" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${esc(fmtMoney(maxVal))}</text>
        <text x="${padL - 8}" y="${yOf(minVal) + 4}" text-anchor="end" fill="var(--muted)" font-size="10" font-family="JetBrains Mono, monospace">${esc(fmtMoney(minVal))}</text>
        <polyline fill="none" stroke="${lineColor}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${points.join(' ')}" />
        ${dots}
        ${labels}
      </svg>`;
  }

  function renderProductBars(products) {
    const el = $('chart-products');
    if (!products.length) {
      el.innerHTML = '<div class="chart-empty">No paid orders in this range.</div>';
      return;
    }
    const maxRev = Math.max(1, ...products.map((p) => p.revenue));
    el.innerHTML = products
      .map((p) => {
        const pct = Math.max(4, (p.revenue / maxRev) * 100);
        return `
          <div class="bar-row">
            <div class="bar-row-head">
              <span class="bar-row-label" title="${esc(p.label)}">${esc(p.label)}</span>
              <span class="bar-row-val">${fmtInt(p.orders)} · ${esc(fmtMoney(p.revenue))}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
          </div>`;
      })
      .join('');
  }

  function renderDeviceSourceSplit(devices, sources) {
    const el = $('chart-devices-sources');
    if (!devices.length && !sources.length) {
      el.innerHTML = '<div class="chart-empty">No paid orders in this range.</div>';
      return;
    }

    const renderGroup = (title, items, fillClass) => {
      const total = Math.max(1, items.reduce((s, x) => s + x.count, 0));
      return (
        `<div class="split-group-title">${esc(title)}</div>` +
        items
          .map((item) => {
            const pct = (item.count / total) * 100;
            return `
              <div class="bar-row">
                <div class="bar-row-head">
                  <span class="bar-row-label">${esc(item.label)}</span>
                  <span class="bar-row-val">${fmtInt(item.count)} (${pct.toFixed(0)}%)</span>
                </div>
                <div class="bar-track"><div class="bar-fill ${fillClass}" style="width:${Math.max(4, pct).toFixed(1)}%"></div></div>
              </div>`;
          })
          .join('')
      );
    };

    el.innerHTML =
      renderGroup('Devices', devices, 'gold') + renderGroup('Sources', sources, 'accent');
  }

  function renderStatusBadge(status) {
    const s = String(status || '').toUpperCase();
    const isActive = s === 'ACTIVE';
    const cls = isActive ? 'badge-active' : 'badge-paused';
    const label = s === 'ACTIVE' ? 'Active' : s === 'PAUSED' ? 'Paused' : s || 'Unknown';
    return `<span class="badge ${cls}"><span class="badge-dot"></span>${esc(label)}</span>`;
  }

  function renderCampaignsTable(campaigns) {
    $('campaigns-count').textContent = `${campaigns.length} campaign${campaigns.length === 1 ? '' : 's'}`;
    const tbody = $('campaigns-tbody');
    if (!campaigns.length) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-cell">No campaigns found for this account.</td></tr>';
      return;
    }

    tbody.innerHTML = campaigns
      .map(
        (c) => `
        <tr class="clickable-row" data-campaign-id="${esc(c.id)}" data-campaign-name="${esc(c.name)}">
          <td><strong>${esc(c.name)}</strong></td>
          <td>${renderStatusBadge(c.status)}</td>
          <td class="num">${c.dailyBudget !== null ? esc(fmtMoney(c.dailyBudget)) : '—'}</td>
          <td class="num">${esc(fmtMoney(c.spend))}</td>
          <td class="num">${fmtInt(c.impressions)}</td>
          <td class="num">${fmtInt(c.reach)}</td>
          <td class="num">${fmtInt(c.linkClicks)}</td>
          <td class="num">${c.ctr.toFixed(2)}%</td>
          <td class="num">${c.cpc > 0 ? esc(fmtMoney(c.cpc)) : '—'}</td>
          <td class="num">${fmtInt(c.metaPurchases)}</td>
          <td class="num">${c.metaCpp !== null ? esc(fmtMoney(c.metaCpp)) : '—'}</td>
        </tr>`
      )
      .join('');
  }

  function renderOrdersTable(orders) {
    const tbody = $('orders-tbody');
    const filtered = orders.filter((o) => {
      if (state.orderFilter === 'paid') return o.isPaid;
      if (state.orderFilter === 'abandoned') return !o.isPaid;
      return true;
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No orders match this filter.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map((o) => {
        const statusCls = o.isPaid ? 'badge-paid' : 'badge-abandoned';
        const statusLabel = o.isPaid ? 'Paid' : o.status === 'EXPIRED' ? 'Expired' : 'Abandoned';
        const sourceBadge = o.hasAdClick
          ? `<span class="badge badge-ad">${esc(o.source)}</span>`
          : `<span class="badge">${esc(o.source)}</span>`;
        const productsText = o.products.length ? o.products.join(' + ') : '—';
        return `
          <tr>
            <td class="mono-sm">${esc(fmtTimeIST(o.createdAt))}</td>
            <td class="mono-sm">${esc(o.orderId)}</td>
            <td title="${esc(productsText)}">${esc(productsText)}</td>
            <td class="num">${esc(fmtMoney(o.amount))}</td>
            <td><span class="badge ${statusCls}">${esc(statusLabel)}</span></td>
            <td>${esc(o.device)} <span class="mono-sm">· ${esc(o.app)}</span></td>
            <td>${sourceBadge}</td>
          </tr>`;
      })
      .join('');
  }

  async function openDrilldown(campaignId, campaignName) {
    $('drilldown-title').textContent = campaignName;
    $('drilldown-body').innerHTML = '<div class="chart-empty">Loading ad sets &amp; ads…</div>';
    $('drilldown-modal').classList.remove('hidden');

    try {
      const url = `/api/campaigns?campaign_id=${encodeURIComponent(campaignId)}&from=${encodeURIComponent(
        state.from
      )}&to=${encodeURIComponent(state.to)}`;
      const res = await fetch(url, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      const buildRows = (rows) =>
        rows.length
          ? rows
              .map(
                (r) => `
                <tr>
                  <td>${esc(r.name)}</td>
                  <td>${renderStatusBadge(r.status)}</td>
                  <td class="num">${esc(fmtMoney(r.spend))}</td>
                  <td class="num">${fmtInt(r.impressions)}</td>
                  <td class="num">${fmtInt(r.linkClicks)}</td>
                  <td class="num">${r.ctr.toFixed(2)}%</td>
                  <td class="num">${fmtInt(r.metaPurchases)}</td>
                </tr>`
              )
              .join('')
          : '<tr><td colspan="7" class="empty-cell">No items found.</td></tr>';

      const head = `
        <thead><tr>
          <th>Name</th><th>Status</th><th class="num">Spend</th>
          <th class="num">Impr.</th><th class="num">Link Clicks</th>
          <th class="num">CTR</th><th class="num">Meta Purch.</th>
        </tr></thead>`;

      $('drilldown-body').innerHTML = `
        <h4>Ad Sets (${data.adsets.length})</h4>
        <div class="table-wrap"><table>${head}<tbody>${buildRows(data.adsets)}</tbody></table></div>
        <h4>Ads (${data.ads.length})</h4>
        <div class="table-wrap"><table>${head}<tbody>${buildRows(data.ads)}</tbody></table></div>`;
    } catch (err) {
      $('drilldown-body').innerHTML = `<div class="chart-empty">Failed to load breakdown: ${esc(err.message)}</div>`;
    }
  }

  function closeDrilldown() {
    $('drilldown-modal').classList.add('hidden');
  }

  // Event bindings
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.classList.add('hidden');
    const btn = $('login-btn');
    btn.disabled = true;

    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('password-input').value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');
      $('password-input').value = '';
      showApp(data);
      const r = computeRange(state.range);
      state.from = r.from;
      state.to = r.to;
      $('date-from').value = state.from;
      $('date-to').value = state.to;
      await loadOverview();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth', { method: 'DELETE' }).catch(() => {});
    showLogin({ title: state.title, configured: true });
  });

  $('refresh-btn').addEventListener('click', () => loadOverview());

  $('theme-btn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  document.querySelectorAll('.topbar-center .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.topbar-center .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const key = btn.dataset.range;
      state.range = key;

      if (key === 'custom') {
        $('custom-range-bar').classList.remove('hidden');
        return;
      }
      $('custom-range-bar').classList.add('hidden');
      const r = computeRange(key);
      state.from = r.from;
      state.to = r.to;
      $('date-from').value = state.from;
      $('date-to').value = state.to;
      loadOverview();
    });
  });

  $('apply-custom-btn').addEventListener('click', () => {
    const f = $('date-from').value;
    const t = $('date-to').value;
    if (!f || !t) return;
    state.from = f <= t ? f : t;
    state.to = f <= t ? t : f;
    loadOverview();
  });

  document.querySelectorAll('[data-order-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-order-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.orderFilter = btn.dataset.orderFilter;
      renderOrdersTable(state.data?.orders || []);
    });
  });

  $('campaigns-tbody').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-campaign-id]');
    if (!row) return;
    openDrilldown(row.dataset.campaignId, row.dataset.campaignName);
  });

  $('drilldown-close').addEventListener('click', closeDrilldown);
  $('drilldown-backdrop').addEventListener('click', closeDrilldown);
  $('reality-close').addEventListener('click', () => {
    state.realityDismissed = true;
    $('reality-check').classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrilldown();
  });

  // Init
  applyTheme(localStorage.getItem('amd_theme') || 'dark');
  checkSession();
})();
