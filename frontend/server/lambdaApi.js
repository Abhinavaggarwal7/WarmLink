import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

const API_PATH = '/api';
const EXPECTED_HOST = '127.0.0.1:5173';
const EXPECTED_ORIGIN = 'http://127.0.0.1:5173';
export const MAX_REQUEST_BYTES = 32 * 1024;

const ACTION_FIELDS = Object.freeze({
  snapshot: [],
  dashboard: [],
  get_donations: [],
  parse_donation: ['text'],
  add_donation: ['donor', 'category', 'quantity', 'locality'],
  get_requests: [],
  parse_request: ['text'],
  add_request: ['ngo', 'category', 'quantity', 'locality', 'urgency'],
  matches: [],
  reserve: ['donationId', 'requestId', 'allocations', 'operationId'],
  get_deliveries: [],
  deliver: ['deliveryId', 'quantity', 'operationId'],
});

function sendJson(res, statusCode, payload, connected = false) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (connected) res.setHeader('X-WarmLink-Connected', 'true');
  res.end(JSON.stringify(payload));
}

function httpError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

async function readJson(req) {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      throw httpError(400, 'bad_request', 'Content-Length is invalid.');
    }
    if (declaredLength > MAX_REQUEST_BYTES) {
      req.resume();
      throw httpError(413, 'payload_too_large', 'Request body is too large.');
    }
  }

  const chunks = [];
  let byteLength = 0;
  for await (const chunk of req) {
    byteLength += chunk.length;
    if (byteLength > MAX_REQUEST_BYTES) {
      req.resume();
      throw httpError(413, 'payload_too_large', 'Request body is too large.');
    }
    chunks.push(chunk);
  }

  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'bad_request', 'Request body must be valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'bad_request', 'Request body must be a JSON object.');
  }
  return value;
}

function allowedActionBody(body) {
  const action = body.action;
  if (typeof action !== 'string' || !Object.hasOwn(ACTION_FIELDS, action)) {
    throw httpError(404, 'not_found', 'This API action is not available.');
  }
  const accepted = new Set(['action', ...ACTION_FIELDS[action]]);
  if (Object.keys(body).some((key) => !accepted.has(key))) {
    throw httpError(400, 'bad_request', 'Request contains unsupported fields.');
  }
  return Object.fromEntries(
    ['action', ...ACTION_FIELDS[action]]
      .filter((key) => Object.hasOwn(body, key))
      .map((key) => [key, body[key]]),
  );
}

function configuredValues(env) {
  const required = ['AWS_REGION', 'AWS_PROFILE', 'LAMBDA_FUNCTION_NAME', 'DEMO_KEY'];
  const missing = required.filter((key) => typeof env[key] !== 'string' || !env[key].trim());
  return missing.length ? { missing } : { missing: [] };
}

function isExpiredOrUnavailableCredentials(error) {
  const name = `${error?.name ?? ''} ${error?.Code ?? ''}`;
  return /credential|token|login|sso|expired|invalidclienttoken/i.test(name);
}

function awsErrorCode(error) {
  return `${error?.name ?? ''} ${error?.Code ?? ''} ${error?.code ?? ''}`;
}

export function createSdkInvoker({
  createClient = (configuration) => new LambdaClient(configuration),
  createCommand = (input) => new InvokeCommand(input),
  providerFactory = fromNodeProviderChain,
} = {}) {
  let client;
  return async ({ region, profile, functionName, event }) => {
    if (!client) {
      client = createClient({
        region,
        credentials: providerFactory({ profile }),
      });
    }
    return client.send(createCommand({
      FunctionName: functionName,
      InvocationType: 'RequestResponse',
      Payload: Buffer.from(JSON.stringify(event)),
    }));
  };
}

