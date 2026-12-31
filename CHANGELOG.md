# Changelog

All notable changes to S3Forge Verify are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Fixed

- **401 counted as "unreachable"** — gateways like Garage answer `401 Unauthorized` (signature rejected) or `400 AuthorizationHeaderMalformed` (wrong signing scope) where real S3 says 403, so a perfectly working style probe was written off as FAILED — "no style reachable" — and `credentials` short-circuited to "endpoint/permission problem" without ever running the ListBuckets disambiguation. **Any HTTP answer now counts as "the endpoint answered"** (in style detection, credential disambiguation, and manual-upload style detection); only DNS/TLS/connection failures mean unreachable.
- **Phantom 156px gap on mobile** — the icon sprite `<svg hidden>` was never actually hidden: `hidden` is an HTML-namespace UA rule and does not apply to SVG-namespace elements, so the sprite rendered as a 300×150 inline block and pushed the whole single-column mobile layout down. Now hidden with an inline `display:none`.
- **Two nav systems colliding on phones** — below 768px both the sidebar drawer (menu button) and the bottom bar were active, and the sidebar's connection card collided with the bottom bar. Navigation is now scoped per breakpoint: **phones** get the bottom bar only, **tablets** (768–1023px) get the drawer with overlay and scroll-lock, **desktop** keeps the full sidebar. A resize listener closes a stale drawer when leaving the tablet band.
- **Manual Upload ignored addressing auto-detect** — `/manual-upload` built its client with the SDK default (virtual-hosted), so path-style-only endpoints failed with a DNS error (`ENOTFOUND bucket.localhost`). It now runs the same two-step HeadBucket probe as the `endpoint-style` test before uploading.
- **About view's scrollbar stopped mid-pane** — `max-width: 620px` sat on the *scrollable* `.pane-body`, so its scrollbar hugged the 620px box instead of reaching the pane's right edge (and the mobile override meant to correct this was a descendant selector that could never match the element carrying the inline style). The scrollable pane now spans the full width; the content column is capped at 620px instead.
- **Bottom nav opened screens stacked together** — on phones, Upload and About rendered *below* the always-visible credentials form instead of as their own screen. They now replace the form pane (`body[data-view]` + a mobile rule), field values persist in the DOM so uploads keep their credentials, and every view switch scrolls to the top.
- **"Verify credentials only" ran all 9 tests** — the web UI sent `only` to `POST /run-probe` but the server ignored it. The server now filters the pipeline exactly like the CLI's `--only`, and still always runs `cleanup` when objects were written.
- **Status pills lost their colour after results arrived** — `pill()` built the updated element with a string replace that produced a malformed `class` attribute, leaving every completed row with a bare, colourless pill. `pill()` now takes the test id and emits a well-formed element.
- **Horizontal overflow on narrow screens** — `.pane-right` got `min-width: 0`, so long result lines and report tables can no longer push the layout wider than the viewport.

### Added

- **Discovery mode — run with endpoint + bucket only** — no keys configured? The `endpoint-style` test probes both addressing styles with anonymous `fetch()` requests (style detection needs no signature — any HTTP answer routes the style), the `credentials` test reports a clean *discovery-only run* verdict with a hint instead of a `CredentialsProviderError` failure, and the six signed tests SKIP with the same hint. The SDK default credential chain is never assumed dead: if it holds credentials, the credentials test proves it with a real request (`vars.chainCredentials`) and every signed test runs anyway. `bucket-access` needs no keys at all, so a keys-only form still yields style + public/private verdicts. Fetch-probe errors also surface their underlying cause code (`DEPTH_ZERO_SELF_SIGNED_CERT`, `ENOTFOUND`, …) instead of a bare *"fetch failed"*, and anonymous probe failures caused by a rejected certificate get a dedicated verdict.
- **`--tls-insecure` / `S3_POC_TLS_INSECURE` / `tlsInsecure` / the UI's "TLS certificate" option** — skip certificate verification for self-signed and private-CA endpoints. The SDK clients get a permissive HTTPS agent; `NODE_TLS_REJECT_UNAUTHORIZED` is set so the undici `fetch()` probes (presigned, anonymous) pass too. The CLI banner shows `tls insecure` when it's on.
- **Signing-region hint** — when a gateway rejects the SigV4 credential scope (`AuthorizationHeaderMalformed … expected: '<date>/<region>/s3/aws4_request'`), the expected region is extracted from the error and hinted in the `credentials` and `bucket-region` tests — e.g. *the service expected signing region "garage"*. A wrong `--region` used to poison every signed request with no clue why.
- **TLS diagnostics in `endpoint-style`** — a style probe that failed on the certificate (`DEPTH_ZERO_SELF_SIGNED_CERT`, …) now says so and points at `NODE_EXTRA_CA_CERTS`, `--use-system-ca`, or `--tls-insecure`; the "only X style works" line distinguishes a rejected certificate from non-resolving DNS.
- **Bucket access type detection** — new `bucket-access` test (#8 of 10): probes the bucket with plain unauthenticated `fetch()` — anonymously GETs an object the run wrote (200 = public read, verified), else a never-written key (404 = the bucket evaluates anonymous requests, 403 = denied), plus an anonymous ListObjectsV2. The verdict lands in the compatibility report (`bucket access: public/private/…`). Anonymous URLs use the addressing style detected by `endpoint-style` (`ctx.vars.addressStyle`).
- **Stop provision** — a **Stop probe** button in the UI (visible while a run is going) aborts the SSE stream *and* POSTs `/stop-probe` — an abort alone may not close the socket (the client can keep draining the stream), so the explicit signal is what the server trusts; socket-close listeners remain as a backup. The server halts the pipeline between tests, still runs cleanup so no test objects are orphaned, and logs the stop. The UI paints the partial summary under a "Stopped" progress label — for client-side stops and externally triggered ones alike.
- **More breakpoints** — form pane slims down below 1200px, test-row headers de-clutter below 600px (test-id column hidden, tighter indents), report tables tighten on phones, and the bottom nav respects iOS safe-area insets.
- **`prefers-reduced-motion` support** — the pulsing ready-dot and drawer transition stand down when the OS asks.
- **Favicon & meta** — `public/favicon.svg` brand mark, `theme-color`, and a page `description`; `server.js` serves the right MIME types for static assets.
- **Repo docs** — `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `config.example.json` (since `config.json` is git-ignored).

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
