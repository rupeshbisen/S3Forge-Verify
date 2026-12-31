import { CopyObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { describeError, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/** Server-side copy — a frequently-skipped operation that many S3-compatible backends implement unevenly. */
export default {
  id: 'copy',
  title: 'Server-side copy (CopyObject)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config, keys } = ctx;
    const lines = [];

    let copyRes;
    try {
      copyRes = await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          Key: keys.copy,
          CopySource: `${config.bucket}/${keys.main}`,
        })
      );
    } catch (err) {
      return {
        status: 'fail',
        lines: [
          describeError(err),
          `copy ${keys.main} → ${keys.copy}`,
          'CopyObject is where several S3-compatible services deviate — worth fixing/patching if this failed',
        ],
      };
    }

    lines.push(`CopyObject ok — ETag ${copyRes.CopyObjectResult?.ETag ?? '(none)'}`);
    ctx.track(keys.copy);

    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: config.bucket, Key: keys.copy })
      );
      lines.push(`HEAD on copy — length ${head.ContentLength ?? '?'}`);
    } catch (err) {
      return { status: 'fail', lines: [...lines, `HEAD on the copied object failed: ${describeError(err)}`] };
    }

    ctx.note('copy', 'CopyObject works');
    return { status: 'pass', lines };
  },
};