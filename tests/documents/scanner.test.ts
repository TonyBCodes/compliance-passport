/**
 * scanner.test.ts — the ClamAV scanner, against a pretend clamd server
 * running on this computer (no real ClamAV, no internet).
 *
 * The pretend server speaks just enough of clamd's INSTREAM protocol: it
 * collects the length-prefixed chunks until the zero-length end marker,
 * then answers. That proves our side of the conversation is right.
 * The second half does the same over mutual TLS, the way production runs.
 */
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ClamdScanner,
  clamdScannerFromEnv,
  interpretClamdReply,
  missingScannerSettings,
  readPem,
} from '../../src/documents/scanner.js';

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

// ---------------------------------------------------------------------------
// Mutual TLS: the encrypted, certificate-locked connection used in
// production. These tests make throwaway certificates with openssl (a
// standard tool on Linux and in CI), start a pretend clamd that only
// accepts TLS 1.3 with a client certificate, and check both sides refuse
// strangers.
// ---------------------------------------------------------------------------

/** The PEM files one test run needs. */
interface TestCerts {
  ca: string;
  serverCert: string;
  serverKey: string;
  clientCert: string;
  clientKey: string;
  /** A second, unrelated CA and a client cert it signed: a "stranger". */
  otherCa: string;
  strangerCert: string;
  strangerKey: string;
}

/**
 * makeTestCerts — takes nothing, returns freshly made certificates.
 * Why openssl and not a library: it is what scanner/make-certs.sh uses, so
 * the tests also prove that kind of certificate works with Node.
 */
