import {
  HeadBucketCommand,
  ListBucketsCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { describeError, expectedRegionHint, hasExplicitCredentials } from '../s3-client.js';

/**
 * The heart of the POC: are the credentials valid, and does the bucket exist?
 * Real S3 answers HeadBucket with 403 for both "missing bucket" and "bad
 * credentials", so we disambiguate with ListBuckets and, if allowed,
 * CreateBucket (--create-bucket).
 */
export default {
  id: 'credentials',
  title: 'Credentials & bucket access (HeadBucket)',

  async run(ctx) {
    const { client, config } = ctx;
    const lines = [];
    const explicit = hasExplicitCredentials(config);

    const credLine =
      config.accessKeyId && config.secretAccessKey
        ? `signed with explicit access key "${config.accessKeyId.slice(0, 4)}…"`
        : 'signed with SDK default credential chain';
    lines.push(credLine);

    try {
      const res = await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
      if (!explicit) ctx.vars.chainCredentials = true; // the chain holds credentials
      lines.push(`HeadBucket ${res.$metadata?.httpStatusCode ?? 'OK'} — bucket exists and credentials are accepted`);
      return { status: 'pass', lines };
    } catch (err) {
      const http = err.$metadata?.httpStatusCode;
      lines.push(describeError(err));

      // No keys configured and the default chain came up empty: the SDK died
      // before any HTTP. That is discovery mode, not a failure.
      if (http == null && !explicit && err.name === 'CredentialsProviderError') {
        lines.push('no credentials configured and the SDK default credential chain is empty — discovery-only run');
        lines.push('hint: fill in access key + secret key (and the right region), then rerun for the full suite');
        return { status: 'skip', lines };
      }

      // Any HTTP answer means the service is speaking S3 — let ListBuckets
      // disambiguate (missing bucket vs bad credentials vs rejected signing
      // scope). Only a connection-level failure (DNS/TLS/refused) is a
      // different beast.
      const ambiguous = http != null;
      if (!ambiguous) {
        return { status: 'fail', lines: [...lines, 'endpoint/permission problem, not a simple auth failure'] };
      }
      if (!explicit) ctx.vars.chainCredentials = true; // chain credentials answered over HTTP

      // disambiguate via ListBuckets
      let bucketListed = false;
      let accountAccess = false;
      try {
        const lb = await client.send(new ListBucketsCommand({}));
        accountAccess = true;
        const buckets = lb.Buckets ?? [];
        bucketListed = buckets.some((b) => b.Name === config.bucket);
        lines.push(
          `ListBuckets OK (${buckets.length} bucket${buckets.length === 1 ? '' : 's'}) — credentials are valid at account level`
        );
        if (bucketListed) {
          lines.push('…yet the bucket is listed AND HeadBucket failed — check endpoint/proxy behaviour');
          return { status: 'fail', lines };
        }
        lines.push(`"${config.bucket}" is not among the listed buckets (missing, or owned by another account)`);
      } catch (e2) {
        lines.push(
          `ListBuckets also failed (${describeError(e2)}) — either the credentials are invalid or they lack s3:ListAllMyBuckets (common for scoped/IAM users)`
        );
        const expected = expectedRegionHint(e2);
        if (expected && expected !== config.region) {
          lines.push(
            `hint: the service expected the signing region "${expected}" — the credential scope is part of the signature, so every request signed with "${config.region}" is rejected (set the Region field / --region to "${expected}")`
          );
        }
      }

      if (config.createBucketIfMissing) {
        try {
          const createInput = { Bucket: config.bucket };
          if (config.region && config.region !== 'us-east-1') {
            createInput.BucketLocationConstraint = config.region;
          }
          await client.send(new CreateBucketCommand(createInput));
          lines.push(`CreateBucket succeeded — bucket "${config.bucket}" created`);
          const res = await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
          lines.push(`HeadBucket after create: ${res.$metadata?.httpStatusCode ?? 'OK'}`);
          ctx.note('bucket', `${config.bucket} (created by this run${accountAccess ? '' : ', create succeeded'})`);
          return { status: 'pass', lines };
        } catch (e3) {
          lines.push(`CreateBucket failed: ${describeError(e3)}`);
        }
      } else {
        lines.push('hint: rerun with --create-bucket to create a missing test bucket automatically');
      }

      return {
        status: 'fail',
        lines: [
          ...lines,
          accountAccess
            ? 'verdict: credentials work, bucket is missing'
            : 'verdict: bucket missing OR credentials invalid / insufficient permissions',
        ],
      };
    }
  },
};