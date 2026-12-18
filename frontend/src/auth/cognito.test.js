import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import {
  completeAuthorizationCode,
  cognitoConfig,
  hostedLoginUrl,
  readSession,
  resolveAuthMode,
  sessionFromTokenResponse,
  sessionRole,
} from './cognito.js';

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function jwt(claims) {
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

const config = {
  domain: 'https://warmlink.auth.ap-southeast-2.amazoncognito.com',
  clientId: 'public-client-id',
  issuer: 'https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_POOL',
  redirectUri: 'https://warmlink.example/auth/callback',
  logoutUri: 'https://warmlink.example/',
  apiBaseUrl: 'https://api.example/prod',
};

test('auth modes default to explicit local development and fail closed in production', () => {
  assert.equal(resolveAuthMode({ DEV: true }), 'local');
  assert.equal(resolveAuthMode({ DEV: true, VITE_AUTH_MODE: 'cognito' }), 'cognito');
  assert.equal(resolveAuthMode({ DEV: true, VITE_AUTH_MODE: 'remote' }), 'misconfigured');
  assert.equal(resolveAuthMode({ PROD: true, VITE_AUTH_MODE: 'local' }), 'misconfigured');
  assert.equal(resolveAuthMode({ PROD: true }), 'misconfigured');
  assert.throws(() => cognitoConfig({ VITE_COGNITO_CLIENT_ID: 'public-id' }, 'https://warmlink.example'), /incomplete/);
});

test('managed login uses authorization code with a PKCE S256 challenge and CSRF state', async () => {
  const storage = new MemoryStorage();
  const redirect = await hostedLoginUrl('login', config, { storage, cryptoImpl: webcrypto, returnTo: '/deliveries' });
  const url = new URL(redirect);
  const pending = JSON.parse(storage.getItem('warmlink.auth.pkce.v1'));
  assert.equal(url.pathname, '/login');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]+$/);
  assert.equal(url.searchParams.get('state'), pending.state);
  assert.equal(pending.returnTo, '/deliveries');
  assert.ok(pending.verifier.length >= 43);
  assert.equal(url.searchParams.has('client_secret'), false);
});

test('signup and password reset use managed login routes', async () => {
  const storage = new MemoryStorage();
  assert.equal(new URL(await hostedLoginUrl('signup', config, { storage, cryptoImpl: webcrypto })).pathname, '/signup');
  assert.equal(new URL(await hostedLoginUrl('forgotPassword', config, { storage, cryptoImpl: webcrypto })).pathname, '/forgotPassword');
});

test('authorization code exchange validates state and uses PKCE without a client secret', async () => {
  const storage = new MemoryStorage();
  await hostedLoginUrl('login', config, { storage, cryptoImpl: webcrypto, returnTo: '/requests' });
  const pending = JSON.parse(storage.getItem('warmlink.auth.pkce.v1'));
  let request;
  const payload = {
    access_token: jwt({ sub: 'cognito-sub', token_use: 'access', exp: 4102444800, 'cognito:groups': ['NGO'] }),
    id_token: jwt({ sub: 'cognito-sub', email: 'member@example.test', name: 'WarmLink Member' }),
    refresh_token: 'opaque-refresh-token',
    token_type: 'Bearer',
  };
  const result = await completeAuthorizationCode(
    `https://warmlink.example/auth/callback?code=one-time-code&state=${encodeURIComponent(pending.state)}`,
    config,
    {
      storage,
      fetchImpl: async (url, options) => {
        request = { url, options, form: new URLSearchParams(options.body) };
        return { ok: true, json: async () => payload };
      },
      now: 1000,
    },
  );
  assert.equal(request.url, `${config.domain}/oauth2/token`);
  assert.equal(request.form.get('grant_type'), 'authorization_code');
  assert.equal(request.form.get('code_verifier'), pending.verifier);
  assert.equal(request.form.has('client_secret'), false);
  assert.equal(result.returnTo, '/requests');
  assert.equal(result.session.email, 'member@example.test');
  assert.equal(sessionRole(result.session), 'NGO');
  assert.equal(readSession(storage, 2000).sub, 'cognito-sub');
});

test('client display role is group based and missing privileged groups means donor', () => {
  const donor = sessionFromTokenResponse({
    access_token: jwt({ sub: 'd', token_use: 'access', exp: 4102444800 }),
    id_token: jwt({ sub: 'd' }), token_type: 'Bearer',
  });
  assert.equal(sessionRole(donor), 'DONOR');
  assert.equal(sessionRole({ groups: ['NGO', 'COORDINATOR'] }), 'COORDINATOR');
});

test('invalid OAuth state and malformed tokens are rejected', async () => {
  const storage = new MemoryStorage();
  await hostedLoginUrl('login', config, { storage, cryptoImpl: webcrypto });
  await assert.rejects(completeAuthorizationCode('https://warmlink.example/auth/callback?code=x&state=wrong', config, { storage }), /cancelled or could not be verified/);
  assert.throws(() => sessionFromTokenResponse({ access_token: 'bad', id_token: 'bad', token_type: 'Bearer' }), /Invalid sign-in response/);
});
