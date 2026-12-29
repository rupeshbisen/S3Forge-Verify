import {
  DeleteObjectsCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListMultipartUploadsCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { describeError } from '../s3-client.js';

/**
 * Cleanup: abort leftover multipart uploads, batch-delete every tracked key
 * (falling back to single deletes), then verify the prefix is empty.
 * Always runs when objects were written, even if not selected via --only.
 */
export default {
  id: 'cleanup',
  title: 'Cleanup (abort parts, delete objects, verify)',
  cleanup: true,

  async run(ctx) {
    const { client, config } = ctx;
    const keys = ctx.trackedKeys();
    const lines = [];

    if (keys.length === 0) {
      return { status: 'skip', lines: ['no objects were written by this run'] };
    }
    if (config.keep) {
      return {
        status: 'skip',
        lines: [`--keep set — ${keys.length} object(s) left in the bucket:`, ...keys.map((k) => `  ${k}`)],
      };
    }

    // -- abort leftover multipart uploads ---------------------------------------
    try {
      const mp = await client.send(
        new ListMultipartUploadsCommand({ Bucket: config.bucket, Prefix: config.prefix })
      );
      const uploads = mp.Uploads ?? [];
      for (const u of uploads) {
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: u.Key,
            UploadId: u.UploadId,
          })
        );
        lines.push(`aborted leftover multipart upload for "${u.Key}"`);
      }
    } catch (err) {
      lines.push(`ListMultipartUploads failed (${describeError(err)}) — skipping abort sweep`);
    }

    // -- delete -----------------------------------------------------------------
    let batchOk = true;
    try {
      const del = await client.send(
        new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })) },
        })
      );
      const errors = del.Errors ?? [];
      if (errors.length > 0) {
        batchOk = false;
        lines.push(`batch delete reported ${errors.length} error(s):`);
        for (const e of errors) lines.push(`  ${e.Key}: ${e.Code ?? '?'} — ${e.Message ?? ''}`);
      } else {
        lines.push(`batch DeleteObjects removed ${keys.length} object(s)`);
      }
    } catch (err) {
      batchOk = false;
      lines.push(`batch DeleteObjects unsupported/failed (${describeError(err)}) — falling back to single deletes`);
    }

    if (!batchOk) {
      for (const Key of keys) {
        try {
          await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key }));
        } catch (err) {
          lines.push(`  delete failed for "${Key}": ${describeError(err)}`);
        }
      }
      lines.push('single DeleteObject fallback completed');
      ctx.note('batch delete', 'unsupported — single deletes used');
    } else {
      ctx.note('batch delete', 'DeleteObjects works');
    }

    // -- verify -----------------------------------------------------------------
    try {
      const list = await client.send(
        new ListObjectsV2Command({ Bucket: config.bucket, Prefix: config.prefix, MaxKeys: 1000 })
      );
      const remaining = list.Contents ?? [];
      if (remaining.length === 0) {
        lines.push('verification: prefix is empty ✓');
        return { status: 'pass', lines };
      }
      lines.push(`verification: ${remaining.length} object(s) still under prefix:`);
      for (const o of remaining) lines.push(`  ${o.Key} (${o.Size ?? '?'} bytes)`);
      return { status: 'fail', lines };
    } catch (err) {
      return { status: 'warn', lines: [...lines, `post-delete verification failed: ${describeError(err)}`] };
    }
  },
};