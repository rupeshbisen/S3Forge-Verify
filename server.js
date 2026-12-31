/**
 * S3Forge Verify — web server
 *
 * Serves the UI on http://localhost:3000
 * POST /run-probe       — streams probe results as Server-Sent Events
 * POST /manual-upload   — uploads a user-chosen file and returns a presigned GET URL
 */

import http   from 'node:http';
import fs     from 'node:fs';
import path   from 'node:path';
import os     from 'node:os';
import { fileURLToPath } from 'node:url';

import { S3Client, PutObjectCommand, GetObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { createClient, describeError } from './src/s3-client.js';
import { buildConfig } from './src/config.js';
import { tests } from './src/tests/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC    = path.join(__dirname, 'public');
const PORT      = Number(process.env.PORT ?? 3737);

// ---------------------------------------------------------------------------
// Test context (same shape as index.js makeContext)
// ---------------------------------------------------------------------------
function makeContext(config) {
  const prefix = (config.prefix || 's3forge-verify').replace(/\/+$/, '');
  const keys = {
    main:      `${prefix}/upload-test.txt`,
    copy:      `${prefix}/copy-test.txt`,
    presigned: `${prefix}/presigned-test.txt`,
    multipart: `${prefix}/multipart-test.bin`,
  };
  const tracked = new Set();
  const notes   = new Map();
  let   client  = createClient(config);
  return {
    config, keys, vars: {},
    get client()     { return client; },
    useClient(next)  { client = next; },
    newClient(opts)  { return createClient(config, opts); },
    track(key)       { tracked.add(key); },
    trackedKeys()    { return [...tracked]; },
    note(k, v)       { notes.set(k, v); },
    notes,
    describeError,
    verbose: false,
  };
}

// ---------------------------------------------------------------------------
// SSE helper
// ---------------------------------------------------------------------------
function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ---------------------------------------------------------------------------
// Stop provision
// ---------------------------------------------------------------------------
// The UI's Stop button does two things: it aborts the SSE stream AND POSTs
// /stop-probe. The abort alone is not always enough — undici can keep the
// socket open after an abort (it drains the body) — so the run registry is
// the reliable signal and the socket listeners in handleRunProbe are the
// backup. Only one run is ever in flight; a second /run-probe replaces it.
let activeRun = null; // { stopped: boolean } | null

// ---------------------------------------------------------------------------
// POST /run-probe — streams every test result live via SSE
//
// Stop provision: when the client aborts the stream (the UI's Stop button),
// 'close'/'aborted' fire on the request. The loop notices between tests,
// skips the remainder, and still runs cleanup — so a stopped probe never
// leaves test objects orphaned in the bucket.
// ---------------------------------------------------------------------------
async function handleRunProbe(rawBody, req, res) {
  res.writeHead(200, {
    'Content-Type':  'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection':    'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  let config;
  let onlyIds = [];
  try {
    const body = JSON.parse(rawBody.toString('utf8') || '{}');
    config  = buildConfig(body);
    onlyIds = String(body.only ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  } catch (err) {
    sse(res, 'config-error', { message: err.message });
    res.end();
    return;
  }

  let clientGone = false;
  const markGone = () => { clientGone = true; };
  req.on('close', markGone);
  req.on('aborted', markGone);
  req.on('error', () => {});   // abort noise must not crash the process
  res.on('error', () => {});

  const run = { stopped: false };
  activeRun = run;
  const isStopped = () => clientGone || run.stopped;

  try {
    const ctx      = makeContext(config);
    const selected = onlyIds.length
      ? tests.filter((t) => onlyIds.some((o) => t.id.includes(o) || o.includes(t.id)))
      : tests;
    const total = selected.length;

    const runTest = async (test, index) => {
      if (!isStopped()) sse(res, 'test-start', { index, total, id: test.id, title: test.title });

      const t0 = Date.now();
      let result;
      try {
        result = (await test.run(ctx)) ?? {};
        if (!result.status) result.status = 'pass';
      } catch (err) {
        result = { status: 'fail', lines: [describeError(err)] };
      }
      result.ms = Date.now() - t0;

      if (!isStopped()) {
        sse(res, 'test-result', {
          index,
          id:     test.id,
          title:  test.title,
          status: result.status,
          lines:  result.lines ?? [],
          ms:     result.ms,
        });
      }
    };

    const ran = [];
    let stopped = false;
    for (let i = 0; i < selected.length; i++) {
      if (isStopped()) { stopped = true; break; }
      ran.push(selected[i]);
      await runTest(selected[i], i + 1);
    }

    // Cleanup always runs when objects were written — even if --only or a stop
    // meant it never got its turn in the loop.
    const cleanupTest = tests.find((t) => t.cleanup);
    if (cleanupTest && !ran.includes(cleanupTest) && ctx.trackedKeys().length > 0) {
      await runTest(cleanupTest, total + 1);
    }

    if (stopped) {
      console.log(`  · probe stopped by client after ${ran.length}/${total} test${ran.length === 1 ? '' : 's'} (${clientGone ? 'socket closed' : 'stop flag'})`);
    }

    if (!isStopped()) {
      // Build final report
      const report       = {};
      const presignedUrl = ctx.notes.get('presigned GET url');
      for (const [k, v] of ctx.notes) {
        if (k !== 'presigned GET url') report[k] = String(v);
      }
      sse(res, 'done', { report, presignedUrl: presignedUrl ?? null });
    }
    res.end();
  } finally {
    if (activeRun === run) activeRun = null;
  }
}

// ---------------------------------------------------------------------------
// POST /manual-upload — upload a file picked by the user, return presigned URL
// ---------------------------------------------------------------------------

/**
 * Resolve the addressing style for manual uploads.
 *
 * The probe pipeline resolves this with its endpoint-style test; manual
 * upload has no such test, so an "auto" config would fall through to the
 * SDK default (virtual-hosted) and fail on path-style-only endpoints with
 * a DNS error. Same two-step HeadBucket probe as the test:
 * any S3-semantics answer (200/403/404) proves the request URL routed.
 */
async function detectAddressingStyle(config) {
  if (config.forcePathStyle != null) return config.forcePathStyle;

  for (const forcePathStyle of [true, false]) {
    const client = createClient(config, { forcePathStyle });
    try {
      await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
      return forcePathStyle;
    } catch (err) {
      const http = err.$metadata?.httpStatusCode;
      const answered =
        http === 403 || http === 404 ||
        err.name === 'Forbidden' || err.name === 'NotFound' || err.name === 'BucketNotFoundException';
      if (answered) return forcePathStyle;
      // network-level failure (DNS / connect) → try the other style
    }
  }
  return true; // neither style answered — path style is the safer default
}

async function handleManualUpload(req, res) {
  const contentType   = req.headers['content-type'] ?? '';
  const boundaryMatch = contentType.match(/boundary=(.+)$/i);
  if (!boundaryMatch) return jsonError(res, 400, 'Expected multipart/form-data');

  const buf      = await readBody(req);
  const parts    = parseMultipart(buf, '--' + boundaryMatch[1]);
  const field    = (name) => parts.find((p) => p.name === name)?.text ?? '';
  const filePart = parts.find((p) => p.filename);

  if (!filePart) return jsonError(res, 400, 'No file in the request');

  let config;
  try {
    config = buildConfig({
      endpoint:        field('endpoint'),
      region:          field('region') || 'us-east-1',
      bucket:          field('bucket'),
      accessKeyId:     field('accessKeyId'),
      secretAccessKey: field('secretAccessKey'),
      sessionToken:    field('sessionToken'),
      forcePathStyle:  field('forcePathStyle') || null,
      prefix:          field('prefix') || 's3forge-verify',
    });
  } catch (err) {
    return jsonError(res, 400, err.message);
  }

  const key    = `${config.prefix}/manual/${filePart.filename}`;
  const client = createClient(config, { forcePathStyle: await detectAddressingStyle(config) });

  try {
    await client.send(new PutObjectCommand({
      Bucket:      config.bucket,
      Key:         key,
      Body:        filePart.data,
      ContentType: filePart.contentType || 'application/octet-stream',
    }));

    const presignedUrl = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: config.bucket, Key: key }),
      { expiresIn: 3600 }
    );

    jsonOk(res, { key, size: filePart.data.length, presignedUrl });
  } catch (err) {
    jsonError(res, 500, describeError(err));
  }
}

// ---------------------------------------------------------------------------
// HTTP router
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  try {
    if (req.method === 'POST' && url.pathname === '/run-probe') {
      await handleRunProbe(await readBody(req), req, res);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/stop-probe') {
      const active = activeRun;
      if (active) active.stopped = true;
      jsonOk(res, { stopped: !!active });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/manual-upload') {
      await handleManualUpload(req, res);
      return;
    }

    if (req.method === 'GET') {
      const rel  = url.pathname === '/' ? '/index.html' : url.pathname;
      const abs  = path.join(PUBLIC, rel);
      if (!abs.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
      fs.readFile(abs, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found'); return; }
        const mime = {
          '.html': 'text/html',
          '.js':   'text/javascript',
          '.css':  'text/css',
          '.json': 'application/json',
          '.svg':  'image/svg+xml',
          '.png':  'image/png',
          '.jpg':  'image/jpeg',
          '.ico':  'image/x-icon',
          '.woff2': 'font/woff2',
          '.txt':  'text/plain',
        }[path.extname(abs)] ?? 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        res.end(data);
      });
      return;
    }
  } catch (err) {
    console.error('Unhandled request error:', err);
    if (!res.headersSent) jsonError(res, 500, 'Internal server error');
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, '0.0.0.0', () => {
  const lanIp = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i.family === 'IPv4' && !i.internal)?.address ?? 'your-machine-ip';

  console.log(`\n  S3Forge Verify`);
  console.log(`    local   →  http://localhost:${PORT}`);
  console.log(`    network →  http://${lanIp}:${PORT}\n`);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end',  () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Minimal multipart/form-data parser — no dependencies. */
function parseMultipart(buf, boundary) {
  const bndBuf = Buffer.from(boundary, 'binary');
  const parts  = [];
  let pos = indexOf(buf, bndBuf, 0);
  if (pos === -1) return parts;
  pos += bndBuf.length;

  while (pos < buf.length) {
    // After a boundary: \r\n starts a part, -- ends the body
    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break;
    if (buf[pos] === 0x0d && buf[pos + 1] === 0x0a) pos += 2;

    const headerEnd = indexOf(buf, Buffer.from('\r\n\r\n', 'binary'), pos);
    if (headerEnd === -1) break;
    const headerStr = buf.slice(pos, headerEnd).toString('utf8');
    pos = headerEnd + 4;

    const nextBnd = indexOf(buf, bndBuf, pos);
    if (nextBnd === -1) break;
    const bodyBuf = buf.slice(pos, nextBnd - 2); // strip trailing \r\n
    pos = nextBnd + bndBuf.length;

    const headers = {};
    for (const line of headerStr.split('\r\n')) {
      const ci = line.indexOf(':');
      if (ci !== -1) headers[line.slice(0, ci).trim().toLowerCase()] = line.slice(ci + 1).trim();
    }

    const disp  = headers['content-disposition'] ?? '';
    const nameM = disp.match(/name="([^"]+)"/);
    const fileM = disp.match(/filename="([^"]+)"/);

    parts.push({
      name:        nameM?.[1] ?? '',
      filename:    fileM?.[1] ?? null,
      contentType: headers['content-type'] ?? '',
      data:        bodyBuf,
      text:        fileM ? null : bodyBuf.toString('utf8'),
    });

    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break;
  }
  return parts;
}

function indexOf(buf, search, start = 0) {
  outer: for (let i = start; i <= buf.length - search.length; i++) {
    for (let j = 0; j < search.length; j++) {
      if (buf[i + j] !== search[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function jsonOk(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function jsonError(res, code, message) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: message }));
}
