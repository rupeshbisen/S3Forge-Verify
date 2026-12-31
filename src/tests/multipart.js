import { randomBytes } from 'node:crypto';
import {
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { describeError, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/**
 * Full multipart lifecycle: create → upload 2 parts → complete → verify.
 * Also verifies the final ETag carries the "-N" multipart form and that the
 * composed object is readable.
 */
export default {
  id: 'multipart',
  title: 'Multipart upload (Create / UploadPart / Complete)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config, keys } = ctx;
    const lines = [];
    const partBytes = Math.max(1, config.partSizeMb) * 1024 * 1024;
    const partCount = 2;
    const totalBytes = partBytes * partCount;
    lines.push(`part size ${config.partSizeMb} MiB × ${partCount} parts = ${(totalBytes / 1024 / 1024).toFixed(1)} MiB`);

    let uploadId;
    try {
      const created = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: config.bucket,
          Key: keys.multipart,
          ContentType: 'application/octet-stream',
        })
      );
      uploadId = created.UploadId;
      lines.push(`CreateMultipartUpload ok (UploadId ${String(uploadId).slice(0, 12)}…)`);
    } catch (err) {
      return { status: 'fail', lines: [`CreateMultipartUpload failed: ${describeError(err)}`] };
    }

    try {
      // -- parts ----------------------------------------------------------------
      const parts = [];
      for (let i = 1; i <= partCount; i++) {
        const body = randomBytes(partBytes); // random → parts differ, composition is verifiable
        const t0 = Date.now();
        const up = await client.send(
          new UploadPartCommand({
            Bucket: config.bucket,
            Key: keys.multipart,
            PartNumber: i,
            UploadId: uploadId,
            Body: body,
            ContentLength: body.length,
          })
        );
        const ms = Date.now() - t0;
        parts.push({ ETag: up.ETag, PartNumber: i });
        lines.push(`part ${i}: ${up.ETag ?? '(no etag)'}  ${ms} ms`);
      }

      // -- complete ---------------------------------------------------------------
      const completed = await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: config.bucket,
          Key: keys.multipart,
          UploadId: uploadId,
          MultipartUpload: { Parts: parts },
        })
      );
      ctx.track(keys.multipart);
      lines.push(`CompleteMultipartUpload ok — ETag ${completed.ETag ?? '(none)'}`);

      const etag = completed.ETag ?? '';
      if (etag.includes('-')) {
        ctx.note('multipart', `works (composite ETag: ${etag})`);
      } else {
        lines.push('note: final ETag has no "-N" suffix — service may not flag multipart objects');
        ctx.note('multipart', 'works (but ETag has no -N suffix)');
      }

      // -- verify ----------------------------------------------------------------
      const head = await client.send(
        new HeadObjectCommand({ Bucket: config.bucket, Key: keys.multipart })
      );
      lines.push(`HEAD on composed object — length ${head.ContentLength ?? '?'} (expected ${totalBytes})`);
      if (Number(head.ContentLength) !== totalBytes) {
        return { status: 'fail', lines: [...lines, 'composed object length mismatch'] };
      }

      return { status: 'pass', lines };
    } catch (err) {
      // leave no orphaned parts behind (only if we actually got an UploadId)
      if (uploadId) {
        try {
          await client.send(
            new AbortMultipartUploadCommand({ Bucket: config.bucket, Key: keys.multipart, UploadId: uploadId })
          );
          lines.push(`aborted multipart upload ${String(uploadId).slice(0, 12)}… after failure`);
        } catch {
          lines.push('abort of the failed multipart upload also failed — parts may linger until lifecycle cleanup');
        }
      }
      return { status: 'fail', lines: [describeError(err), ...lines] };
    }
  },
};