# S3Forge Verify

**End-to-end verifier for S3-compatible storage services.**

Point it at any bucket you've built or configured. It runs the full S3 operation lifecycle using the official AWS SDK v3 — the exact same code path your application uses — and tells you precisely what works, what doesn't, and why. At the end it gives you a live presigned GET URL you can open in a browser as final proof.

---

## Two ways to use it

### Web UI

```bash
npm start
```

Opens at `http://localhost:3737` (also accessible on your LAN at the network address printed on startup). Fill in your credentials, click **Run full probe**, and watch results stream in live. The **Manual Upload** tab lets you upload any file and get back a presigned GET URL to verify the full download path.

### CLI

```bash
npm run probe -- --endpoint "https://your-host.example.com" \
  --bucket "my-bucket" \
  --access-key "YOUR_KEY_ID" \
  --secret-key "YOUR_SECRET"
```

---

## What it tests

| # | Test | What it proves |
|---|------|----------------|
| 1 | `endpoint-style` | Endpoint reachable. Probes **path-style vs virtual-hosted-style** addressing with a request-capturing handler, so the report shows the exact URL the SDK built. |
| 2 | `credentials` | **HeadBucket** — credentials accepted, bucket exists. Disambiguates wrong credentials vs missing bucket via ListBuckets. |
| 3 | `bucket-region` | GetBucketLocation vs your signing region — a mismatch causes 403s on some services. |
| 4 | `put-get` | **PutObject → GetObject → byte-compare**. Checks ETag format and flexible-checksum headers. Auto-retries with checksums disabled if the service rejects them. |
| 5 | `head-list` | HeadObject metadata round-trip + ListObjectsV2 prefix listing. |
| 6 | `copy` | Server-side CopyObject — a frequent point of deviation in custom implementations. |
| 7 | `presigned` | Presigned PUT + GET URLs exercised with plain `fetch()`. On pass, the GET URL is printed in the summary as your end-to-end proof. |
| 8 | `bucket-access` | **Public vs private bucket.** Plain unauthenticated `fetch()` — no signature: an object this run wrote is fetched anonymously (200 = public read, verified); otherwise a never-written key is fetched (404 = the bucket evaluates anonymous requests, 403 = denied), plus an anonymous ListObjectsV2. The verdict lands in the compatibility report. |
| 9 | `multipart` | Full multipart lifecycle: CreateMultipartUpload → UploadPart × 2 → CompleteMultipartUpload → HeadObject size check. |
| 10 | `cleanup` | Aborts leftover multipart uploads, batch-deletes all test objects (falls back to single deletes if unsupported), and verifies the prefix is empty. Always runs when objects were written. |

At the end you get a **compatibility report** (addressing style, region, ETag format, checksum behaviour, bucket access, batch-delete, presigned, multipart) and a live presigned GET URL.

---

## Requirements

- **Node.js 20+** (uses built-in `fetch` and ES modules)
- An S3-compatible bucket with credentials

---

## Install

```bash
git clone https://github.com/your-org/s3forge-verify.git
cd s3forge-verify
npm install

# Optional — for the CLI's config.json fallback
cp config.example.json config.json
```

---

## Running the web UI

```bash
npm start
```

```
  S3Forge Verify
    local   →  http://localhost:3737
    network →  http://192.168.x.x:3737
```

Fill in the **Bucket connection** form on the left, then:

- **Run full probe** — runs all 10 tests and streams results live
- **Stop probe** — appears while a run is going; aborts it. The run halts after the test in flight, and cleanup still executes, so no test objects are left behind. The partial summary is painted under a "Stopped" progress label.
- **Verify credentials only** — runs only `endpoint-style`, `credentials`, `bucket-region` (no objects written, safe on production buckets)
- **Manual Upload tab** — upload any file and get a presigned GET URL back

### Changing the port

```bash
# Linux / macOS
PORT=8080 npm start

# Windows (PowerShell)
$env:PORT = 8080; npm start
```

---

## Running the CLI

### Flags

```bash
node src/index.js \
  --endpoint   "https://your-bucket-host.example.com" \
  --bucket     "my-bucket" \
  --region     "us-east-1" \
  --access-key "YOUR_KEY_ID" \
  --secret-key "YOUR_SECRET_KEY"
```

