const useColor =
  process.stdout &&
  process.stdout.isTTY &&
  !process.env.NO_COLOR &&
  process.env.NO_COLOR !== '1';

const wrap = (s, code) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

export const colors = {
  green: (s) => wrap(s, 32),
  red: (s) => wrap(s, 31),
  yellow: (s) => wrap(s, 33),
  gray: (s) => wrap(s, 90),
  cyan: (s) => wrap(s, 36),
  bold: (s) => wrap(s, 1),
  dim: (s) => wrap(s, 2),
};

const STATUS = {
  pass: { icon: '✓', label: 'PASS', color: 'green' },
  fail: { icon: '✗', label: 'FAIL', color: 'red' },
  warn: { icon: '⚠', label: 'WARN', color: 'yellow' },
  skip: { icon: '○', label: 'SKIP', color: 'gray' },
};

export function fmtMs(ms) {
  if (ms == null) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

export function maskSecret(s) {
  if (!s) return '';
  return s.length > 4 ? `${s.slice(0, 4)}${'*'.repeat(Math.min(s.length - 4, 10))}` : '****';
}

export function printBanner(config) {
  const credSource =
    config.accessKeyId && config.secretAccessKey
      ? `access key "${maskSecret(config.accessKeyId)}" (explicit)`
      : 'SDK default credential chain (env / profile / SSO / instance role)';
  const style =
    config.forcePathStyle === true
      ? 'path style (configured)'
      : config.forcePathStyle === false
        ? 'virtual-hosted style (configured)'
        : 'style: auto-detect';

  console.log('');
  console.log(colors.bold('  S3Forge Verify'));
  console.log(colors.dim('  S3-compatible service end-to-end verifier'));
  console.log('');
  console.log(`  endpoint     ${colors.cyan(config.endpoint)}`);
  console.log(`  bucket       ${colors.cyan(config.bucket || '(not set)')}`);
  console.log(`  region       ${colors.cyan(config.region)}`);
  console.log(`  credentials  ${credSource}`);
  console.log(`  addressing   ${colors.cyan(style)}`);
  if (config.tlsInsecure) {
    console.log(`  tls          ${colors.yellow('insecure — certificate verification disabled')}`);
  }
  console.log(`  object key   ${colors.cyan(config.prefix + '/…')}`);
  console.log(colors.dim('  ' + '─'.repeat(72)));
}

export function printTestHeader(i, total, test) {
  const n = String(i).padStart(2, ' ');
  console.log('');
  console.log(
    `  ${colors.dim(`${n}/${total}`)}  ${colors.bold(test.title)}` +
      (test.id ? `  ${colors.dim(`(${test.id})`)}` : '')
  );
}

export function printResult(result) {
  const s = STATUS[result.status] ?? STATUS.skip;
  const paint = colors[s.color] ?? ((x) => x);
  console.log(`  ${paint(`${s.icon} ${s.label}`)}${result.ms != null ? colors.dim(`  ${fmtMs(result.ms)}`) : ''}`);
  for (const line of result.lines ?? []) {
    for (const l of String(line).split('\n')) {
      console.log(`      ${colors.gray(l)}`);
    }
  }
}

export function printSummary(results, notes, totalMs) {
  const count = (st) => results.filter((r) => r.result?.status === st).length;
  console.log('');
  console.log(colors.dim('  ' + '─'.repeat(72)));
  console.log('');
  console.log(`  ${colors.bold('COMPATIBILITY REPORT')}`);

  // Separate the presigned GET URL from the rest of the notes so it gets
  // its own prominent line rather than being buried in the table.
  const presignedUrl = notes.get('presigned GET url');
  const reportNotes = new Map([...notes].filter(([k]) => k !== 'presigned GET url'));

  if (reportNotes.size === 0) {
    console.log(`    ${colors.dim('(no notes collected)')}`);
  } else {
    const width = Math.max(...[...reportNotes.keys()].map((k) => k.length));
    for (const [k, v] of reportNotes) {
      console.log(`    ${k.padEnd(width + 2)}${colors.cyan(String(v))}`);
    }
  }

  if (presignedUrl) {
    console.log('');
    console.log(`  ${colors.bold('END-TO-END URL')}  (presigned GET — valid 5 min, fetch it in a browser or curl)`);
    console.log(`    ${colors.cyan(presignedUrl)}`);
  }

  console.log('');
  console.log(
    `  ${colors.bold('SUMMARY')}   ` +
      `${colors.green(`${count('pass')} passed`)}   ` +
      `${colors.red(`${count('fail')} failed`)}   ` +
      `${colors.yellow(`${count('warn')} warned`)}   ` +
      `${colors.gray(`${count('skip')} skipped`)}   ` +
      `${colors.dim(fmtMs(totalMs))}`
  );
  console.log('');
}