function makeTestCerts(): TestCerts {
  const dir = mkdtempSync(join(tmpdir(), 'clamd-tls-'));
  const run = (args: string) => execSync(`openssl ${args}`, { cwd: dir, stdio: 'pipe' });
  // Makes a CA: a private key plus a self-signed certificate allowed to sign others.
  const makeCa = (name: string) => {
    run(`ecparam -name prime256v1 -genkey -noout -out ${name}.key`);
    run(`req -x509 -new -key ${name}.key -sha256 -days 2 -subj /CN=${name} -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign -out ${name}.pem`);
  };
  // Makes a certificate signed by `ca`, with the given extra settings.
  const makeLeaf = (name: string, ca: string, ext: string) => {
    run(`ecparam -name prime256v1 -genkey -noout -out ${name}.key`);
    run(`req -new -key ${name}.key -subj /CN=${name} -out ${name}.csr`);
    writeFileSync(join(dir, `${name}.ext`), ext);
    run(`x509 -req -in ${name}.csr -CA ${ca}.pem -CAkey ${ca}.key -CAcreateserial -days 2 -sha256 -extfile ${name}.ext -out ${name}.pem`);
  };
  makeCa('ca');
  makeCa('other-ca');
  makeLeaf('server', 'ca', 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n');
  makeLeaf('client', 'ca', 'extendedKeyUsage=clientAuth\n');
  makeLeaf('stranger', 'other-ca', 'extendedKeyUsage=clientAuth\n');
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  const certs: TestCerts = {
    ca: read('ca.pem'),
    serverCert: read('server.pem'),
    serverKey: read('server.key'),
    clientCert: read('client.pem'),
    clientKey: read('client.key'),
    otherCa: read('other-ca.pem'),
    strangerCert: read('stranger.pem'),
    strangerKey: read('stranger.key'),
  };
  rmSync(dir, { recursive: true, force: true });
  return certs;
}

let tlsServer: TlsServer | null = null;

/**
 * startFakeTlsClamd — like startFakeClamd, but behind TLS 1.3 that demands a
 * client certificate signed by `clientCa`, the way stunnel is set up in
 * scanner/stunnel.conf. Always answers "stream: OK" once the file arrives.
 */
async function startFakeTlsClamd(certs: TestCerts, clientCa: string, serverCert = certs.serverCert, serverKey = certs.serverKey): Promise<number> {
  tlsServer = createTlsServer(
    { cert: serverCert, key: serverKey, ca: clientCa, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3' },
    (socket) => {
      let buffer: Buffer = Buffer.alloc(0);
      socket.on('error', () => undefined);
      socket.on('data', (data) => {
        buffer = Buffer.concat([buffer, data]);
        // The zero-length end marker is the last four bytes we receive.
        if (buffer.length >= 14 && buffer.subarray(-4).equals(Buffer.alloc(4))) socket.end('stream: OK\0');
      });
    },
  );
  tlsServer.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => tlsServer!.listen(0, '127.0.0.1', resolve));
  const address = tlsServer.address();
  return typeof address === 'object' && address ? address.port : 0;
}

describe('ClamdScanner over mutual TLS', () => {
  // One set of certificates for the whole group (openssl takes a moment).
  const certs = makeTestCerts();

  afterEach(async () => {
    await new Promise<void>((resolve) => (tlsServer ? tlsServer.close(() => resolve()) : resolve()));
    tlsServer = null;
  });

  it('scans over an encrypted connection when both certificates check out', async () => {
    const port = await startFakeTlsClamd(certs, certs.ca);
    const scanner = new ClamdScanner({
      host: '127.0.0.1',
      port,
      tls: { ca: certs.ca, cert: certs.clientCert, key: certs.clientKey, servername: 'localhost' },
    });
    expect(await scanner.scan(Buffer.alloc(5000, 1))).toEqual({ verdict: 'clean', engine: 'clamav' });
  });

  it('is refused by the scanner when its client certificate is from a stranger CA (fail closed)', async () => {
    const port = await startFakeTlsClamd(certs, certs.ca);
    const scanner = new ClamdScanner({
      host: '127.0.0.1',
      port,
      timeoutMs: 2000,
      tls: { ca: certs.ca, cert: certs.strangerCert, key: certs.strangerKey, servername: 'localhost' },
    });
    expect((await scanner.scan(Buffer.from('x'))).verdict).toBe('error');
  });

  it('refuses a fake scanner whose certificate our CA did not sign (fail closed)', async () => {
    // The "scanner" here trusts our client, but presents a certificate
    // from a different CA, like an impostor would.
    const port = await startFakeTlsClamd(certs, certs.ca, certs.strangerCert, certs.strangerKey);
    const scanner = new ClamdScanner({
      host: '127.0.0.1',
      port,
      timeoutMs: 2000,
      tls: { ca: certs.ca, cert: certs.clientCert, key: certs.clientKey, servername: 'localhost' },
    });
    const result = await scanner.scan(Buffer.from('x'));
    expect(result.verdict).toBe('error');
  });

  it('refuses a scanner whose certificate carries the wrong name', async () => {
    const port = await startFakeTlsClamd(certs, certs.ca);
    const scanner = new ClamdScanner({
      host: '127.0.0.1',
      port,
      timeoutMs: 2000,
      tls: { ca: certs.ca, cert: certs.clientCert, key: certs.clientKey, servername: 'scanner.example.com' },
    });
    expect((await scanner.scan(Buffer.from('x'))).verdict).toBe('error');
  });
});

describe('scanner settings from the environment', () => {
  it('allows a plain connection only to this same computer', () => {
    expect(clamdScannerFromEnv({ CLAMD_HOST: '127.0.0.1' })).toBeInstanceOf(ClamdScanner);
    expect(missingScannerSettings({ CLAMD_HOST: 'localhost' })).toEqual([]);
  });

  it('refuses a remote scanner without the certificate settings, naming what is missing', () => {
    const env = { CLAMD_HOST: 'docredi-scanner.fly.dev', CLAMD_PORT: '3311' };
    expect(missingScannerSettings(env)).toEqual(['CLAMD_TLS_CA', 'CLAMD_TLS_CERT', 'CLAMD_TLS_KEY']);
    expect(() => clamdScannerFromEnv(env)).toThrow(/must be encrypted/);
  });

  it('names CLAMD_HOST first when nothing is set', () => {
    expect(missingScannerSettings({})).toEqual(['CLAMD_HOST']);
  });

  it('reads certificates pasted as PEM, as PEM with \\n escapes, or as base64', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
    expect(readPem(pem)).toBe(pem);
    expect(readPem(pem.replace(/\n/g, '\\n'))).toBe(pem);
    expect(readPem(Buffer.from(pem).toString('base64'))).toBe(pem);
    expect(readPem('not a certificate')).toBeUndefined();
    expect(readPem(undefined)).toBeUndefined();
  });

  it('builds a TLS scanner when everything is set', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
    const env = { CLAMD_HOST: 'docredi-scanner.fly.dev', CLAMD_TLS_CA: pem, CLAMD_TLS_CERT: pem, CLAMD_TLS_KEY: pem };
    expect(missingScannerSettings(env)).toEqual([]);
    expect(clamdScannerFromEnv(env)).toBeInstanceOf(ClamdScanner);
  });
});
