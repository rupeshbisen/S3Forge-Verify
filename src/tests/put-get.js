import { randomUUID } from 'node:crypto';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { describeError, responseHeaders, headerGet, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/**
 * The core upload/download round-trip: PutObject → GetObject → byte-compare.
 * Also inspects the response for ETag format and checksum headers, which is
 * where S3-compatible services most often deviate from real S3.
 */
export default {
  id: 'put-get',
  title: 'Upload & download round-trip (PutObject / GetObject)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config, keys } = ctx;
    const lines = [];

    const payload = Buffer.from(
      `s3forge-verify upload test ${randomUUID()}\npayload generated ${new Date().toISOString()}\n`
    );
    ctx.track(keys.main);

    // -- put ----------------------------------------------------------------
    let putRes;
    try {
      putRes = await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: keys.main,
          Body: payload,
          ContentType: 'text/plain',
          Metadata: { poc: 'true', test: 'put-get' },
        })
      );
    } catch (err) {
      const lines2 = [describeError(err), `key: ${keys.main}  (${payload.length} bytes)`];
      // Classic compat failure: service rejects the x-amz-checksum-* header the
      // SDK sends by default. Retry once with checksums disabled.
      const client2 = ctx.newClient({ requestChecksumCalculation: 'WHEN_REQUIRED' });
      try {
        putRes = await client2.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: keys.main,
            Body: payload,
            ContentType: 'text/plain',
            Metadata: { poc: 'true', test: 'put-get' },
          })
        );
        ctx.useClient(client2);
        lines2.push('SDK-default checksum headers were rejected — retried with requestChecksumCalculation=WHEN_REQUIRED and it worked');
        ctx.note('checksums', 'SDK default rejected — put requires checksums disabled (WHEN_REQUIRED)');
        lines.push(...lines2);
      } catch (err2) {
        return { status: 'fail', lines: [...lines2, `retry without checksums also failed: ${describeError(err2)}`] };
      }
    }

    const headers = responseHeaders(putRes);
    const etag = putRes.ETag ? putRes.ETag.replace(/"/g, '') : undefined;
    lines.push(`PUT ok — ETag ${etag ?? '(missing)'}`);
    if (etag) {
      if (/^[0-9a-f]{32}$/i.test(etag)) {
        lines.push('ETag looks like a classic single-part MD5');
        ctx.note('etag format', 'single-part MD5');
      } else if (etag.includes('-')) {
        lines.push('ETag has the multipart/checksum suffix form (e.g. R2, checksum-enabled S3)');
        ctx.note('etag format', `multipart-style: ${etag}`);
      } else {
        lines.push(`ETag format not recognised: ${etag}`);
        ctx.note('etag format', etag);
      }
    } else {
      ctx.note('etag format', 'not returned');
    }

    const CHECKSUM_HEADERS = [
      'x-amz-checksum-crc32',
      'x-amz-checksum-crc32c',
      'x-amz-checksum-sha256',
      'x-amz-checksum-sha1',
      'x-amz-checksum-crc64nvme',
    ];
    const matchedChecksumHeader = CHECKSUM_HEADERS.find((h) => headerGet(headers, h) != null);
    if (matchedChecksumHeader) {
      lines.push(`response carried ${matchedChecksumHeader} header — service understood flexible checksums`);
      ctx.note('checksums', 'accepted (SDK default)');
    } else if (!ctx.notes.has('checksums')) {
      lines.push('no checksum header in the PUT response (normal for plain S3 PutObject)');
    }

    // -- get ----------------------------------------------------------------
    let getRes;
    try {
      getRes = await client.send(
        new GetObjectCommand({ Bucket: config.bucket, Key: keys.main })
      );
    } catch (err) {
      return { status: 'fail', lines: [...lines, `GetObject failed after successful PUT: ${describeError(err)}`] };
    }

    const text = await getRes.Body.transformToString('utf8');
    const match = text === payload.toString('utf8');
    lines.push(
      `GET ok — content-length ${getRes.ContentLength ?? '?'} vs sent ${payload.length}, ` +
        `content-type "${getRes.ContentType ?? '?'}", metadata poc="${getRes.Metadata?.poc ?? '?'}"`
    );
    lines.push(match ? 'byte-for-byte content match ✓' : 'MISMATCH: downloaded content differs from uploaded content');

    if (!match || Number(getRes.ContentLength) !== payload.length) {
      return { status: 'fail', lines };
    }
    if (!etag) {
      return { status: 'warn', lines: [...lines, 'PUT did not return an ETag — round-trip works, but tools relying on ETags may misbehave'] };
    }
    return { status: 'pass', lines };
  },
};
