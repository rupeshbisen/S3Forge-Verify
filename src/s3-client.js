import { S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import https from 'node:https';

/** Shared agent for tlsInsecure mode (created lazily, reused by every client). */
let insecureAgent = null;
const getInsecureAgent = () => (insecureAgent ??= new https.Agent({ rejectUnauthorized: false }));

/**
 * Build an S3 client for the resolved config.
 *
 * opts:
 *  - forcePathStyle:  boolean override for endpoint-style probing
 *  - capture:         array that receives { hostname, port, protocol, path } per request
 *  - requestChecksumCalculation: 'WHEN_SUPPORTED' | 'WHEN_REQUIRED' (compat toggle)
 *
 * config.tlsInsecure: skip certificate verification (self-signed / private CA
 * endpoints). buildConfig mirrors this onto NODE_TLS_REJECT_UNAUTHORIZED so
 * the undici fetch() probes (presigned, anonymous) skip verification too.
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

  const tlsHandlerOpts = config.tlsInsecure === true
    ? { httpsAgent: getInsecureAgent() }
    : undefined;

  if (opts.capture) {
    clientOpts.requestHandler = captureHandler(opts.capture, tlsHandlerOpts);
  } else if (tlsHandlerOpts) {
    clientOpts.requestHandler = new NodeHttpHandler(tlsHandlerOpts);
  }

  return new S3Client(clientOpts);
}

/**
 * Wrap the node http handler so we can record the exact hostname/path of
 * every request. This is what lets the style-detection test prove whether
 * the SDK actually used path-style or virtual-hosted-style URLs.
 */
function captureHandler(sink, tlsOpts) {
  const inner = new NodeHttpHandler(tlsOpts);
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
  // fetch()-based probes throw a bare "fetch failed" TypeError whose cause
  // carries the real story (DEPTH_ZERO_SELF_SIGNED_CERT, ENOTFOUND, …)
  const code = err.code ?? err.cause?.code ?? err.name ?? 'Error';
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

/**
 * Some gateways (Garage & friends) verify the SigV4 credential scope itself
 * and answer with AuthorizationHeaderMalformed, naming the scope they
 * expected:
 *
 *   "unexpected scope: '20261231/us-east-1/s3/aws4_request',
 *    expected: '20261231/garage/s3/aws4_request'"
 *
 * The scope region is part of the signature, so a wrong --region makes every
 * signed request fail. Return the region the service expected, or null.
 */
export function expectedRegionHint(err) {
  const msg = String(err?.message ?? '');
  const m = msg.match(/expected:\s*'[^']*\/([^/]+)\/s3\/aws4_request'/);
  return m ? m[1] : null;
}

/**
 * Does this error look like a TLS/certificate rejection?
 * (DEPTH_ZERO_SELF_SIGNED_CERT, CERT_EXPIRED, "self-signed certificate; …", …)
 */
const TLS_MARKERS = [/SELF_SIGNED/i, /CERTIFICATE/i, /CERT_/i, /SSL/i, /TLS/i, /use-system-ca/i];
export function isTlsError(err) {
  if (!err) return false;
  const text = [err.name, err.code, err.message, err.cause?.code, err.cause?.message]
    .filter(Boolean).join(' ');
  return TLS_MARKERS.some((re) => re.test(text));
}

// ---------------------------------------------------------------------------
// Discovery mode
//
// The user may fill in only endpoint + bucket and hit run: a discovery pass
// that needs no credentials. Style detection then probes with anonymous
// requests (endpoint-style) and the signed tests skip cleanly instead of
// dying with misleading verdicts. The SDK default credential chain may still
// hold credentials (env / profile / SSO / instance role), so "nothing was
// configured" is never assumed dead — the credentials test proves it by
// getting (or not getting) an HTTP answer, and sets vars.chainCredentials.
// ---------------------------------------------------------------------------

/** Are access key + secret key explicitly configured (not just chain-resolvable)? */
export function hasExplicitCredentials(config) {
  return !!(config?.accessKeyId && config?.secretAccessKey);
}

/** True when no credentials were configured and the default chain never answered. */
export function discoveryOnly(ctx) {
  return !hasExplicitCredentials(ctx.config) && ctx.vars.chainCredentials !== true;
}

export const DISCOVERY_SKIP_LINES = [
  'no credentials configured — discovery-only run',
  'hint: fill in access key + secret key (and the right region), then rerun for the full suite',
];