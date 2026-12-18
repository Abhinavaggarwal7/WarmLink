const SESSION_KEY = 'warmlink.auth.session.v1';
const PKCE_KEY = 'warmlink.auth.pkce.v1';

export function resolveAuthMode(env = import.meta.env ?? {}) {
  if (env.VITE_AUTH_MODE === 'cognito') return 'cognito';
  if (env.VITE_AUTH_MODE === 'local') return env.DEV === true ? 'local' : 'misconfigured';
  if (!env.VITE_AUTH_MODE) return env.DEV === true ? 'local' : 'misconfigured';
  return 'misconfigured';
}

export function cognitoConfig(env = import.meta.env ?? {}, origin = globalThis.location?.origin ?? '') {
  const config = {
    domain: env.VITE_COGNITO_DOMAIN?.replace(/\/$/, ''),
    clientId: env.VITE_COGNITO_CLIENT_ID,
    issuer: env.VITE_COGNITO_ISSUER?.replace(/\/$/, ''),
    redirectUri: env.VITE_COGNITO_REDIRECT_URI || `${origin}/auth/callback`,
    logoutUri: env.VITE_COGNITO_LOGOUT_URI || origin,
    apiBaseUrl: env.VITE_API_BASE_URL?.replace(/\/$/, ''),
  };
  const missing = Object.entries(config).filter(([, value]) => typeof value !== 'string' || !value.trim()).map(([key]) => key);
  if (missing.length) throw new Error('Cognito configuration is incomplete.');
  for (const key of ['domain', 'issuer']) {
    let parsed;
    try { parsed = new URL(config[key]); } catch { throw new Error('Cognito configuration is invalid.'); }
    if (parsed.protocol !== 'https:') throw new Error('Cognito configuration must use HTTPS.');
  }
  for (const key of ['redirectUri', 'logoutUri', 'apiBaseUrl']) {
    let parsed;
    try { parsed = new URL(config[key]); } catch { throw new Error('Cognito configuration is invalid.'); }
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      throw new Error('Cognito configuration must use HTTPS.');
    }
  }
  return config;
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomValue(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(bytes);
  return base64Url(bytes);
}

export async function createPkcePair(cryptoImpl = globalThis.crypto) {
  const verifier = randomValue(cryptoImpl);
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export async function hostedLoginUrl(intent, config, {
  storage = globalThis.sessionStorage,
  cryptoImpl = globalThis.crypto,
  returnTo = '/',
} = {}) {
  if (!['login', 'signup', 'forgotPassword'].includes(intent)) throw new Error('Unsupported sign-in action.');
  const { verifier, challenge } = await createPkcePair(cryptoImpl);
  const state = randomValue(cryptoImpl);
  storage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo }));
  const url = new URL(`${config.domain}/${intent}`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

export function decodeJwtPayload(token) {
  if (typeof token !== 'string') throw new Error('Invalid sign-in response.');
  const segment = token.split('.')[1];
  if (!segment) throw new Error('Invalid sign-in response.');
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  try {
    return JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')));
  } catch {
    throw new Error('Invalid sign-in response.');
  }
}

export function sessionFromTokenResponse(payload, now = Date.now()) {
  if (!payload || typeof payload.access_token !== 'string' || typeof payload.id_token !== 'string' || payload.token_type?.toLowerCase() !== 'bearer') {
    throw new Error('Sign-in did not return a valid session.');
  }
  const claims = decodeJwtPayload(payload.access_token);
  const identity = decodeJwtPayload(payload.id_token);
  const expiresAt = Number(claims.exp) * 1000;
  if (
    claims.token_use !== 'access'
    || typeof claims.sub !== 'string' || !claims.sub
    || identity.sub !== claims.sub
    || !Number.isFinite(expiresAt) || !Number.isInteger(Number(claims.exp))
    || expiresAt <= now
  ) {
    throw new Error('Sign-in did not return a valid session.');
  }
  return {
    accessToken: payload.access_token,
    expiresAt,
    sub: claims.sub,
    groups: Array.isArray(claims['cognito:groups']) ? claims['cognito:groups'].filter((group) => typeof group === 'string') : [],
    email: typeof identity.email === 'string' ? identity.email : '',
    name: typeof identity.name === 'string' ? identity.name : (typeof identity.email === 'string' ? identity.email : 'WarmLink user'),
    createdAt: now,
  };
}

export function sessionRole(session) {
  const groups = session?.groups ?? [];
  return groups.includes('COORDINATOR') ? 'COORDINATOR' : groups.includes('NGO') ? 'NGO' : 'DONOR';
}

export function readSession(storage = globalThis.sessionStorage, now = Date.now()) {
  try {
    const session = JSON.parse(storage.getItem(SESSION_KEY) || 'null');
    if (!session || typeof session.accessToken !== 'string' || !Number.isFinite(session.expiresAt) || session.expiresAt <= now) {
      storage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    storage.removeItem(SESSION_KEY);
    return null;
  }
}

export function saveSession(session, storage = globalThis.sessionStorage) {
  storage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(storage = globalThis.sessionStorage) {
  storage.removeItem(SESSION_KEY);
  storage.removeItem(PKCE_KEY);
}

export async function completeAuthorizationCode(url, config, {
  storage = globalThis.sessionStorage,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
} = {}) {
  const callback = new URL(url);
  const returnedState = callback.searchParams.get('state');
  const code = callback.searchParams.get('code');
  let pending = null;
  try { pending = JSON.parse(storage.getItem(PKCE_KEY) || 'null'); } catch { /* invalid local state is treated as an interrupted flow */ }
  storage.removeItem(PKCE_KEY);
  if (callback.searchParams.has('error') || !pending || !code || !returnedState || returnedState !== pending.state) {
    throw new Error('Sign-in was cancelled or could not be verified. Please try again.');
  }
  let response;
  try {
    response = await fetchImpl(`${config.domain}/oauth2/token`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: config.clientId,
        code,
        redirect_uri: config.redirectUri,
        code_verifier: pending.verifier,
      }),
    });
  } catch {
    throw new Error('Sign-in service could not be reached. Please try again.');
  }
  if (!response.ok) throw new Error('Sign-in could not be completed. Please try again.');
  let tokenPayload;
  try { tokenPayload = await response.json(); } catch { throw new Error('Sign-in returned an invalid response. Please try again.'); }
  const session = sessionFromTokenResponse(tokenPayload, now);
  saveSession(session, storage);
  return { session, returnTo: typeof pending.returnTo === 'string' && /^\/(?!\/)/.test(pending.returnTo) ? pending.returnTo : '/' };
}

export function sessionExpiredEvent() {
  globalThis.dispatchEvent?.(new Event('warmlink:auth-expired'));
}

export function expireSession(storage = globalThis.sessionStorage) {
  clearSession(storage);
  sessionExpiredEvent();
}

export function logoutUrl(config) {
  const url = new URL(`${config.domain}/logout`);
  url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.logoutUri }).toString();
  return url.toString();
}
