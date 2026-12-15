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
 *   Not on Vercel (it needs a long-running process and ~1 GB of virus
 *   signatures). Plan: a small container (e.g. the official clamav/clamav
 *   image on Fly.io or Railway) reachable only over a private network or
 *   TLS tunnel. The host and port come from environment settings
 *   (CLAMD_HOST, CLAMD_PORT), never from code.
 */
import { Socket } from 'node:net';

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
    return new Promise((resolve) => {
      const socket = new Socket();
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

      socket.connect(port, host, () => {
        socket.write('zINSTREAM\0');
        for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
          const chunk = bytes.subarray(offset, offset + chunkBytes);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length, 0);
          socket.write(size);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4)); // zero length = end of file
      });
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

/**
 * clamdScannerFromEnv — builds the real scanner from environment settings.
 * Takes: an environment object (defaults to process.env).
 * Throws: if CLAMD_HOST is missing, so a misconfigured server cannot
 * silently skip scanning.
 */
export function clamdScannerFromEnv(env: NodeJS.ProcessEnv = process.env): ClamdScanner {
  const host = env.CLAMD_HOST;
  if (!host) throw new Error('CLAMD_HOST is not set: uploads cannot be scanned, so they are refused.');
  return new ClamdScanner({ host, port: Number(env.CLAMD_PORT ?? 3310) });
}
