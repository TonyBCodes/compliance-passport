/**
 * file-checks-and-metadata.test.ts — the first gates an upload passes:
 * real file type, size, risky PDF features, and metadata removal.
 */
import { describe, expect, it } from 'vitest';
import { checkFile, detectMediaType, findRiskyPdfFeatures } from '../../src/documents/file-checks.js';
import { stripMetadata } from '../../src/documents/metadata.js';
import { SAMPLE } from '../doubles/index.js';
import { contains, makeJpeg, makePng } from './images.js';

describe('file checks', () => {
  it('recognises PDF, JPEG and PNG by their first bytes, not their names', () => {
    expect(detectMediaType(SAMPLE.pdf())).toBe('application/pdf');
    expect(detectMediaType(makeJpeg(false))).toBe('image/jpeg');
    expect(detectMediaType(makePng(false))).toBe('image/png');
    expect(detectMediaType(SAMPLE.exe())).toBeNull();
  });

  it('refuses other file types and empty files', () => {
    expect(checkFile(SAMPLE.exe(), 'application/pdf')).toMatchObject({ ok: false });
    expect(checkFile(new Uint8Array(), null)).toEqual({ ok: false, reason: 'The file is empty.' });
  });

  it('refuses a file whose claimed type disagrees with its contents', () => {
    const result = checkFile(makePng(false), 'application/pdf');
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.reason).toMatch(/says it is application\/pdf/);
  });

  it('accepts "image/jpg", a common misspelling browsers send', () => {
    expect(checkFile(makeJpeg(false), 'image/jpg')).toEqual({ ok: true, mediaType: 'image/jpeg' });
  });

  it('refuses files over the size limit', () => {
    const big = Buffer.concat([Buffer.from(makePng(false)), Buffer.alloc(200)]);
    expect(checkFile(big, 'image/png', { maxPdfBytes: 100, maxImageBytes: 100 })).toMatchObject({ ok: false });
  });

  it('refuses PDFs with scripts, launch actions, attachments or encryption', () => {
    expect(checkFile(SAMPLE.pdf('<< /S /JavaScript /JS (app.alert(1)) >>'), 'application/pdf')).toMatchObject({ ok: false });
    expect(findRiskyPdfFeatures(SAMPLE.pdf('/Launch /EmbeddedFiles /Encrypt'))).toEqual(['EmbeddedFiles', 'Encrypt', 'Launch']);
  });

  it('sees through disguised PDF names like /J#61vaScript', () => {
    expect(findRiskyPdfFeatures(SAMPLE.pdf('<< /S /J#61vaScript >>'))).toEqual(['JavaScript']);
  });

  it('accepts a plain PDF', () => {
    expect(checkFile(SAMPLE.pdf(), 'application/pdf')).toEqual({ ok: true, mediaType: 'application/pdf' });
  });
});

describe('metadata removal', () => {
  it('removes EXIF (GPS) and comments from a JPEG but keeps the picture', () => {
    const before = makeJpeg(true);
    const after = stripMetadata(before, 'image/jpeg');
    expect(contains(before, 'GPS')).toBe(true);
    expect(contains(after, 'GPS')).toBe(false);
    expect(contains(after, 'Jane Example')).toBe(false);
    expect(contains(after, 'JFIF')).toBe(true);
    expect(contains(after, 'QUANT-TABLE')).toBe(true);
    expect(contains(after, 'PIXELS-PIXELS')).toBe(true);
    // A clean JPEG comes out unchanged.
    expect(Buffer.from(stripMetadata(makeJpeg(false), 'image/jpeg'))).toEqual(Buffer.from(makeJpeg(false)));
  });

  it('removes text and EXIF chunks, and anything hidden after the end, from a PNG', () => {
    const after = stripMetadata(makePng(true), 'image/png');
    expect(contains(after, 'Jane Example')).toBe(false);
    expect(contains(after, 'GPS')).toBe(false);
    expect(contains(after, 'HIDDEN-AFTER-END')).toBe(false);
    expect(Buffer.from(after)).toEqual(Buffer.from(makePng(false)));
  });

  it('refuses a damaged image instead of half-cleaning it', () => {
    const broken = makePng(false).subarray(0, 20);
    expect(() => stripMetadata(broken, 'image/png')).toThrow(/Malformed PNG/);
    expect(() => stripMetadata(Uint8Array.from([0xff, 0xd8, 0x00]), 'image/jpeg')).toThrow(/Malformed JPEG/);
  });

  it('passes PDFs through unchanged (a known limit, see metadata.ts)', () => {
    const pdf = SAMPLE.pdf();
    expect(stripMetadata(pdf, 'application/pdf')).toBe(pdf);
  });
});
