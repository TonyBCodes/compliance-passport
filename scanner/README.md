# The virus scanner

Every uploaded document is scanned for viruses before Docredi stores it
(security baseline, "Document pipeline and AI"). This folder is the small
server that does the scanning. The web app on Vercel cannot run it itself:
ClamAV needs a program that stays running and over 1 GB of memory for its
virus signatures.

## How it fits together

```
web app (Vercel)                        scanner server (Fly.io, "iad")
src/documents/scanner.ts                 ┌──────────────────────────────┐
  ClamdScanner ──── TLS 1.3, both ─────▶ │ stunnel :3311  (front door)  │
                    sides show a         │      │                       │
                    certificate          │      ▼ 127.0.0.1 only        │
                                         │ clamd :3310   (ClamAV)       │
                                         │ freshclam     (daily updates)│
                                         └──────────────────────────────┘
```

- **ClamAV** is free, open-source antivirus maintained by Cisco Talos. We
  use their official `clamav/clamav` image.
- **clamd has no password and no encryption**, so it listens only inside
  the server. The one way in is **stunnel**, which accepts only TLS 1.3
  connections that show a client certificate signed by Docredi's own
  private certificate authority (CA). The app likewise trusts only a
  scanner whose certificate that CA signed. Strangers cannot use the
  scanner, nobody can read a file on the way, and the app cannot be fooled
  into sending files to an impostor.
- Fly.io passes the encrypted connection straight through (it never
  decrypts it), so documents are only ever readable inside our app and our
  scanner. No other company sees them.
- **Fail closed.** If the scanner is down, slow, or the certificates are
  wrong, the app refuses the upload. A file is never stored unscanned.
- Files are scanned in memory and not kept: clamd reads the stream,
  answers "OK" or names the virus, and forgets it.

| File | What it is |
| --- | --- |
| `Dockerfile` | Builds the server from the official ClamAV image, adds stunnel, keeps clamd on 127.0.0.1. |
| `stunnel.conf` | The front door's rules: TLS 1.3, client certificate required. |
| `start-scanner.sh` | Writes the certificates from Fly.io secrets, starts everything, restarts the server if anything stops. |
| `fly.toml` | Fly.io settings: one always-on server, 3 GB memory, raw TCP on port 3311. |
| `make-certs.sh` | Makes the private CA and the two certificates. |
| `make-eicar-pdf.sh` | Makes a harmless test PDF the scanner must refuse. |
| `../.github/workflows/scanner.yml` | Deploys on merge to main, on demand, and weekly for security updates. |

## Cost

Fly.io prices checked Fri Dec 18, 2026 ET
([pricing](https://docs.fly.io/about/pricing),
[Oct 2026 update](https://fly.io/pricing-update/)): about **$19.39/month**
for 2 shared CPUs with 3 GB (Fly.io allows at most 2 GB per shared CPU),
plus **$2/month** for a dedicated IPv4 address (raw TCP needs one;
Vercel's servers do not use IPv6). About $21.39/month in total. A
dedicated IPv4 address needs Fly.io's pay-as-you-go plan, not the Free
plan. A 2 GB server is about $12.70 + $2; set `cpus = 1`,
`memory = "2gb"` and `SCANNER_LOW_MEMORY = "true"` in `fly.toml`, and
accept that scans pause for up to a minute once or twice a day while new
signatures load.

## One-time setup

Run these in a terminal with `bash` (macOS, Linux, or Git Bash on
Windows), from the repository folder. Nothing here goes in a commit or a
chat.

1. **Fly.io account.** Sign up at fly.io, add a card, and switch to the
   pay-as-you-go plan (the Free plan has no dedicated IPv4).
   Install `flyctl` and sign in: `fly auth login`.
2. **Create the app and its address.**
   ```
   fly apps create docredi-scanner
   fly ips allocate-v4 -a docredi-scanner      # $2/month, answer yes
   ```
3. **Make the certificates** in a new folder outside the repository:
   ```
   sh scanner/make-certs.sh docredi-scanner.fly.dev ~/docredi-scanner-certs
   ```
4. **Give the scanner its half** (one-line base64, so no line-break trouble):
   ```
   cd ~/docredi-scanner-certs
   printf 'SCANNER_TLS_CERT=%s\nSCANNER_TLS_KEY=%s\nSCANNER_CLIENT_CA=%s\n' \
     "$(base64 -w0 server.pem)" "$(base64 -w0 server.key)" "$(base64 -w0 ca.pem)" \
     | fly secrets import -a docredi-scanner --stage
   ```
5. **Deploy**, from the repository's `scanner` folder:
   `fly deploy --remote-only --ha=false`. Wait for "clamd is answering" in
   `fly logs -a docredi-scanner`.
6. **Let GitHub deploy from now on:**
   `fly tokens create deploy -a docredi-scanner`, and save the output as
   the repository secret `FLY_API_TOKEN` (GitHub → Settings → Secrets and
   variables → Actions).
7. **Give the web app its half** in Vercel → Project → Settings →
   Environment Variables, **Production only**, marked Sensitive:

   | Name | Value |
   | --- | --- |
   | `CLAMD_HOST` | `docredi-scanner.fly.dev` |
   | `CLAMD_PORT` | `3311` |
   | `CLAMD_TLS_CA` | output of `base64 -w0 ca.pem` |
   | `CLAMD_TLS_CERT` | output of `base64 -w0 client.pem` |
   | `CLAMD_TLS_KEY` | output of `base64 -w0 client.key` |

8. **Delete the certificate folder** (`rm -rf ~/docredi-scanner-certs`).
   Everything needed now lives in Fly.io and Vercel secrets. If you want
   to issue new certificates later without touching the scanner's trust,
   keep only `ca.key` and `ca.pem` offline (for example in a password
   manager), never on a shared drive.
9. **Check it:** the app's Settings page should no longer list scanner
   settings as missing. Then make the harmless test file every antivirus
   flags on purpose (`sh scanner/make-eicar-pdf.sh ~/eicar-test.pdf`) and
   upload it: it must be refused as infected. A normal PDF must go through.

## Renewing the certificates (every 2 years)

The certificates last 730 days. Before they run out, repeat steps 3, 4,
5 and 7 (new folder name), then step 8. Until you do, uploads are refused,
never accepted unscanned.

## Live (set up Fri Dec 18, 2026 ET)

App `docredi-scanner` at `docredi-scanner.fly.dev:3311`, one machine
(2 shared CPUs, 3 GB) in `iad`. Checked from outside over mutual TLS: a
clean file passed, the EICAR test was caught, and a caller without our
certificate was refused. The first deploy found the two fixes now in
`fly.toml` (`cpus = 2`) and `stunnel.conf` (`syslog = no`).

## Checking it locally

`npm test` in the repository root runs the app side against a pretend
scanner over real mutual TLS, including the refusals (stranger
certificate, impostor scanner, wrong name). On Dec 18, 2026 ET the server
side was also checked against the real `clamav/clamav:1.5` image: clean
file passed, the EICAR test file was caught, a 10 MB file was scanned, a
caller without a certificate and a plain unencrypted caller were both
turned away, and killing clamd made the server exit so it gets restarted.
