import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { createApiMiddleware, createSdkInvoker, MAX_REQUEST_BYTES } from './lambdaApi.js';

const env = {
  AWS_REGION: 'ap-southeast-2',
  AWS_PROFILE: 'warmlink',
  LAMBDA_FUNCTION_NAME: 'WarmLinkBackend',
  DEMO_KEY: 'placeholder-demo-key',
};

function lambdaResponse(statusCode, body) {
  return {
    Payload: Buffer.from(JSON.stringify({
      statusCode,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })),
  };
}

function startMiddleware({ configuration = env, invoke = async () => lambdaResponse(200, { ok: true }) } = {}) {
  const middleware = createApiMiddleware({ env: configuration, invoke });
  return {
    request: async (options = {}) => {
      const body = options.body === undefined ? { action: 'dashboard' } : options.body;
      const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
      const method = options.method ?? 'POST';
      const req = Readable.from([Buffer.from(rawBody)]);
      req.headers = {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'application/json',
        'content-length': method === 'GET' ? '0' : String(Buffer.byteLength(rawBody)),
        ...options.headers,
      };
      req.method = method;
      req.url = options.path ?? '/api';
      const headers = {};
      const res = {
        statusCode: 200,
        body: '',
        setHeader(name, value) { headers[name.toLowerCase()] = value; },
        end(value = '') { this.body = value; },
      };
      await middleware(req, res, () => { res.statusCode = 404; });
      return {
        status: res.statusCode,
        headers: { get: (name) => headers[name.toLowerCase()] ?? null },
        body: JSON.parse(res.body || 'null'),
      };
    },
  };
}

