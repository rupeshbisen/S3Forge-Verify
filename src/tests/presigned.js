import { randomUUID } from 'node:crypto';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { describeError, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/**
 * Generate presigned PUT and GET URLs and exercise them with plain fetch().
 * This is how browser/app upload systems talk to S3 without shipping
 * credentials — the most common place presigning quirks show up.
 */
export default {
  id: 'presigned',
  title: 'Presigned URLs (signed PUT & GET via fetch)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config, keys } = ctx;
    const lines = [];
    const payload = Buffer.from(`presigned-url probe ${randomUUID()}\n`);
    ctx.track(keys.presigned);

    // -- presigned PUT ---------------------------------------------------------
    let urlPut;
    try {
      urlPut = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: keys.presigned,
          ContentType: 'text/plain',
        }),
        { expiresIn: 300 }
      );
    } catch (err) {
      return { status: 'fail', lines: ['presigning PUT failed: ' + describeError(err)] };
    }

    let putRes;
    try {
      putRes = await fetch(urlPut, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: payload,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      return { status: 'fail', lines: [`signed PUT request failed: ${err.message}`, urlPut] };
    }

    lines.push(`signed PUT → HTTP ${putRes.status} ${putRes.statusText || ''}`);
    if (putRes.status !== 200) {
      const body = (await putRes.text().catch(() => '')).slice(0, 400);
      return { status: 'fail', lines: [...lines, body || '(empty response body)'] };
    }

    // -- presigned GET ----------------------------------------------------------
    let urlGet;
    try {
      urlGet = await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: config.bucket, Key: keys.presigned }),
        { expiresIn: 300 }
      );
    } catch (err) {
      return { status: 'fail', lines: [...lines, 'presigning GET failed: ' + describeError(err)] };
    }

    let getRes;
    try {
      getRes = await fetch(urlGet, { signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      return { status: 'fail', lines: [...lines, `signed GET request failed: ${err.message}`, urlGet] };
    }

    const text = await getRes.text();
    const match = text === payload.toString('utf8');
    lines.push(`signed GET → HTTP ${getRes.status}, content match: ${match ? 'yes ✓' : 'NO'}`);

    if (getRes.status !== 200 || !match) {
      return { status: 'fail', lines };
    }

    // Surface the public GET URL so the caller can use it for end-to-end proof.
    ctx.note('presigned GET url', urlGet);
    ctx.note('presigned urls', 'PUT + GET work (expiresIn=300s)');
    return { status: 'pass', lines: [...lines, `presigned GET url: ${urlGet}`] };
  },
};