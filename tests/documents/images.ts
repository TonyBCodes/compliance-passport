/**
 * images.ts — builds tiny JPEG and PNG files by hand for the tests, with
 * or without metadata, so we can prove the metadata is removed.
 * They are structurally valid (right blocks in the right order), not
 * pictures anyone could view.
 */
import { crc32 } from 'node:zlib';

/** One JPEG segment: 0xFF, marker, 2-byte length (payload + 2), payload. */
function jpegSegment(marker: number, payload: string): Buffer {
  const data = Buffer.from(payload, 'latin1');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(data.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, data]);
}

/**
 * makeJpeg — a JPEG with a JFIF header, optionally an EXIF block holding a
 * fake GPS position and a comment, then "picture data".
 */
export function makeJpeg(withMetadata: boolean): Uint8Array {
  const parts = [Buffer.from([0xff, 0xd8]), jpegSegment(0xe0, 'JFIF\0\x01\x01')];
  if (withMetadata) {
    parts.push(jpegSegment(0xe1, 'Exif\0\0GPS 42.3314 N 83.0458 W'));
    parts.push(jpegSegment(0xfe, 'owner: Jane Example'));
  }
  parts.push(jpegSegment(0xdb, 'QUANT-TABLE'));
  parts.push(Buffer.from([0xff, 0xda]), Buffer.from('PIXELS-PIXELS', 'latin1'), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

/** One PNG chunk: length, type, data, CRC over type + data. */
function pngChunk(type: string, data: string): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data, 'latin1')]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** makePng — a PNG, optionally with text and EXIF chunks and data hidden after the end. */
export function makePng(withMetadata: boolean): Uint8Array {
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', '0123456789abc')];
  if (withMetadata) {
    parts.push(pngChunk('tEXt', 'Author\0Jane Example'));
    parts.push(pngChunk('eXIf', 'GPS 42.3314 N'));
  }
  parts.push(pngChunk('IDAT', 'PIXELS'), pngChunk('IEND', ''));
  if (withMetadata) parts.push(Buffer.from('HIDDEN-AFTER-END', 'latin1'));
  return Buffer.concat(parts);
}

/** contains — true if the bytes include the given text. */
export function contains(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
}
