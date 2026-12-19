/**
 * scanner.ts — malware scanning for uploads, using ClamAV.
 *
 * WHY THIS FILE EXISTS
 *   Security baseline, "Document pipeline and AI": every upload gets a
 *   malware scan before it is stored or read. ClamAV is a free, widely used
 *   open-source virus scanner. It runs as a small server ("clamd") that we
 *   send the file to over a network connection; it answers "OK" or names
 *   what it found.
 *
 * FAIL CLOSED
 *   If the scanner is down, slow, or answers something we do not
 *   understand, the result is "error", and the pipeline refuses the file.
 *   A file is only ever treated as clean when ClamAV clearly says so.
 *
 * WHERE CLAMD RUNS
 *   Not on Vercel (it needs a long-running process and over 1 GB of virus
 *   signatures). It runs in its own small server (see the scanner/ folder:
 *   the official clamav/clamav image on Fly.io). The host and port come
 *   from environment settings (CLAMD_HOST, CLAMD_PORT), never from code.
 *
 * WHY THE CONNECTION IS LOCKED WITH CERTIFICATES (mutual TLS)
 *   clamd itself has no password and no encryption: anyone who can reach
 *   its port can use it, and the file travels in plain sight. Our files
 *   are staff documents, so that is not acceptable over the internet.
 *   In front of clamd sits "stunnel", which only accepts connections that
 *   (a) are encrypted with TLS 1.3 and (b) show a client certificate signed
 *   by our own private certificate authority (CA). The app, in turn, only
 *   trusts a scanner whose certificate was signed by that same CA. So:
 *     - nobody can read a file on its way to the scanner,
 *     - nobody but Docredi can use the scanner, and
 *     - Docredi cannot be tricked into sending files to a fake scanner.
 *   The three certificate pieces come from environment settings
 *   (CLAMD_TLS_CA, CLAMD_TLS_CERT, CLAMD_TLS_KEY). clamdScannerFromEnv
 *   refuses to talk to a scanner over the network without them; plain,
 *   unencrypted connections are allowed only to this same computer
 *   (127.0.0.1 / localhost), which is what the tests use.
 */
import { Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

/** What a scan found. */
export type ScanResult =
  | { verdict: 'clean'; engine: string }
  | { verdict: 'infected'; engine: string; signature: string }
  | { verdict: 'error'; engine: string; message: string };

/**
 * Anything that can scan a file. The pipeline depends on this small
 * interface, not on ClamAV itself, so tests can use a stand-in scanner
 * and we could switch scanners later without touching the pipeline.
 */
export interface MalwareScanner {
  scan(bytes: Uint8Array): Promise<ScanResult>;
}

export interface ClamdOptions {
  host: string;
  port: number;
  /** Give up after this long and report an error (fail closed). */
  timeoutMs?: number;
  /** Bytes per chunk sent to clamd. Must stay under clamd's StreamMaxLength. */
  chunkBytes?: number;
  /**
   * Mutual TLS settings. When given, the connection is encrypted and both
   * sides prove who they are with certificates. All values are PEM text.
   */
  tls?: ClamdTlsOptions;
}

/** The certificate pieces for a mutual-TLS connection (all PEM text). */
export interface ClamdTlsOptions {
  /** Our private CA's certificate: the only authority we trust for the scanner. */
  ca: string;
  /** The app's own client certificate (signed by the CA). */
  cert: string;
  /** The private key that goes with the client certificate. */
  key: string;
  /**
   * The name the scanner's certificate must carry. Defaults to the host.
   * Set it only if you connect by IP address.
   */
  servername?: string;
}

/**
 * ClamdScanner — talks to a ClamAV daemon with its INSTREAM command.
 *
 * The INSTREAM conversation:
 *   1. we send "zINSTREAM\0"
 *   2. we send the file in chunks, each prefixed by its length as a 4-byte
 *      big-endian number
 *   3. we send a zero length (four 0 bytes) to say "that's all"
 *   4. clamd answers "stream: OK\0" or "stream: <Name> FOUND\0"
 *      (or "... ERROR\0" if something went wrong on its side)
 */
export class ClamdScanner implements MalwareScanner {
  private readonly engine = 'clamav';

  constructor(private readonly options: ClamdOptions) {}

  /**
   * scan — sends the file to clamd and reads its verdict.
   * Takes: the file bytes. Returns: clean, infected (with the signature
   * name), or error. Never throws: every failure becomes "error".
   */
  scan(bytes: Uint8Array): Promise<ScanResult> {
    const { host, port, timeoutMs = 30_000, chunkBytes = 64 * 1024 } = this.options;
    const { tls } = this.options;
    return new Promise((resolve) => {
      // With TLS settings we open an encrypted, certificate-checked
      // connection; without them, a plain one (only ever allowed locally,
      // see clamdScannerFromEnv). Both behave the same after connecting.
      const socket = tls
        ? tlsConnect({
            host,
            port,
            ca: tls.ca,
            cert: tls.cert,
            key: tls.key,
            servername: tls.servername ?? host,
            // TLS 1.3 only: the newest version, no weak older settings.
            minVersion: 'TLSv1.3',
            // Refuse any scanner whose certificate our CA did not sign, or
            // whose name does not match. (This is Node's default; written
            // out so nobody "simplifies" it away.)
            rejectUnauthorized: true,
          })
        : new Socket();
      let reply = '';
      let settled = false;
      // Settle exactly once, then close the connection.
      const finish = (result: ScanResult) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(timeoutMs, () => finish({ verdict: 'error', engine: this.engine, message: 'scanner timed out' }));
      socket.on('error', (err) => finish({ verdict: 'error', engine: this.engine, message: `scanner unreachable: ${err.message}` }));
      socket.on('data', (data) => {
        reply += data.toString('utf8');
        // clamd ends its answer with a zero byte.
        if (reply.includes('\0')) finish(interpretClamdReply(reply, this.engine));
      });
      socket.on('end', () => finish(interpretClamdReply(reply, this.engine)));

      // sendFile — the INSTREAM conversation described above.
      const sendFile = () => {
        socket.write('zINSTREAM\0');
        for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
          const chunk = bytes.subarray(offset, offset + chunkBytes);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length, 0);
          socket.write(size);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4)); // zero length = end of file
      };

      if (tls) {
        // "secureConnect" fires only after the certificates checked out.
        socket.once('secureConnect', sendFile);
      } else {
        socket.connect(port, host, sendFile);
      }
    });
  }
}

