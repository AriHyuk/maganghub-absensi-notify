import fs from 'fs';
import path from 'path';
import axios from 'axios';

let memorySession = {
  token: process.env.AUTH_TOKEN || null,
  cookie: process.env.COOKIE || null,
  updatedAt: null,
};

function getKvCredentials() {
  const envKeys = Object.keys(process.env);
  
  let url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || process.env.REDIS_REST_API_URL || process.env.STORAGE_REST_API_URL || process.env.STORAGE_URL;
  let token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || process.env.REDIS_REST_API_TOKEN || process.env.STORAGE_REST_API_TOKEN || process.env.STORAGE_TOKEN;

  if (!url) {
    const foundKey = envKeys.find(k => 
      (k.includes('REDIS') || k.includes('UPSTASH') || k.includes('KV') || k.includes('STORAGE')) &&
      (k.endsWith('_URL') || k.endsWith('_REST_API_URL'))
    );
    if (foundKey) url = process.env[foundKey];
  }

  if (!token) {
    const foundKey = envKeys.find(k => 
      (k.includes('REDIS') || k.includes('UPSTASH') || k.includes('KV') || k.includes('STORAGE')) &&
      (k.endsWith('_TOKEN') || k.endsWith('_REST_API_TOKEN'))
    );
    if (foundKey) token = process.env[foundKey];
  }

  return { url, token };
}

const REFRESH_COOLDOWN_MS = 15 * 60_000;

let refreshState = {
  lastFailureAt: 0,
  lastSuccessAt: 0,
  lastError: null,
};

export function mergeCookies(existingCookie = '', setCookieHeaders = []) {
  const jar = new Map();
  const addPair = (pair, allowDelete = false) => {
    const eq = pair.indexOf('=');
    if (eq <= 0) return;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) return;
    if (!value && allowDelete) {
      jar.delete(name);
    } else if (value) {
      jar.set(name, value);
    }
  };

  for (const part of String(existingCookie || '').split(';')) {
    if (part.trim()) addPair(part.trim(), false);
  }
  for (const header of Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders]) {
    if (typeof header !== 'string' || !header.trim()) continue;
    const [pair, ...attrs] = header.split(';');
    const expired = attrs.some((a) => /^max-age=0$/i.test(a.trim()) || /^expires=.*1970/i.test(a.trim()));
    addPair(pair.trim(), expired);
  }
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

export function getRefreshStatus() {
  return {
    ...refreshState,
    cooldownUntil: refreshState.lastFailureAt ? refreshState.lastFailureAt + REFRESH_COOLDOWN_MS : 0,
  };
}

export function resetRefreshCooldown() {
  refreshState.lastFailureAt = 0;
  refreshState.lastError = null;
}

export async function getSession() {
  const { url: KV_URL, token: KV_TOKEN } = getKvCredentials();
  if (KV_URL && KV_TOKEN) {
    try {
      const res = await axios.get(`${KV_URL}/get/magang_session`, {
        headers: { Authorization: `Bearer ${KV_TOKEN}` },
        timeout: 3500,
      });
      const data = res.data?.result;
      if (data) {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        if (parsed.token) {
          memorySession = { ...memorySession, ...parsed };
          return memorySession;
        }
      }
    } catch (e) {
      console.warn('⚠️ Gagal membaca sesi dari KV:', e.message);
    }
  }

  if (!memorySession.updatedAt) {
    try {
      const stateFile = path.resolve('.state.json');
      if (fs.existsSync(stateFile)) {
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
        if (saved.authToken) memorySession.token = saved.authToken;
        if (saved.cookie) memorySession.cookie = saved.cookie;
        if (saved.lastTokenUpdate) memorySession.updatedAt = saved.lastTokenUpdate;
      }
    } catch (_) {}
  }

  if (memorySession.token) {
    return memorySession;
  }

  return {
    token: process.env.AUTH_TOKEN || null,
    cookie: process.env.COOKIE || null,
    updatedAt: memorySession.updatedAt,
  };
}