describe('Vite Lambda API middleware', () => {
  const setup = (options) => startMiddleware(options);

  it('creates a reusable sync Lambda client with the named profile provider', async () => {
    let clientCount = 0;
    const providerOptions = [];
    const sent = [];
    const invoke = createSdkInvoker({
      providerFactory: (options) => {
        providerOptions.push(options);
        return async () => { throw new Error('The mocked client does not resolve credentials.'); };
      },
      createClient: (configuration) => {
        clientCount += 1;
        assert.equal(configuration.region, 'ap-southeast-2');
        assert.equal(typeof configuration.credentials, 'function');
        return { send: async (command) => { sent.push(command); return { ok: true }; } };
      },
      createCommand: (input) => input,
    });
    const input = {
      region: 'ap-southeast-2',
      profile: 'warmlink',
      functionName: 'WarmLinkBackend',
      event: { version: '2.0', body: '{"action":"dashboard"}' },
    };

    await invoke(input);
    await invoke({ ...input, event: { version: '2.0', body: '{"action":"matches"}' } });

    assert.equal(clientCount, 1);
    assert.deepEqual(providerOptions, [{ profile: 'warmlink' }]);
    assert.deepEqual(sent.map(({ FunctionName, InvocationType }) => ({ FunctionName, InvocationType })), [
      { FunctionName: 'WarmLinkBackend', InvocationType: 'RequestResponse' },
      { FunctionName: 'WarmLinkBackend', InvocationType: 'RequestResponse' },
    ]);
    assert.deepEqual(JSON.parse(sent[0].Payload.toString()), input.event);
  });

  it('forwards dashboard responses and constructs a v2 event with server-only configuration', async () => {
    let invocation;
    const app = await setup({ invoke: async (input) => {
      invocation = input;
      return lambdaResponse(200, { stats: { availableDonationUnits: 14 } });
    } });
    const response = await app.request();

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { stats: { availableDonationUnits: 14 } });
    assert.equal(response.headers.get('x-warmlink-connected'), 'true');
    assert.equal(invocation.region, 'ap-southeast-2');
    assert.equal(invocation.profile, 'warmlink');
    assert.equal(invocation.functionName, 'WarmLinkBackend');
    assert.deepEqual(invocation.event, {
      version: '2.0',
      routeKey: 'POST /',
      rawPath: '/',
      headers: { 'content-type': 'application/json', 'x-demo-key': 'placeholder-demo-key' },
      requestContext: { http: { method: 'POST', path: '/' } },
      body: '{"action":"dashboard"}',
      isBase64Encoded: false,
    });
  });

  it('allows the uncached consolidated frontend snapshot action', async () => {
    let forwarded;
    const app = await setup({ invoke: async ({ event }) => {
      forwarded = JSON.parse(event.body);
      return lambdaResponse(200, { dashboard: {}, donations: {}, requests: {}, matches: {}, deliveries: {} });
    } });
    const result = await app.request({ body: { action: 'snapshot' } });
    assert.equal(result.status, 200);
    assert.deepEqual(forwarded, { action: 'snapshot' });
    assert.deepEqual(Object.keys(result.body).sort(), ['dashboard', 'deliveries', 'donations', 'matches', 'requests']);
  });

  it('forwards donation and request creation payloads with their application status', async () => {
    const bodies = [];
    const app = await setup({ invoke: async ({ event }) => {
      bodies.push(JSON.parse(event.body));
      return bodies.length === 1
        ? lambdaResponse(201, { donation: { id: 'DONATION#1' } })
        : lambdaResponse(201, { request: { id: 'REQUEST#1' } });
    } });

    const donation = await app.request({ body: { action: 'add_donation', donor: 'Demo donor', category: 'Blankets', quantity: 4, locality: 'Chowk' } });
    const request = await app.request({ body: { action: 'add_request', ngo: 'Demo NGO', category: 'Blankets', quantity: 3, locality: 'Chowk', urgency: 'HIGH' } });

    assert.equal(donation.status, 201);
    assert.equal(request.status, 201);
    assert.deepEqual(bodies[0], { action: 'add_donation', donor: 'Demo donor', category: 'Blankets', quantity: 4, locality: 'Chowk' });
    assert.deepEqual(bodies[1], { action: 'add_request', ngo: 'Demo NGO', category: 'Blankets', quantity: 3, locality: 'Chowk', urgency: 'HIGH' });
  });

  it('forwards only the explicit extraction text for donation and request parsing', async () => {
    const bodies = [];
    const app = await setup({ invoke: async ({ event }) => {
      bodies.push(JSON.parse(event.body));
      return lambdaResponse(200, { category: null, quantity: 20, locality: 'Chowk', urgency: null, missingFields: ['category'] });
    } });
    const text = 'I have 20 blankets in Chowk';
    const donation = await app.request({ body: { action: 'parse_donation', text } });
    const request = await app.request({ body: { action: 'parse_request', text } });

    assert.equal(donation.status, 200);
    assert.equal(request.status, 200);
    assert.deepEqual(bodies, [
      { action: 'parse_donation', text },
      { action: 'parse_request', text },
    ]);
    const rejected = await app.request({ body: { action: 'parse_donation', text, donor: 'not allowed' } });
    assert.equal(rejected.status, 400);
  });

  it('forwards successful reservation, conflicts and delivery confirmation statuses', async () => {
    const forwarded = [];
    const app = await setup({ invoke: async ({ event }) => {
      const body = JSON.parse(event.body);
      forwarded.push(body);
      const action = body.action;
      if (action === 'reserve') return lambdaResponse(201, { delivery: { id: 'DELIVERY#1', status: 'RESERVED' } });
      if (action === 'matches') return lambdaResponse(409, { error: 'request_error', message: 'Donation or request was reserved by another action' });
      return lambdaResponse(200, { delivery: { id: 'DELIVERY#1', status: 'DELIVERED' } });
    } });

    assert.equal((await app.request({ body: { action: 'reserve', donationId: 'DONATION#1', requestId: 'REQUEST#1' } })).status, 201);
    const reservation = {
      action: 'reserve',
      requestId: 'REQUEST#2',
      operationId: '4f8d536b-6c64-4232-a6f2-cd4552f99bc4',
      allocations: [{ donationId: 'DONATION#2', quantity: 12 }, { donationId: 'DONATION#3', quantity: 8 }],
    };
    assert.equal((await app.request({ body: reservation })).status, 201);
    const delivery = {
      action: 'deliver', deliveryId: 'DELIVERY#1', quantity: 3,
      operationId: '9f91b53d-2536-49d6-a475-a4dfebf1c31f',
    };
    assert.equal((await app.request({ body: delivery })).status, 200);
    assert.deepEqual(forwarded[1], reservation);
    assert.deepEqual(forwarded[2], delivery);
    const conflict = await app.request({ body: { action: 'matches' } });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.message, 'Donation or request was reserved by another action');
    assert.equal((await app.request({ body: { action: 'deliver', deliveryId: 'DELIVERY#1' } })).status, 200);
  });

  it('forwards backend authentication and validation errors unchanged', async () => {
    const app = await setup({ invoke: async ({ event }) => {
      const action = JSON.parse(event.body).action;
      return action === 'dashboard'
        ? lambdaResponse(401, { error: 'unauthorized', message: 'A valid X-Demo-Key header is required' })
        : lambdaResponse(400, { error: 'request_error', message: 'quantity must be an integer between 1 and 10000' });
    } });

    const unauthorized = await app.request();
    const invalid = await app.request({ body: { action: 'add_donation', quantity: 0 } });
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.body.message, /X-Demo-Key/);
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.message, /quantity/);
  });

  it('hides Lambda function errors and rejects malformed Lambda responses', async () => {
    const functionError = await setup({ invoke: async () => ({ FunctionError: 'Unhandled', Payload: Buffer.from('{"errorMessage":"sensitive traceback"}') }) });
    const errorResponse = await functionError.request();
    assert.equal(errorResponse.status, 502);
    assert.doesNotMatch(JSON.stringify(errorResponse.body), /sensitive traceback/);

    const malformedJson = await setup({ invoke: async () => ({ Payload: Buffer.from('not-json') }) });
    assert.equal((await malformedJson.request()).status, 502);

    const malformedEnvelope = await setup({ invoke: async () => ({ Payload: Buffer.from('{"statusCode":200,"body":"not-json"}') }) });
    assert.equal((await malformedEnvelope.request()).status, 502);
  });

  it('maps expired credential errors to a safe aws login instruction', async () => {
    const app = await setup({ invoke: async () => {
      const error = new Error('sensitive credential details');
      error.name = 'CredentialsProviderError';
      throw error;
    } });
    const response = await app.request();
    assert.equal(response.status, 503);
    assert.match(response.body.message, /aws login --profile warmlink/);
    assert.doesNotMatch(JSON.stringify(response.body), /sensitive credential details/);
  });

  it('maps AWS permission and transport failures without exposing error details', async () => {
    const app = await setup({ invoke: async () => {
      const error = new Error('authorization header and temporary token details');
      error.name = 'AccessDeniedException';
      throw error;
    } });
    const response = await app.request();
    assert.equal(response.status, 403);
    assert.equal(response.body.error, 'aws_invoke_forbidden');
    assert.doesNotMatch(JSON.stringify(response.body), /authorization header|temporary token/);

    const transport = await setup({ invoke: async () => { throw new Error('private network detail'); } });
    const transportResponse = await transport.request();
    assert.equal(transportResponse.status, 502);
    assert.equal(transportResponse.body.error, 'aws_invoke_failed');
    assert.doesNotMatch(JSON.stringify(transportResponse.body), /private network detail/);
  });

  it('does not invoke Lambda if required environment configuration is missing', async () => {
    let invoked = false;
    const app = await setup({ configuration: { ...env, DEMO_KEY: '' }, invoke: async () => { invoked = true; return lambdaResponse(200, {}); } });
    const response = await app.request();
    assert.equal(response.status, 503);
    assert.equal(invoked, false);
  });

  it('blocks seed_demo, unsupported fields, wrong host/origin, and non-JSON requests', async () => {
    let invoked = false;
    const app = await setup({ invoke: async () => { invoked = true; return lambdaResponse(200, {}); } });

    assert.equal((await app.request({ body: { action: 'seed_demo' } })).status, 404);
    assert.equal((await app.request({ body: { action: 'dashboard', FunctionName: 'OtherFunction' } })).status, 400);
    assert.equal((await app.request({ headers: { host: 'localhost:5173' } })).status, 403);
    assert.equal((await app.request({ headers: { origin: 'https://example.com' } })).status, 403);
    assert.equal((await app.request({ headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal(invoked, false);
  });

  it('rejects malformed JSON, non-object JSON, unsupported methods and oversized requests', async () => {
    const app = await setup();
    assert.equal((await app.request({ body: '{' })).status, 400);
    assert.equal((await app.request({ body: '[]' })).status, 400);
    assert.equal((await app.request({ method: 'GET' })).status, 405);
    const oversized = await app.request({ body: 'x'.repeat(MAX_REQUEST_BYTES + 1) });
    assert.equal(oversized.status, 413);
  });
});
