const COOKIE_NAME = 'amd_session';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      ...extraHeaders,
    },
  });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a));
  const bb = enc.encode(String(b));
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifySessionToken(token, secret) {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [issuedAtStr, nonce, sig] = parts;
  const issuedAt = Number(issuedAtStr);
  if (!Number.isFinite(issuedAt) || !nonce || !sig) return false;
  const maxAgeMs = SESSION_MAX_AGE_SECONDS * 1000;
  const now = Date.now();
  if (issuedAt > now + 60_000 || now - issuedAt > maxAgeMs) return false;
  const expected = await hmacHex(secret, `${issuedAtStr}.${nonce}`);
  return timingSafeEqualStr(sig, expected);
}

async function createSessionToken(secret) {
  const issuedAt = String(Date.now());
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sig = await hmacHex(secret, `${issuedAt}.${nonce}`);
  return `${issuedAt}.${nonce}.${sig}`;
}

function buildCookieHeader(value, maxAge, isHttps) {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push('Secure');
  return attrs.join('; ');
}

function publicConfig(env) {
  return {
    title: env.DASHBOARD_TITLE || 'Ads Manager Dashboard',
    currencySymbol: env.CURRENCY_SYMBOL || '₹',
    configured: Boolean(env.DASHBOARD_PASSWORD && env.SESSION_SECRET),
    metaConfigured: Boolean(env.META_ADS_TOKEN && env.META_AD_ACCOUNT_ID),
    cashfreeConfigured: Boolean(env.CASHFREE_APP_ID && env.CASHFREE_SECRET_KEY),
  };
}

export async function onRequestGet({ request, env }) {
  const config = publicConfig(env);
  if (!config.configured) {
    return json({ authenticated: false, ...config });
  }
  const cookies = parseCookies(request.headers.get('Cookie'));
  const authenticated = await verifySessionToken(cookies[COOKIE_NAME], env.SESSION_SECRET);
  return json({ authenticated, ...config });
}

export async function onRequestPost({ request, env }) {
  if (!env.DASHBOARD_PASSWORD || !env.SESSION_SECRET) {
    return json(
      { error: 'DASHBOARD_PASSWORD and SESSION_SECRET must be set in Cloudflare Pages.' },
      503
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON request body.' }, 400);
  }

  const password = typeof body?.password === 'string' ? body.password : '';
  if (!password) {
    return json({ error: 'Password is required.' }, 400);
  }

  const ok = timingSafeEqualStr(password, env.DASHBOARD_PASSWORD);
  if (!ok) {
    await new Promise((r) => setTimeout(r, 350));
    return json({ error: 'Incorrect password.' }, 401);
  }

  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const token = await createSessionToken(env.SESSION_SECRET);

  return json(
    { authenticated: true, ...publicConfig(env) },
    200,
    { 'Set-Cookie': buildCookieHeader(token, SESSION_MAX_AGE_SECONDS, isHttps) }
  );
}

export async function onRequestDelete({ request }) {
  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  return json(
    { authenticated: false },
    200,
    { 'Set-Cookie': buildCookieHeader('', 0, isHttps) }
  );
}