export async function saveSession({ token, cookie }) {
  if (token) memorySession.token = token.trim().replace(/^Bearer\s+/i, '');
  if (cookie) {
    memorySession.cookie = cookie.trim();
    resetRefreshCooldown();
  }
  memorySession.updatedAt = new Date().toISOString();

  const { url: KV_URL, token: KV_TOKEN } = getKvCredentials();
  if (KV_URL && KV_TOKEN) {
    try {
      await axios.post(
        `${KV_URL}/set/magang_session`,
        JSON.stringify(memorySession),
        {
          headers: { Authorization: `Bearer ${KV_TOKEN}` },
          timeout: 4000,
        }
      );
      console.log('✅ Sesi berhasil disimpan ke Vercel KV!');
    } catch (e) {
      console.warn('⚠️ Gagal menulis sesi ke KV:', e.message);
    }
  }

  try {
    const stateFile = path.resolve('.state.json');
    const envFile = path.resolve('.env');
    let state = {};
    if (fs.existsSync(stateFile)) {
      state = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
    }
    if (memorySession.token) state.authToken = memorySession.token;
    if (memorySession.cookie) state.cookie = memorySession.cookie;
    state.lastTokenUpdate = memorySession.updatedAt;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

    if (fs.existsSync(envFile)) {
      let envContent = fs.readFileSync(envFile, 'utf-8');
      if (memorySession.token && /^AUTH_TOKEN=/m.test(envContent)) {
        envContent = envContent.replace(/^AUTH_TOKEN=.*/m, () => `AUTH_TOKEN=${memorySession.token}`);
      }
      if (memorySession.cookie && /^COOKIE=/m.test(envContent)) {
        envContent = envContent.replace(/^COOKIE=.*/m, () => `COOKIE=${memorySession.cookie}`);
      }
      fs.writeFileSync(envFile, envContent, 'utf-8');
    }
  } catch (_) {}

  return memorySession;
}

export async function refreshAccessToken(currentCookie, { force = false } = {}) {
  if (!currentCookie) {
    refreshState.lastError = { status: 400, message: 'Cookie belum tersedia.' };
    return null;
  }
  if (!force && refreshState.lastFailureAt && Date.now() - refreshState.lastFailureAt < REFRESH_COOLDOWN_MS) {
    return null;
  }
  console.log('🔄 Mencoba auto-refresh access token ke MagangHub...');
  try {
    const res = await axios.post(
      'https://monev-api.maganghub.kemnaker.go.id/api/v1/auth/refresh',
      null,
      {
        headers: {
          Cookie: currentCookie,
          Origin: 'https://monev.maganghub.kemnaker.go.id',
          Referer: 'https://monev.maganghub.kemnaker.go.id/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        timeout: 10000,
      }
    );

    const newToken = res.data?.access_token || res.data?.token || res.data?.data?.token;
    if (newToken) {
      let newCookie = currentCookie;
      const setCookies = res.headers?.['set-cookie'];
      if (setCookies && setCookies.length > 0) {
        newCookie = mergeCookies(currentCookie, setCookies);
      }

      refreshState.lastFailureAt = 0;
      refreshState.lastSuccessAt = Date.now();
      refreshState.lastError = null;
      await saveSession({ token: newToken, cookie: newCookie });
      return { token: newToken, cookie: newCookie };
    }
    refreshState.lastFailureAt = Date.now();
    refreshState.lastError = { status: res.status || 500, message: 'Response refresh tidak memuat token baru.' };
  } catch (err) {
    const errData = err.response?.data;
    refreshState.lastFailureAt = Date.now();
    refreshState.lastError = {
      status: err.response?.status || null,
      code: errData?.error_code || err.code || null,
      message: errData?.message || err.message,
    };
    console.error('❌ Auto-refresh gagal:', errData || err.message);
  }
  return null;
}