function decodeLambdaResponse(result) {
  if (result?.FunctionError) {
    throw httpError(502, 'lambda_error', 'The backend failed to process the request.');
  }
  if (!(result?.Payload instanceof Uint8Array) || result.Payload.byteLength === 0) {
    throw httpError(502, 'bad_lambda_response', 'The backend returned an invalid response.');
  }

  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder().decode(result.Payload));
  } catch {
    throw httpError(502, 'bad_lambda_response', 'The backend returned an invalid response.');
  }

  const statusCode = envelope?.statusCode;
  if (!Number.isInteger(statusCode) || statusCode < 200 || statusCode > 599) {
    throw httpError(502, 'bad_lambda_response', 'The backend returned an invalid response.');
  }

  let body;
  try {
    body = typeof envelope.body === 'string' ? JSON.parse(envelope.body) : envelope.body;
  } catch {
    throw httpError(502, 'bad_lambda_response', 'The backend returned an invalid response.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(502, 'bad_lambda_response', 'The backend returned an invalid response.');
  }
  return { statusCode, body };
}

export function createApiMiddleware({ env, invoke = createSdkInvoker() }) {
  return async function lambdaApiMiddleware(req, res, next) {
    let pathname;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      sendJson(res, 400, { error: 'bad_request', message: 'Request path is invalid.' });
      return;
    }
    if (pathname !== API_PATH) {
      next();
      return;
    }

    if (req.headers.host !== EXPECTED_HOST) {
      sendJson(res, 403, { error: 'forbidden', message: 'This local API only accepts requests from the configured host.' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && origin !== EXPECTED_ORIGIN) {
      sendJson(res, 403, { error: 'forbidden', message: 'This local API only accepts requests from the configured origin.' });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Use POST.' });
      return;
    }
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(req.headers['content-type'] ?? '')) {
      sendJson(res, 415, { error: 'unsupported_media_type', message: 'Content-Type must be application/json.' });
      return;
    }

    try {
      const body = allowedActionBody(await readJson(req));
      const { missing } = configuredValues(env);
      if (missing.length) {
        sendJson(res, 503, {
          error: 'configuration_error',
          message: 'AWS integration is not configured. Set the server-side environment variables and restart Vite.',
        });
        return;
      }

      const event = {
        version: '2.0',
        routeKey: 'POST /',
        rawPath: '/',
        headers: {
          'content-type': 'application/json',
          'x-demo-key': env.DEMO_KEY,
        },
        requestContext: { http: { method: 'POST', path: '/' } },
        body: JSON.stringify(body),
        isBase64Encoded: false,
      };

      let result;
      try {
        result = await invoke({
          region: env.AWS_REGION,
          profile: env.AWS_PROFILE,
          functionName: env.LAMBDA_FUNCTION_NAME,
          event,
        });
      } catch (error) {
        if (isExpiredOrUnavailableCredentials(error)) {
          sendJson(res, 503, {
            error: 'aws_session_expired',
            message: `AWS credentials are unavailable or expired. Run aws login --profile ${env.AWS_PROFILE}, then restart Vite.`,
          });
          return;
        }
        if (/accessdenied|unauthorized/i.test(awsErrorCode(error))) {
          sendJson(res, 403, {
            error: 'aws_invoke_forbidden',
            message: 'The AWS profile is not permitted to invoke the configured Lambda function.',
          });
          return;
        }
        if (/resourcenotfound/i.test(awsErrorCode(error))) {
          sendJson(res, 502, {
            error: 'lambda_not_found',
            message: 'The configured Lambda function could not be found in the selected AWS account and region.',
          });
          return;
        }
        sendJson(res, 502, { error: 'aws_invoke_failed', message: 'The AWS backend could not be reached. Check the local AWS session and try again.' });
        return;
      }

      const response = decodeLambdaResponse(result);
      sendJson(res, response.statusCode, response.body, true);
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
      const code = typeof error?.code === 'string' ? error.code : 'internal_error';
      const message = typeof error?.message === 'string' && statusCode < 500
        ? error.message
        : 'The local API could not complete the request.';
      sendJson(res, statusCode, { error: code, message });
    }
  };
}

export function createLambdaApiPlugin(env) {
  const middleware = createApiMiddleware({ env });
  return {
    name: 'warmlink-lambda-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
