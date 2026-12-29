import { S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';

/**
 * Build an S3 client for the resolved config.
 *
 * opts:
 *  - forcePathStyle:  boolean override for endpoint-style probing
 *  - capture:         array that receives { hostname, port, protocol, path } per request
 *  - requestChecksumCalculation: 'WHEN_SUPPORTED' | 'WHEN_REQUIRED' (compat toggle)
 */
export function createClient(config, opts = {}) {
  // forcePathStyle precedence:
  //   1. explicit opts.forcePathStyle (endpoint-style probe passes true/false)
  //   2. config.forcePathStyle when it is a real boolean (user pinned a style)
  //   3. true as a safe default only when the caller opts into it via
  //      opts.forcePathStyle — otherwise leave it undefined so the SDK uses
  //      its own default (virtual-hosted) which is what the endpoint-style test
  //      expects when probing vhost mode.
  const resolvedPathStyle =
    opts.forcePathStyle !== undefined
      ? opts.forcePathStyle
      : typeof config.forcePathStyle === 'boolean'
        ? config.forcePathStyle
        : undefined; // let endpoint-style detection decide; SDK defaults to vhost

  const clientOpts = {
    endpoint: config.endpoint,
    region: config.region || 'us-east-1',
    ...(resolvedPathStyle !== undefined && { forcePathStyle: resolvedPathStyle }),
  };

  if (config.accessKeyId && config.secretAccessKey) {
    const credentials = {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    };
    if (config.sessionToken) credentials.sessionToken = config.sessionToken;
    clientOpts.credentials = credentials;
  }
  // no credentials configured -> SDK falls back to the default chain
  // (AWS_ACCESS_KEY_ID / AWS_PROFILE / SSO / EC2 instance role / ...)

  if (opts.requestChecksumCalculation) {
    clientOpts.requestChecksumCalculation = opts.requestChecksumCalculation;
  }
  if (opts.capture) {
    clientOpts.requestHandler = captureHandler(opts.capture);
  }

  return new S3Client(clientOpts);
}

/**
 * Wrap the node http handler so we can record the exact hostname/path of
 * every request. This is what lets the style-detection test prove whether
 * the SDK actually used path-style or virtual-hosted-style URLs.
 */
function captureHandler(sink) {
  const inner = new NodeHttpHandler();
  const handler = {
    handle(request, options) {
      try {
        sink.push({
          protocol: request?.protocol,
          hostname: request?.hostname,
          port: request?.port,
          path: request?.path,
        });
      } catch {
        /* capture is best-effort */
      }
      return inner.handle(request, options);
    },
  };
  for (const m of ['destroy', 'undestroy', 'undestroySocket']) {
    if (typeof inner[m] === 'function') handler[m] = inner[m].bind(inner);
  }
  return handler;
}

/** One-line human description of an SDK/S3 error. */
export function describeError(err) {
  if (err == null) return 'unknown error';
  const http = err.$metadata?.httpStatusCode;
  const code = err.code ?? err.name ?? 'Error';
  let message = String(err.message ?? err).split('\n')[0];
  message = message.replace(/\s*<\/?\?xml[\s\S]*$/, '').replace(/\s*<Error[\s\S]*$/, '');
  message = message.slice(0, 300);
  return [http != null && `HTTP ${http}`, code, message]
    .filter(Boolean)
    .join('  ·  ');
}

/** Extract response headers from a command result ($metadata). */
export function responseHeaders(result) {
  const h = result?.$metadata?.headers ?? result?.$metadata?.httpHeaders;
  if (!h) return null;
  if (typeof h.get === 'function') return h;
  return null;
}

export function headerGet(headers, name) {
  if (!headers) return undefined;
  try {
    return headers.get(name);
  } catch {
    return undefined;
  }
}