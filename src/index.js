import { createClient, describeError, responseHeaders, headerGet } from './s3-client.js';
import { printBanner, printTestHeader, printResult, printSummary } from './report.js';
import { loadConfig } from './config.js';
import { tests } from './tests/index.js';

// ---------------------------------------------------------------------------
// CLI parsing (no dependencies)
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [rawKey, inlineValue] = a.slice(2).split('=');
      // kebab-case → camelCase  (--part-size-mb → partSizeMb)
      const key = rawKey.replace(/-([a-z])/g, (_, m) => m.toUpperCase());
      let value;
      if (inlineValue !== undefined) {
        value = inlineValue;
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          value = true;
        } else {
          value = next;
          i++;
        }
      }
      out[key] = value;
    }
  }
  return out;
}

function splitList(v) {
  if (!v || v === true) return [];
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Test context
// ---------------------------------------------------------------------------
function makeContext(config, opts) {
  const prefix = config.prefix.replace(/\/+$/, '');
  const keys = {
    main:      `${prefix}/upload-test.txt`,
    copy:      `${prefix}/copy-test.txt`,
    presigned: `${prefix}/presigned-test.txt`,
    multipart: `${prefix}/multipart-test.bin`,
  };

  const tracked = new Set();
  const notes   = new Map();
  let client    = createClient(config);

  return {
    config,
    keys,
    vars: {},

    get client() { return client; },
    useClient(next) { client = next; },
    newClient(clientOpts) { return createClient(config, clientOpts); },

    track(key)         { tracked.add(key); },
    trackedKeys()      { return [...tracked]; },
    note(key, value)   { notes.set(key, value); },
    notes,

    describeError,
    responseHeaders,
    headerGet,
    verbose: !!opts.verbose,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const cli = parseArgs(process.argv.slice(2));

  if (cli.help) {
    printHelp();
    return 0;
  }

  let config;
  try {
    config = loadConfig(cli);
  } catch (err) {
    console.error(`\n  config error: ${err.message}\n`);
    printHelp();
    return 2;
  }

  if (cli.listTests) {
    printBanner(config);
    console.log('');
    for (const t of tests) {
      console.log(`  ${t.id.padEnd(16)} ${t.title}${t.cleanup ? colorsDim('  (always runs)') : ''}`);
    }
    console.log('');
    return 0;
  }

  const only    = splitList(cli.only);
  const skip    = splitList(cli.skip);
  const selected = tests.filter((t) => {
    if (skip.includes(t.id)) return false;
    if (only.length === 0)   return true;
    return only.some((o) => t.id.includes(o) || o.includes(t.id));
  });

  const ctx = makeContext(config, { verbose: !!cli.verbose });
  printBanner(config);

  const total    = selected.length;
  const results  = [];
  const startedAt = Date.now();

  for (let i = 0; i < selected.length; i++) {
    const test = selected[i];
    printTestHeader(i + 1, total, test);
    const t0 = Date.now();
    let result;
    try {
      result = (await test.run(ctx)) ?? {};
      if (!result.status) result.status = 'pass';
    } catch (err) {
      result = { status: 'fail', lines: [ctx.describeError(err)], error: err };
    }
    result.ms = Date.now() - t0;
    results.push({ test, result });
    printResult(result);
    if (result.status === 'fail' && cli.verbose && result.error?.stack) {
      console.log(colorsDim(result.error.stack.split('\n').slice(0, 12).join('\n')));
    }
  }

  // Cleanup always runs when objects were written, even if excluded from --only.
  const cleanupTest     = tests.find((t) => t.cleanup);
  const cleanupSelected = selected.includes(cleanupTest);
  const hasTracked      = ctx.trackedKeys().length > 0;
  if (cleanupTest && !cleanupSelected && hasTracked) {
    printTestHeader(total + 1, total + 1, cleanupTest);
    const t0 = Date.now();
    let result;
    try {
      result = (await cleanupTest.run(ctx)) ?? {};
      if (!result.status) result.status = 'pass';
    } catch (err) {
      result = { status: 'fail', lines: [ctx.describeError(err)], error: err };
    }
    result.ms = Date.now() - t0;
    results.push({ test: cleanupTest, result });
    printResult(result);
  }

  printSummary(results, ctx.notes, Date.now() - startedAt);

  const failed = results.some((r) => r.result.status === 'fail');
  return failed ? 1 : 0;
}

function colorsDim(s) {
  const useColor = process.stdout?.isTTY && !process.env.NO_COLOR;
  return useColor ? `\x1b[2m${s}\x1b[0m` : s;
}

function printHelp() {
  console.log(`
  usage   node src/index.js [options]

  options
    --endpoint <url>        Your S3-compatible bucket endpoint
    --bucket <name>         Bucket name
    --region <region>       Signing region (default us-east-1)
    --access-key <id>       Access key ID
    --secret-key <secret>   Secret access key
    --path-style            Force path-style addressing  (bucket.endpoint vs endpoint/bucket)
    --no-path-style         Force virtual-hosted-style addressing
    --tls-insecure          Allow self-signed / private-CA certificates (insecure TLS)
    --create-bucket         Create the bucket if it does not exist
    --keep                  Leave test objects in the bucket after the run
    --only <ids>            Run only these tests (comma-separated)
    --skip <ids>            Skip these tests
    --verbose               Print full error stacks
    --part-size-mb <n>      Multipart part size in MiB (default 5)
    --list-tests            List all test ids and exit
    --help

  config sources (highest precedence first)
    CLI flags → S3_POC_* env vars → config.json

  exit codes
    0  all tests passed (warnings counted as ok)
    1  at least one test failed
    2  config error
`);
}

main()
  .then((code) => { process.exitCode = code ?? 2; })
  .catch((err) => {
    console.error(err);
    process.exitCode = 2;
  });
