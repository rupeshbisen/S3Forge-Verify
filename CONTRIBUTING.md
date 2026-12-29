# Contributing to S3Forge Verify

Thank you for considering a contribution. The goal of this project is to stay focused: a reliable, dependency-light tool for verifying S3-compatible storage services. Keep that scope in mind when proposing changes.

---

## Ways to contribute

- **Bug reports** — open an issue with the Node.js version, OS, and the full error output
- **New test coverage** — if your S3-compatible service deviates from real S3 in a way that isn't currently caught, a new test or an improvement to an existing one is welcome
- **UI improvements** — the web UI is a single self-contained HTML file with no build step; keep it that way
- **Documentation** — corrections, clearer explanations, or additional examples

---

## Ground rules

- **No new runtime dependencies.** The project uses only the AWS SDK v3 (which is the point) and Node.js built-ins. Adding Express, a bundler, a UI framework, or any other package will not be accepted.
- **No new presets for third-party services.** This tool verifies buckets you have built. Presets for MinIO, Cloudflare R2, etc. were intentionally removed. If you need to test a third-party service, configure it via `config.json` or env vars.
- **Node.js 20+ only.** The code uses native `fetch`, ES modules, and `node:*` imports throughout. No transpilation or polyfills.
- **Keep tests independent.** Each test file in `src/tests/` runs one conceptual operation and uses `ctx` for shared state. Tests must not import each other.

---

## Development setup

```bash
git clone https://github.com/your-org/s3forge-verify.git
cd s3forge-verify
npm install
```

Run the web UI:

```bash
npm start
# http://localhost:3737
```

Run the CLI against a local MinIO (quickest way to test everything):

```bash
docker run -d --name minio -p 9000:9000 \
  -e MINIO_ROOT_USER=minioadmin \
  -e MINIO_ROOT_PASSWORD=minioadmin \
  minio/minio server /data

node src/index.js \
  --endpoint http://localhost:9000 \
  --bucket test-bucket \
  --access-key minioadmin \
  --secret-key minioadmin \
  --create-bucket
```

---

## Adding a test

1. Create `src/tests/your-test.js` following the shape of an existing test (export a default object with `id`, `title`, and `async run(ctx)`).
2. Register it in `src/tests/index.js` in the right position in the pipeline.
3. If your test writes objects, call `ctx.track(key)` so cleanup picks them up.
4. If your test produces a compatibility note, call `ctx.note('key', 'value')` so it appears in the summary.
5. Return `{ status: 'pass'|'fail'|'warn'|'skip', lines: [] }`.

---

## Submitting a pull request

1. Fork the repository and create a branch from `main`.
2. Make your changes. If you're fixing a bug, add a comment explaining what was broken and why the fix is correct.
3. Test against at least one real S3-compatible endpoint.
4. Open a pull request with a clear description of what changed and why.

There is no CI pipeline yet. All testing is manual against a live bucket.

---

## Reporting a security issue

Do not open a public issue for security vulnerabilities. Email the maintainers directly (address in `package.json`) or use GitHub's private vulnerability reporting if available on the repository.