/**
 * interpretClamdReply — turns clamd's text answer into a ScanResult.
 *
 * Takes: the raw reply and the engine name. Returns: the verdict.
 * Why separate: easy to test every kind of reply without a network.
 * Anything we do not recognise is an error (fail closed).
 */
export function interpretClamdReply(raw: string, engine = 'clamav'): ScanResult {
  const reply = raw.replace(/\0/g, '').trim();
  if (reply === 'stream: OK') return { verdict: 'clean', engine };
  const found = /^stream: (.+) FOUND$/.exec(reply);
  if (found) return { verdict: 'infected', engine, signature: found[1]! };
  return { verdict: 'error', engine, message: reply ? `unexpected scanner reply: ${reply.slice(0, 100)}` : 'empty scanner reply' };
}

/** Host names that mean "this same computer", where plain TCP is acceptable. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * readPem — takes an environment value holding a PEM certificate or key,
 * returns the PEM text. Accepts the PEM itself, or the PEM encoded as
 * base64 on one line (easier to paste into some settings screens).
 * Returns undefined when the value is missing.
 */
export function readPem(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.startsWith('-----BEGIN')) return trimmed.replace(/\\n/g, '\n');
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
  return decoded.startsWith('-----BEGIN') ? decoded : undefined;
}

/**
 * missingScannerSettings — takes an environment object, returns the names
 * (never the values) of scanner settings that are missing or unusable.
 * Empty list = the scanner can be built. Used by the settings page so it
 * can say exactly what is left to set up.
 */
export function missingScannerSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  const host = env.CLAMD_HOST;
  if (!host) return ['CLAMD_HOST'];
  if (LOCAL_HOSTS.has(host)) return [];
  const missing: string[] = [];
  if (!readPem(env.CLAMD_TLS_CA)) missing.push('CLAMD_TLS_CA');
  if (!readPem(env.CLAMD_TLS_CERT)) missing.push('CLAMD_TLS_CERT');
  if (!readPem(env.CLAMD_TLS_KEY)) missing.push('CLAMD_TLS_KEY');
  return missing;
}

/**
 * clamdScannerFromEnv — builds the real scanner from environment settings.
 * Takes: an environment object (defaults to process.env).
 * Returns: a scanner. A scanner on another machine always uses mutual TLS.
 * Throws: if CLAMD_HOST is missing, or if the scanner is on another
 * machine and the certificate settings are missing, so a misconfigured
 * server can never skip scanning or send files unencrypted.
 */
export function clamdScannerFromEnv(env: NodeJS.ProcessEnv = process.env): ClamdScanner {
  const host = env.CLAMD_HOST;
  if (!host) throw new Error('CLAMD_HOST is not set: uploads cannot be scanned, so they are refused.');
  const port = Number(env.CLAMD_PORT || 3310);
  if (LOCAL_HOSTS.has(host)) return new ClamdScanner({ host, port });
  const missing = missingScannerSettings(env);
  if (missing.length > 0) {
    throw new Error(
      `The virus scanner is on another machine, so its connection must be encrypted, but these settings are missing or unreadable: ${missing.join(', ')}. Uploads are refused.`,
    );
  }
  return new ClamdScanner({
    host,
    port,
    tls: {
      ca: readPem(env.CLAMD_TLS_CA)!,
      cert: readPem(env.CLAMD_TLS_CERT)!,
      key: readPem(env.CLAMD_TLS_KEY)!,
      servername: env.CLAMD_TLS_SERVERNAME || undefined,
    },
  });
}
