import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROJECT_ROOT = join(import.meta.dirname, '..');

function toBool(v) {
  if (v === true  || v === 'true'  || v === '1' || v === 'yes') return true;
  if (v === false || v === 'false' || v === '0' || v === 'no')  return false;
  return undefined;
}

function readConfigFile() {
  const filePath = join(PROJECT_ROOT, 'config.json');
  try {
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, '')); // strip BOM
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`Could not parse config.json:\n${err.message}`);
  }
}

/**
 * Validate and normalise a plain config object.
 * Used by both the CLI (loadConfig) and the web server (buildConfig).
 *
 * Input fields (all optional — omitted fields fall back to defaults):
 *   endpoint, region, bucket, accessKeyId, secretAccessKey, sessionToken,
 *   forcePathStyle, createBucketIfMissing, prefix, partSizeMb, keep
 */
export function buildConfig(input) {
  const endpoint = (String(input.endpoint ?? '')).replace(/\/+$/, '');

  if (!endpoint) {
    throw new Error('Endpoint is required. Provide the URL of your S3-compatible bucket.');
  }
  try { new URL(endpoint); } catch {
    throw new Error(`Invalid endpoint URL: "${endpoint}"`);
  }

  const region          = String(input.region || 'us-east-1');
  const accessKeyId     = String(input.accessKeyId     ?? '');
  const secretAccessKey = String(input.secretAccessKey ?? '');
  const sessionToken    = String(input.sessionToken    ?? '');

  if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
    throw new Error('Provide both Access Key ID and Secret Access Key, or neither.');
  }

  // forcePathStyle: accept boolean, 'true'/'false', or null/undefined for auto
  const rawFps      = input.forcePathStyle;
  const forcePathStyle =
    rawFps === null || rawFps === undefined || rawFps === ''
      ? undefined
      : toBool(rawFps);

  if (!String(input.bucket ?? '').trim()) {
    throw new Error('Bucket name is required.');
  }

  const tlsInsecure = toBool(input.tlsInsecure) ?? false;
  if (tlsInsecure) {
    // Skip certificate verification for self-signed / private-CA endpoints.
    // The SDK client gets an agent that ignores cert errors (s3-client.js);
    // this env var covers the undici fetch() probes (presigned, anonymous),
    // which Node reads per TLS connection.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  return {
    endpoint,
    region,
    bucket:               String(input.bucket ?? ''),
    accessKeyId,
    secretAccessKey,
    sessionToken:         sessionToken || '',
    forcePathStyle,                       // true | false | undefined (auto)
    createBucketIfMissing: toBool(input.createBucketIfMissing) ?? false,
    prefix:     String(input.prefix    ?? 's3forge-verify'),
    partSizeMb: Number(input.partSizeMb ?? 5) || 5,
    keep:       toBool(input.keep) ?? false,
    tlsInsecure,                          // skip TLS certificate verification
  };
}

/**
 * CLI entry point: merges CLI flags → S3_POC_* env vars → config.json,
 * then delegates to buildConfig.
 */
export function loadConfig(cli) {
  const file = readConfigFile();
  const env  = process.env;

  return buildConfig({
    endpoint:        cli.endpoint        ?? env.S3_POC_ENDPOINT          ?? file.endpoint,
    region:          cli.region          ?? env.S3_POC_REGION             ?? file.region,
    bucket:          cli.bucket          ?? env.S3_POC_BUCKET             ?? file.bucket,
    accessKeyId:     (cli.accessKey ?? cli.accessKeyId)
                                         ?? env.S3_POC_ACCESS_KEY_ID      ?? file.accessKeyId,
    secretAccessKey: (cli.secretKey ?? cli.secretAccessKey)
                                         ?? env.S3_POC_SECRET_ACCESS_KEY  ?? file.secretAccessKey,
    sessionToken:    cli.sessionToken    ?? env.S3_POC_SESSION_TOKEN      ?? file.sessionToken,
    forcePathStyle:  cli.pathStyle       ? true
                   : cli.noPathStyle     ? false
                   : (env.S3_POC_FORCE_PATH_STYLE ?? file.forcePathStyle ?? null),
    createBucketIfMissing:
                     (cli.createBucket   ?? env.S3_POC_CREATE_BUCKET      ?? file.createBucketIfMissing),
    prefix:          cli.prefix          ?? env.S3_POC_PREFIX             ?? file.prefix,
    partSizeMb:      cli.partSizeMb      ?? env.S3_POC_PART_SIZE_MB       ?? file.partSizeMb,
    keep:            cli.keep            ?? env.S3_POC_KEEP               ?? file.keep,
    tlsInsecure:     cli.tlsInsecure     ?? env.S3_POC_TLS_INSECURE       ?? file.tlsInsecure,
  });
}
