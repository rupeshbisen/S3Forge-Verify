# Security Policy

Thank you for helping keep S3Forge Verify — and the buckets people verify it
against — safe.

## Supported versions

| Version | Supported          |
|---------|--------------------|
| 1.0.x   | :white_check_mark: |

Older versions are best-effort only.

## Reporting a vulnerability

**Please do not open a public issue.** Instead:

1. Prefer **GitHub's private vulnerability reporting** for this repository
   (security tab → "Report a vulnerability"), if enabled, **or**
2. Email the maintainer directly — the address is in `package.json`
   (`maintainers` / author field).

Include as much of the following as you can:

- Your **Node.js version** (`node --version`) and **operating system**
- Which surface is affected — **web UI / server**, **CLI**, or **a test module**
- A **description of the issue** and its **impact** (what an attacker gains)
- **Steps to reproduce**, including a minimal `config.json` or request body
  (redact real credentials — masked or placeholder values are fine)
- Any **proof of concept**, logs, or captured output

**What to expect:** an acknowledgment within ~72 hours, triage, and — once
confirmed — a fix or mitigation plus credit in the changelog. You are welcome
to agree on a public disclosure date with us.

## Scope notes specific to this project

S3Forge Verify is a **verification tool**, not a service, which shapes its
threat model:

- **No third-party calls.** Everything the tool does goes to the S3-compatible
  endpoint *you* configure. There is no telemetry, no analytics, and no
  bundled call home.
- **Credentials travel only to your endpoint.** They are entered in the web
  UI or supplied via CLI flags / `S3_POC_*` env vars / `config.json`, and are
  sent to the configured endpoint for signing. The CLI banner masks them, and
  nothing is written to disk at runtime.
- **The web server is a credential relay by design.** `POST /run-probe` and
  `POST /manual-upload` accept an endpoint and credentials **in the request
  body** and forward them to that endpoint, then return presigned URLs.
  Consequences worth knowing:
  - Anyone who can **reach the server** can use it to talk to an endpoint of
    their choice with credentials they supply (and, with a valid target, read
    results back). Run the verifier on a **trusted network**, or put it behind
    a reverse proxy with authentication and TLS if it must be exposed.
  - The server binds to `0.0.0.0` and sends
    `Access-Control-Allow-Origin: *` so the UI works from any LAN address.
    Again: fine on a trusted network, restrictive in front of the internet.
- **Presigned URLs are bearer credentials.** The end-to-end proof URL and the
  manual-upload URL grant read access to a single object until they expire
  (5 minutes for the probe, 1 hour for manual uploads). Treat them like
  secrets: don't paste them into public channels while they are live.
- **Test objects are written to your bucket** under the configured prefix
  (default `s3forge-verify/`) and deleted by the `cleanup` test. A run against
  a production bucket briefly creates and removes objects there — review the
  prefix and bucket permissions accordingly.
- **The server trusts uploaded file content.** `/manual-upload` streams the
  request body into memory and forwards it to the endpoint; there is no size
  cap beyond Node's defaults. Another reason to keep the server on a trusted
  network or behind a proxy that limits body size.

Findings that fall outside the above (e.g. a bug in the multipart parser or a
prototype-pollution-style trick in config handling) are still very welcome —
this list describes *expected* behaviour, not an exemption list.