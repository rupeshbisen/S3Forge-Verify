import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { describeError, hasExplicitCredentials, isTlsError } from '../s3-client.js';

const TLS_HINT = 'tls → Node rejected the certificate — trust the CA (NODE_EXTRA_CA_CERTS=/path/to/ca.pem, or --use-system-ca), or rerun with --tls-insecure';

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

    const ep       = new URL(config.endpoint);
    const explicit = hasExplicitCredentials(config);

    const probes = [];
    for (const style of stylesToProbe) {
      if (!explicit) {
        // Discovery mode: no keys configured, so probe the styles with
        // anonymous requests. Style detection needs no signature — any HTTP
        // answer proves the URL routed (what the answer says is bucket-access'
        // and credentials' business). The SDK default chain, if it holds
        // credentials, is exercised by the credentials test.
        const url = style === 'path'
          ? `${ep.origin}/${config.bucket}/`
          : `${ep.protocol}//${config.bucket}.${ep.host}/`;
        const u       = new URL(url);
        const captured = { hostname: u.hostname, port: u.port, path: u.pathname };
        try {
          const res = await fetch(url, {
            redirect: 'manual', // a 3xx is an answer too — don't let a redirect mask the style
            signal: AbortSignal.timeout(15_000),
            cache: 'no-store',
          });
          await res.text().catch(() => {}); // drain — bodies are small (or error XML)
          probes.push({ style, ok: true, anon: true, softFail: res.status !== 200, captured });
        } catch (err) {
          probes.push({ style, ok: false, anon: true, err, captured });
        }
        continue;
      }
      const captured = [];
      const client = ctx.newClient({ forcePathStyle: style === 'path', capture: captured });
      try {
        await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
        probes.push({ style, ok: true, captured: captured[0] });
      } catch (err) {
        // Any HTTP answer at all proves the endpoint accepted the request URL
        // and routed the addressing style — the style works. What the answer
        // says (400 scope rejection, 401 bad signature, 403 denied, 404
        // missing bucket, 200 success) is for the credentials test to sort
        // out. Only connection-level failures (DNS, TLS, refused) mean
        // "not reachable".
        const answered = err.$metadata?.httpStatusCode != null;
        probes.push({ style, ok: answered, reachable: true, softFail: !answered ? false : true, err, captured: captured[0] });
      }
    }

    const lines = [];
    if (!explicit) {
      lines.push('no credentials configured — addressing styles probed with anonymous requests');
    }
    const pathProbe = probes.find((p) => p.style === 'path');
    const vhostProbe = probes.find((p) => p.style === 'vhost');

    const probeLine = (p) => {
      const via = p.captured
        ? `${p.captured.hostname}${p.captured.port ? `:${p.captured.port}` : ''}${p.captured.path || '/'}`
        : '(no request captured)';
      const soft = p.anon
        ? 'OK (anonymous request answered — bucket missing or private)'
        : 'OK (endpoint answered, bucket missing/unlisted)';
      const verdict = p.ok ? (p.softFail ? soft : 'OK') : 'FAILED';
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
      const failed = pathOk ? vhostProbe : pathProbe;
      if (vhostProbe && pathProbe) {
        const why = isTlsError(failed.err)
          ? `${failed.style === 'vhost' ? 'virtual-hosted ' : ''}certificate rejected by Node?`
          : 'DNS/wildcard not resolving?';
        lines.push(`only ${effective} style works — ${why}`);
      } else {
        lines.push(`${effective} style pinned in config — OK`);
      }
      if (failed && !failed.ok && isTlsError(failed.err)) lines.push(TLS_HINT);
    } else {
      // nothing worked: report and keep going with the configured/default style
      effective = config.forcePathStyle === false ? 'vhost' : 'path';
      if (pathProbe) lines.push(probeLine(pathProbe));
      if (vhostProbe) lines.push(probeLine(vhostProbe));
      lines.push('no style reachable — later tests will repeat the errors for diagnosis');
      const hints = new Set();
      if (pathProbe?.ok !== true && isTlsError(pathProbe?.err)) hints.add(TLS_HINT);
      if (vhostProbe?.ok !== true && isTlsError(vhostProbe?.err)) hints.add(TLS_HINT);
      for (const h of hints) lines.push(h);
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