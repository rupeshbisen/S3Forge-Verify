import { randomBytes } from 'node:crypto';
import { isTlsError } from '../s3-client.js';

/**
 * Bucket access type: public vs private.
 *
 * Both outcomes are valid — this test detects and reports, it doesn't grade.
 * It probes with plain unauthenticated fetch() (no Authorization header):
 *
 *   1. If the run already wrote objects, GET one anonymously.
 *      200 → public read, verified.
 *   2. Otherwise GET a never-written key. S3 semantics: 404 → the bucket
 *      evaluates anonymous requests (public at bucket level);
 *      403 → denied (private).
 *   3. ListObjectsV2 anonymously, for the listing side of the story.
 *
 * The addressing style for the anonymous URLs comes from the endpoint-style
 * detection (ctx.vars.addressStyle); path-style is assumed when that test
 * did not run.
 */
export default {
  id: 'bucket-access',
  title: 'Bucket access type (public vs private)',

  async run(ctx) {
    const { config } = ctx;
    const lines = [];

    const style = ctx.vars.addressStyle ?? 'path';
    if (!ctx.vars.addressStyle) {
      lines.push('addressing style unknown (endpoint-style did not run) — assumed path-style');
    }

    const ep   = new URL(config.endpoint);
    const base = style === 'vhost'
      ? `${ep.protocol}//${config.bucket}.${ep.host}`
      : `${ep.protocol}//${ep.host}/${config.bucket}`;

    const anonGet = async (url) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
        await res.text().catch(() => {}); // drain — bodies are small (or error XML)
        return res.status;
      } catch (err) {
        // surface the underlying TLS/DNS code — "fetch failed" alone tells
        // the user nothing about a rejected certificate
        const code = err?.cause?.code;
        return { error: code ? `${code} — ${err.message}` : (err.message ?? String(err)) };
      }
    };
    const show = (s) => (typeof s === 'number' ? `HTTP ${s}` : `failed (${s.error})`);

    // -- 1. object-level probe ------------------------------------------------
    const tracked = ctx.trackedKeys();
    let objectStatus;
    if (tracked.length > 0) {
      const url = `${base}/${tracked[0]}`;
      objectStatus = await anonGet(url);
      lines.push(`anonymous GET of an object written by this run → ${show(objectStatus)}`);
      lines.push(`  ${url}`);
    } else {
      const url = `${base}/${config.prefix}/.access-probe-${randomBytes(4).toString('hex')}.txt`;
      objectStatus = await anonGet(url);
      lines.push(`anonymous GET of a never-written key → ${show(objectStatus)}`);
      lines.push(`  ${url}`);
    }

    // -- 2. anonymous listing --------------------------------------------------
    const listUrl = style === 'vhost'
      ? `${base}/?list-type=2&max-keys=1`
      : `${base}?list-type=2&max-keys=1`;
    const listStatus = await anonGet(listUrl);
    lines.push(`anonymous ListObjectsV2 → ${show(listStatus)}`);

    // -- 3. classify -----------------------------------------------------------
    const objCode  = typeof objectStatus === 'number' ? objectStatus : null;
    const listCode = typeof listStatus   === 'number' ? listStatus   : null;

    let status, note;
    if (objCode === 200) {
      status = 'pass';
      note = listCode === 200
        ? 'public — anonymous read + listing verified'
        : 'public — anonymous read verified';
    } else if (objCode === 403 || objCode === 401) {
      status = 'pass';
      note = listCode === 200
        ? 'private — anonymous read denied, listing allowed'
        : `private — anonymous access denied (HTTP ${objCode})`;
    } else if (objCode === 404 && tracked.length === 0) {
      // nothing written this run: a 404 still proves the bucket evaluated
      // the anonymous request instead of denying it
      status = 'warn';
      note = 'public (bucket level) — anonymous request evaluated (404), no object written to verify a read';
    } else if (listCode === 200) {
      status = 'warn';
      note = 'public — anonymous listing allowed, reads not verified';
    } else if (listCode === 403 || listCode === 401) {
      status = 'pass';
      note = `private — anonymous access denied (HTTP ${listCode})`;
    } else if (
      typeof objectStatus === 'object' && typeof listStatus === 'object' &&
      isTlsError({ message: objectStatus.error }) && isTlsError({ message: listStatus.error })
    ) {
      status = 'warn';
      note = 'undetermined — TLS certificate rejected by Node (trust the CA, or --tls-insecure)';
    } else {
      status = 'warn';
      note = 'undetermined — anonymous probes did not get a clean answer';
    }

    ctx.note('bucket access', note);
    lines.push(`verdict: ${note}`);
    return { status, lines };
  },
};