### Environment variables

```bash
export S3_POC_ENDPOINT="https://your-bucket-host.example.com"
export S3_POC_BUCKET="my-bucket"
export S3_POC_REGION="us-east-1"
export S3_POC_ACCESS_KEY_ID="YOUR_KEY_ID"
export S3_POC_SECRET_ACCESS_KEY="YOUR_SECRET_KEY"
node src/index.js
```

### config.json

```json
{
  "endpoint":        "https://your-bucket-host.example.com",
  "region":          "us-east-1",
  "bucket":          "my-bucket",
  "accessKeyId":     "YOUR_KEY_ID",
  "secretAccessKey": "YOUR_SECRET_KEY",
  "forcePathStyle":  null
}
```

> `config.json` is git-ignored — copy `config.example.json` to `config.json`
> and fill in your values. Never commit credentials.

**Config precedence:** CLI flags → `S3_POC_*` env vars → `config.json`

---

## All CLI flags

```
--endpoint <url>        S3-compatible endpoint URL
--bucket <name>         Bucket name (required)
--region <region>       Signing region (default: us-east-1)
--access-key <id>       Access key ID
--secret-key <secret>   Secret access key
--session-token <tok>   Session token (temporary credentials only)
--path-style            Force path-style addressing  (endpoint/bucket/key)
--no-path-style         Force virtual-hosted-style  (bucket.endpoint/key)
--tls-insecure          Allow self-signed / private-CA certificates (insecure TLS)
--create-bucket         Create the bucket if it does not exist
--keep                  Leave test objects in the bucket after the run
--only <ids>            Run only these tests, comma-separated
--skip <ids>            Skip these tests, comma-separated
--verbose               Print full error stacks
--part-size-mb <n>      Multipart part size in MiB (default: 5)
--list-tests            Print all test IDs and exit
--help
```

**Exit codes:** `0` all passed · `1` at least one test failed · `2` config error

---

## Environment variable reference

| Variable | Purpose | Default |
|----------|---------|---------|
| `S3_POC_ENDPOINT` | Bucket endpoint URL | — |
| `S3_POC_REGION` | Signing region | `us-east-1` |
| `S3_POC_BUCKET` | Bucket name | — |
| `S3_POC_ACCESS_KEY_ID` | Access key ID | — |
| `S3_POC_SECRET_ACCESS_KEY` | Secret access key | — |
| `S3_POC_SESSION_TOKEN` | Session token | — |
| `S3_POC_FORCE_PATH_STYLE` | `true` / `false` | auto-detect |
| `S3_POC_TLS_INSECURE` | `true` skips TLS certificate verification (self-signed / private CA) | `false` |
| `S3_POC_PREFIX` | Key prefix for test objects | `s3forge-verify` |
| `S3_POC_CREATE_BUCKET` | `true` to create the bucket if missing | `false` |
| `S3_POC_PART_SIZE_MB` | Multipart part size in MiB | `5` |
| `S3_POC_KEEP` | `true` to leave test objects in the bucket | `false` |
| `PORT` | Web server port | `3737` |

---

## Reading the results

### Result table

| Result | Meaning |
|--------|---------|
| `✓ PASS credentials` | Credentials valid, bucket exists. |
| `✗ FAIL credentials` — "credentials work, bucket is missing" | Credentials are fine, bucket name wrong or not yet created. Run with `--create-bucket`. |
| `✗ FAIL credentials` — "bucket missing OR credentials invalid" | Bad key/secret, or the key lacks permission for ListBuckets. |
| `✗ FAIL endpoint-style` | Endpoint unreachable — check the URL, DNS, or firewall. |
| `⚠ WARN bucket-region` | Bucket's region differs from your signing region. Update `--region` to match. |
| `✗ FAIL put-get` with checksum note | Service rejected the SDK's default checksum headers. The probe retried automatically; check the `checksums` line in the compatibility report. |

### End-to-end proof URL

When the `presigned` test passes, the summary shows:

```
  END-TO-END URL  (presigned GET — valid 5 min)
    https://your-host/your-bucket/s3forge-verify/presigned-test.txt?X-Amz-...
```

