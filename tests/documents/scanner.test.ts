/**
 * scanner.test.ts — the ClamAV scanner, against a pretend clamd server
 * running on this computer (no real ClamAV, no internet).
 *
 * The pretend server speaks just enough of clamd's INSTREAM protocol: it
 * collects the length-prefixed chunks until the zero-length end marker,
 * then answers. That proves our side of the conversation is right.
 */
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamdScanner, clamdScannerFromEnv, interpretClamdReply } from '../../src/documents/scanner.js';

let server: Server | null = null;

/**
 * startFakeClamd — listens on a free local port. `answer` decides the
 * reply from the bytes received; returning null means "never answer"
 * (to test the timeout).
 */
async function startFakeClamd(answer: (file: Buffer) => string | null): Promise<number> {
  server = createServer((socket) => {
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      const command = 'zINSTREAM\0';
      if (buffer.length < command.length) return;
      expect(buffer.subarray(0, command.length).toString()).toBe(command);
      // Walk the chunks: 4-byte big-endian length, then that many bytes.
      let i = command.length;
      const chunks: Buffer[] = [];
      while (i + 4 <= buffer.length) {
        const len = buffer.readUInt32BE(i);
        if (len === 0) {
          const reply = answer(Buffer.concat(chunks));
          if (reply !== null) socket.end(reply);
          return;
        }
        if (i + 4 + len > buffer.length) return; // wait for more data
        chunks.push(buffer.subarray(i + 4, i + 4 + len));
        i += 4 + len;
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

describe('reading clamd replies', () => {
  it('understands clean, infected and anything else (fail closed)', () => {
    expect(interpretClamdReply('stream: OK\0')).toEqual({ verdict: 'clean', engine: 'clamav' });
    expect(interpretClamdReply('stream: Eicar-Test-Signature FOUND\0')).toEqual({
      verdict: 'infected',
      engine: 'clamav',
      signature: 'Eicar-Test-Signature',
    });
    expect(interpretClamdReply('INSTREAM size limit exceeded. ERROR\0').verdict).toBe('error');
    expect(interpretClamdReply('').verdict).toBe('error');
  });
});

describe('ClamdScanner', () => {
  it('sends the whole file in chunks and reports clean', async () => {
    let received: Buffer = Buffer.alloc(0);
    const port = await startFakeClamd((file) => {
      received = file;
      return 'stream: OK\0';
    });
    const file = Buffer.alloc(10_000, 7);
    const result = await new ClamdScanner({ host: '127.0.0.1', port, chunkBytes: 4096 }).scan(file);
    expect(result).toEqual({ verdict: 'clean', engine: 'clamav' });
    expect(received.equals(file)).toBe(true);
  });

  it('reports what it found in an infected file', async () => {
    const port = await startFakeClamd((file) =>
      file.toString().includes('EICAR') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0',
    );
    const result = await new ClamdScanner({ host: '127.0.0.1', port }).scan(Buffer.from('X5O!P%@AP EICAR test'));
    expect(result).toMatchObject({ verdict: 'infected', signature: 'Eicar-Test-Signature' });
  });

  it('fails closed when the scanner is unreachable', async () => {
    const port = await startFakeClamd(() => 'stream: OK\0');
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    const result = await new ClamdScanner({ host: '127.0.0.1', port }).scan(Buffer.from('x'));
    expect(result.verdict).toBe('error');
  });

  it('fails closed when the scanner never answers', async () => {
    const port = await startFakeClamd(() => null);
    const result = await new ClamdScanner({ host: '127.0.0.1', port, timeoutMs: 200 }).scan(Buffer.from('x'));
    expect(result).toMatchObject({ verdict: 'error', message: 'scanner timed out' });
  });

  it('refuses to start without CLAMD_HOST, so scanning cannot be skipped by accident', () => {
    expect(() => clamdScannerFromEnv({})).toThrow(/CLAMD_HOST is not set/);
  });
});
