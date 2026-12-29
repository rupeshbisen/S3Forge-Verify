# Changelog

All notable changes to S3Forge Verify are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.0.0] — 2025

### Added

- **Web UI** (`npm start`) — browser-based interface that accepts bucket credentials as form input, streams probe results live via Server-Sent Events, and shows the end-to-end presigned GET URL in the summary
- **Manual Upload tab** — upload any file from the browser, receive a presigned GET URL valid for 1 hour
- **Responsive layout** — full app-shell on desktop (topbar + sidebar + two-pane), collapsible sidebar on tablet, single-column with bottom navigation on mobile
- **9-test probe pipeline**: `endpoint-style`, `credentials`, `bucket-region`, `put-get`, `head-list`, `copy`, `presigned`, `multipart`, `cleanup`
- **End-to-end proof URL** — after a successful `presigned` test, a live presigned GET URL is printed in the summary and displayed prominently in the web UI
- **Bucket validation** — `buildConfig` throws a clean error when no bucket name is provided, surfaced as an inline error banner in the UI before any network request is made
- **Addressing style auto-detect** — probes both path-style and virtual-hosted-style and pins the working one; `forcePathStyle: null` in config means auto
- **Checksum retry** — if the service rejects the SDK's default `x-amz-checksum-*` headers, the probe retries with `requestChecksumCalculation: WHEN_REQUIRED` automatically
- **Abort guard on multipart failure** — `AbortMultipartUploadCommand` only fires when an `UploadId` was actually returned, preventing accidental abort of unrelated uploads
- **CLI** (`npm run probe`) with full flag set, `S3_POC_*` env var support, and `config.json` fallback
- **Network address printed on startup** — the server resolves the machine's LAN IP and prints both the local and network URLs
- **LAN accessible** — server binds to `0.0.0.0` so any device on the same network can reach the UI

### Technical notes

- Zero new runtime dependencies beyond AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@smithy/node-http-handler`)
- Web server built on Node.js built-in `http` module; multipart form parser written from scratch
- Web UI is a single self-contained HTML file — no bundler, no framework, no build step
- Requires Node.js 20+ (native `fetch`, ES modules, `node:*` imports)