That URL proves the full chain worked: credentials accepted → object stored → presigned signing works → public download resolves.

---

## Common S3 compatibility gotchas

**Path vs virtual-hosted style**
Many services only resolve `bucket.host.tld` when a wildcard DNS record exists. The verifier probes both styles and pins whichever one responds — same logic as `use_path_style_endpoint` in frameworks like Laravel.

**Discovery mode — endpoint + bucket only**
You don't need credentials for a first pass. Fill in just the endpoint and bucket and hit run: the verifier probes both addressing styles with **anonymous requests** (style detection needs no signature), reports the bucket's public/private access type, and skips the signed tests with a hint instead of drowning in misleading `CredentialsProviderError` failures. If the SDK default credential chain happens to hold credentials (env vars, profile, SSO, instance role), the signed tests run anyway — the credentials test proves it with a real request rather than assuming. Fill in the access key, secret key, and region afterwards for the full 10-test suite.

**Flexible checksums**
AWS SDK v3 sends `x-amz-checksum-*` headers on PutObject by default. Older or partial S3 implementations reject these. The verifier retries automatically with `requestChecksumCalculation: WHEN_REQUIRED` and reports which mode your service needs.

**Region signing**
A mismatch between your configured region and what GetBucketLocation reports is flagged as a warning. Some services 403 or redirect on a region mismatch even when the endpoint is otherwise correct. Stricter gateways (e.g. **Garage**) verify the SigV4 *credential scope* itself and answer `AuthorizationHeaderMalformed` to every request signed with the wrong region — and the error names the scope it expected, so the verifier surfaces it as a hint: *the service expected signing region "…"*.

**401 vs 403 (and 400)**
Real S3 answers a denied HeadBucket with `403`, but many gateways answer `401 Unauthorized` when signature verification fails — and strict verifiers like Garage answer `400 AuthorizationHeaderMalformed` when the signing scope doesn't match. The verifier treats **any HTTP answer** as "the endpoint answered"; only DNS/TLS/connection failures count as unreachable — so style detection and credential disambiguation work on all of them.

**Self-signed certificates**
If the endpoint — or its wildcard vhost — serves a self-signed or private-CA certificate, Node rejects the TLS handshake before any S3 semantics happen; the style probe reports `DEPTH_ZERO_SELF_SIGNED_CERT` or similar. Three ways through it:

- install the root CA and point `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` at it (covers the SDK *and* `fetch`),
- run Node with `--use-system-ca`,
- or let the verifier skip verification: `--tls-insecure` / `S3_POC_TLS_INSECURE=true` / the **TLS certificate** option in the web UI.

**ETag format**
Single-part uploads produce a plain MD5 ETag on real S3. Multipart uploads produce a `{hash}-{N}` composite. If your service returns something different it shows up in the compatibility report — this matters for applications that compare ETags to detect changes.

---

## Project structure

```
s3forge-verify/
├── src/
│   ├── index.js          CLI — arg parsing, test runner, exit codes
│   ├── config.js         Config resolution (CLI → env → config.json)
│   ├── s3-client.js      S3Client factory, request-capture handler, error formatting
│   ├── report.js         Terminal output — compatibility report, end-to-end URL
│   └── tests/
│       ├── index.js      Test registry
│       ├── endpoint-style.js
│       ├── credentials.js
│       ├── bucket-region.js
│       ├── put-get.js
│       ├── head-list.js
│       ├── copy.js
│       ├── presigned.js
│       ├── bucket-access.js
│       ├── multipart.js
│       └── cleanup.js
├── public/
│   ├── index.html        Web UI (single file, no build step)
│   └── favicon.svg
├── server.js             Web server — serves UI, /run-probe SSE, /manual-upload
├── config.example.json   Sample config (config.json itself is git-ignored)
├── .env.example          Environment variable reference
├── package.json
└── README.md
```

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## Community

- [CHANGELOG.md](CHANGELOG.md) — release history
- [SECURITY.md](SECURITY.md) — how to report a vulnerability
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — community standards

## License

MIT — see [LICENSE](LICENSE).
