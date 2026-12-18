import { cognitoConfig, expireSession, readSession, resolveAuthMode } from '../auth/cognito.js';

export const localities = [
  'Gomti Nagar',
  'Aliganj',
  'Hazratganj',
  'Indira Nagar',
  'Alambagh',
  'Chowk',
];

export const categories = ['Blankets', 'Jackets', 'Sweaters', 'Gloves', 'Socks'];

const pendingReads = new Map();

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'network_error', connected = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.connected = connected;
  }
}

async function post(action, fields = {}, onConnected) {
  const mode = resolveAuthMode();
  if (mode === 'misconfigured') {
    throw new ApiError('Production authentication is not configured.', { code: 'configuration_error' });
  }
  let headers = { 'Content-Type': 'application/json' };
  let target = '/api';
  if (mode === 'cognito') {
    let config;
    try {
      config = cognitoConfig();
      const session = readSession();
      if (!session) throw new Error('Your sign-in session has expired. Please sign in again.');
      headers.Authorization = `Bearer ${session.accessToken}`;
      target = `${config.apiBaseUrl}/api`;
    } catch (error) {
      expireSession();
      throw new ApiError(error.message || 'Please sign in again to continue.', { status: 401, code: 'unauthorized' });
    }
  }
  let response;
  try {
    response = await fetch(target, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, ...fields }),
    });
  } catch {
    throw new ApiError(mode === 'local'
      ? 'Could not reach the local API. Check that the Vite server is running and try again.'
      : 'Could not reach WarmLink. Check your connection and try again.');
  }

  const connected = response.headers.get('X-WarmLink-Connected') === 'true' || (mode === 'cognito' && response.ok);
  if (connected) onConnected?.();

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('The local API returned an invalid response.', {
      status: response.status,
      code: 'invalid_response',
      connected,
    });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError('The local API returned an invalid response.', {
      status: response.status,
      code: 'invalid_response',
      connected,
    });
  }
  if (!response.ok) {
    if (mode === 'cognito' && response.status === 401) expireSession();
    const messages = {
      401: mode === 'cognito' ? 'Your sign-in session has expired. Please sign in again.' : 'Backend authentication failed. Check DEMO_KEY in frontend/.env.local.',
      409: payload.message || 'This record changed. The latest data has been refreshed.',
      503: payload.code === 'aws_session_expired'
        ? payload.message
        : payload.message || 'The AWS integration is not configured.',
    };
    throw new ApiError(messages[response.status] || payload.message || 'The request could not be completed.', {
      status: response.status,
      code: payload.error || 'api_error',
      connected,
    });
  }
  return payload;
}

function read(action, onConnected) {
  const existing = pendingReads.get(action);
  if (existing) {
    if (onConnected) existing.listeners.add(onConnected);
    return existing.promise;
  }
  const entry = { listeners: new Set(onConnected ? [onConnected] : []), promise: null };
  entry.promise = post(action, {}, () => entry.listeners.forEach((listener) => listener()))
    .finally(() => pendingReads.delete(action));
  pendingReads.set(action, entry);
  return entry.promise;
}

export const getDashboard = (onConnected) => read('dashboard', onConnected);
export const getSnapshot = (onConnected) => read('snapshot', onConnected);
export const getDonations = (onConnected) => read('get_donations', onConnected);
export const getRequests = (onConnected) => read('get_requests', onConnected);
export const getMatches = (onConnected) => read('matches', onConnected);
export const getDeliveries = (onConnected) => read('get_deliveries', onConnected);

export const addDonation = (data, onConnected) => post('add_donation', data, onConnected);
export const addRequest = (data, onConnected) => post('add_request', data, onConnected);
export const parseDonation = (text, onConnected) => post('parse_donation', { text }, onConnected);
export const parseRequest = (text, onConnected) => post('parse_request', { text }, onConnected);
export const reserveMatch = (requestId, allocations, operationId, onConnected) => post('reserve', { requestId, allocations, operationId }, onConnected);
export const markDelivered = (deliveryId, quantity, operationId, onConnected) => post('deliver', { deliveryId, quantity, operationId }, onConnected);
