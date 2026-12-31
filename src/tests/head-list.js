import { HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describeError, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/** HeadObject metadata + ListObjectsV2 prefix listing. */
export default {
  id: 'head-list',
  title: 'Metadata & listing (HeadObject / ListObjectsV2)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config, keys } = ctx;
    const lines = [];

    // -- head ----------------------------------------------------------------
    let head;
    try {
      head = await client.send(
        new HeadObjectCommand({ Bucket: config.bucket, Key: keys.main })
      );
    } catch (err) {
      const hint =
        err.name === 'NotFound' || err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404
          ? 'object not found — did test "put-get" run? (--only put-get would have created it)'
          : null;
      return { status: 'fail', lines: [describeError(err), hint].filter(Boolean) };
    }

    lines.push(
      `HEAD ok — length ${head.ContentLength ?? '?'}, ETag ${head.ETag ?? '(none)'}, ` +
        `type "${head.ContentType ?? '?'}", last-modified ${head.LastModified ? new Date(head.LastModified).toISOString() : '?'}`
    );
    const meta = head.Metadata ?? {};
    lines.push(`user metadata: ${Object.keys(meta).length ? JSON.stringify(meta) : '(none — compat note: some services drop x-amz-meta-* on write)'}`);

    // -- list ----------------------------------------------------------------
    let list;
    try {
      list = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: config.prefix,
          MaxKeys: 1000,
        })
      );
    } catch (err) {
      return { status: 'fail', lines: [...lines, `ListObjectsV2 failed: ${describeError(err)}`] };
    }

    const found = (list.Contents ?? []).map((o) => o.Key);
    const inList = found.includes(keys.main);
    lines.push(`ListObjectsV2(prefix="${config.prefix}") → ${found.length} object(s):`);
    for (const k of found) lines.push(`  ${k}`);

    if (!inList) {
      return { status: 'fail', lines: [...lines, `uploaded key "${keys.main}" not found in the listing`] };
    }

    ctx.note('listing', `ListObjectsV2 OK (${found.length} under prefix)`);
    return { status: 'pass', lines };
  },
};