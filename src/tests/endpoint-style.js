import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { describeError } from '../s3-client.js';

/**
 * Probe both addressing styles with a request-capturing handler so we can see
 * the exact hostname/path the SDK uses, then HeadBucket to see which one the
 * endpoint actually accepts. The winner becomes the client for all later tests.
 */
export default {
  id: 'endpoint-style',
  title: 'Endpoint reachability & addressing style detection',

  async run(ctx) {
    const { config } = ctx;
    const endpointHost = new URL(config.endpoint).host;

    // null and undefined both mean "auto-detect" (null comes from config.json,
    // undefined when no source set it at all).
    const stylesToProbe =
      config.forcePathStyle == null
        ? ['path', 'vhost']
        : [config.forcePathStyle ? 'path' : 'vhost'];

    const probes = [];
    for (const style of stylesToProbe) {
      const captured = [];
      const client = ctx.newClient({ forcePathStyle: style === 'path', capture: captured });
      try {
        await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
        probes.push({ style, ok: true, captured: captured[0] });
      } catch (err) {
        // A 403/404 answer still proves the endpoint accepted the request URL
        // and answered with S3 semantics — the style works, the bucket may
        // just not exist yet (the credentials test sorts that out).
        const http = err.$metadata?.httpStatusCode;
        const answered = http === 403 || http === 404 || err.name === 'Forbidden' || err.name === 'NotFound' || err.name === 'BucketNotFoundException';
        probes.push({ style, ok: answered, reachable: true, softFail: !answered ? false : true, err, captured: captured[0] });
      }
    }

    const lines = [];
    const pathProbe = probes.find((p) => p.style === 'path');
    const vhostProbe = probes.find((p) => p.style === 'vhost');

    const probeLine = (p) => {
      const via = p.captured
        ? `${p.captured.hostname}${p.captured.port ? `:${p.captured.port}` : ''}${p.captured.path || '/'}`
        : '(no request captured)';
      const verdict = p.ok ? (p.softFail ? 'OK (endpoint answered, bucket missing/unlisted)' : 'OK') : 'FAILED';
      return `${p.style === 'path' ? 'path ' : 'vhost '} → ${verdict} via ${via}${p.ok ? '' : `   [${describeError(p.err)}]`}`;
    };

    const pathOk = pathProbe?.ok;
    const vhostOk = vhostProbe?.ok;

    let effective;
    if (pathOk && vhostOk) {
      effective = config.forcePathStyle ?? (endpointHost.endsWith('amazonaws.com') ? 'vhost' : 'path');
      lines.push(probeLine(pathProbe), probeLine(vhostProbe));
      lines.push(`both styles work — using ${effective === 'path' ? 'path' : 'virtual-hosted'} style`);
    } else if (pathOk || vhostOk) {
      effective = pathOk ? 'path' : 'vhost';
      if (pathProbe) lines.push(probeLine(pathProbe));
      if (vhostProbe) lines.push(probeLine(vhostProbe));
      if (vhostProbe && pathProbe) {
        lines.push(`only ${effective} style works${vhostProbe && !vhostOk ? ' — virtual-hosted DNS/wildcard not resolving?' : ''}`);
      } else {
        lines.push(`${effective} style pinned in config — OK`);
      }
    } else {
      // nothing worked: report and keep going with the configured/default style
      effective = config.forcePathStyle === false ? 'vhost' : 'path';
      if (pathProbe) lines.push(probeLine(pathProbe));
      if (vhostProbe) lines.push(probeLine(vhostProbe));
      lines.push('no style reachable — later tests will repeat the errors for diagnosis');
      ctx.useClient(ctx.newClient({ forcePathStyle: effective === 'path' }));
      ctx.vars.addressStyle = effective;
      ctx.note('endpoint style', `${effective} (unverified — endpoint did not answer)`);
      return { status: 'fail', lines };
    }
    const softFail = probes.some((p) => p.ok && p.softFail);

    // sanity: did the vhost probe really go through a bucket-prefixed host?
    if (vhostProbe?.ok && vhostProbe.captured?.hostname === endpointHost) {
      lines.push('note: SDK resolved the vhost probe to the plain endpoint host (no wildcard DNS?)');
    }

    ctx.useClient(ctx.newClient({ forcePathStyle: effective === 'path' }));
    ctx.vars.addressStyle = effective;
    ctx.note(
      'endpoint style',
      `${effective}${pathOk && vhostOk ? ' (both styles work)' : ''} — ${endpointHost}`
    );

    if (softFail) {
      lines.push('style verified by endpoint reachability only — the bucket may not exist yet (credentials test sorts that out)');
      return { status: 'warn', lines };
    }
    return { status: 'pass', lines };
  },
};