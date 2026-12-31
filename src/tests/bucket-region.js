import { GetBucketLocationCommand } from '@aws-sdk/client-s3';
import { describeError, expectedRegionHint, discoveryOnly, DISCOVERY_SKIP_LINES } from '../s3-client.js';

/**
 * GetBucketLocation tells us where the bucket actually lives. Many
 * S3-compatible services either reject it (permission) or answer with an
 * empty/legacy value — both are informative, so failures here only warn.
 */
export default {
  id: 'bucket-region',
  title: 'Bucket region (GetBucketLocation)',

  async run(ctx) {
    if (discoveryOnly(ctx)) return { status: 'skip', lines: DISCOVERY_SKIP_LINES };
    const { client, config } = ctx;
    const lines = [];

    let res;
    try {
      res = await client.send(new GetBucketLocationCommand({ Bucket: config.bucket }));
    } catch (err) {
      const http = err.$metadata?.httpStatusCode;
      if (http === 403 || http === 401) {
        return {
          status: 'warn',
          lines: [
            describeError(err),
            'GetBucketLocation is not permitted for these credentials — not fatal, most services only allow the bucket owner',
          ],
        };
      }
      return {
        status: 'warn',
        lines: [
          describeError(err),
          'GetBucketLocation failed — not fatal',
          (() => {
            const expected = expectedRegionHint(err);
            return expected && expected !== config.region
              ? `hint: the service expected the signing region "${expected}" — every request signed with "${config.region}" is rejected`
              : null;
          })(),
        ].filter(Boolean),
      };
    }

    const reported = res.LocationConstraint || '';
    lines.push(`bucket reports region: ${reported ? reported : '(empty — usually means us-east-1)'}`);
    lines.push(`SDK signs with region: ${config.region}`);

    const effective = reported || 'us-east-1';
    const compatible =
      effective === config.region ||
      config.region === 'auto' || // R2-style services accept any region
      effective === 'global'; // GCS-ish

    ctx.note('bucket region', reported || 'us-east-1 (default)');

    if (!compatible) {
      return {
        status: 'warn',
        lines: [
          ...lines,
          `mismatch: bucket lives in "${effective}" but the SDK signs with "${config.region}" — some services reject or redirect on mismatch`,
        ],
      };
    }
    return { status: 'pass', lines };
  },
};