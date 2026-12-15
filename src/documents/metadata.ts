/**
 * metadata.ts — removes hidden metadata from photos before we store them.
 *
 * WHY THIS FILE EXISTS
 *   A phone photo of a CPR card can carry far more than the picture: the GPS
 *   location where it was taken (often the person's home), the phone model,
 *   the time, sometimes the owner's name. We do not need any of it, so we
 *   remove it before the file is stored or sent to the AI worker (security
 *   baseline: "metadata removal"; house rule 5: hold less data).
 *
 * HOW
 *   JPEG and PNG files are made of labelled blocks. We copy the blocks that
 *   make up the picture and drop the blocks that hold metadata. No image
 *   library is needed, and the picture itself is untouched.
 *
 * KNOWN LIMITS
 *   - PDFs are passed through unchanged. Their metadata is harder to remove
 *     safely; the original is deleted soon after review anyway. A follow-up
 *     can add PDF cleaning if the owner wants it.
 *   - Dropping JPEG EXIF also drops the "rotate me" flag, so a few phone
 *     photos may show sideways to the reviewer. Claude reads them fine.
 */
import type { AllowedMediaType } from './file-checks.js';

/**
 * stripMetadata — removes metadata from a JPEG or PNG; returns PDFs as-is.
 *
 * Takes: the bytes and their (already checked) type.
 * Returns: new bytes without metadata blocks.
 * Throws: if the image is malformed, so a broken file is refused instead
 * of half-cleaned.
 */
export function stripMetadata(bytes: Uint8Array, mediaType: AllowedMediaType): Uint8Array {
  if (mediaType === 'image/jpeg') return stripJpeg(bytes);
  if (mediaType === 'image/png') return stripPng(bytes);
  return bytes;
}

/**
 * stripJpeg — copies a JPEG, leaving out its metadata segments.
 *
 * A JPEG is a list of segments, each starting with 0xFF and a marker byte.
 * We drop:
 *   APP1  (0xE1) EXIF and XMP: GPS location, camera, date, sometimes names
 *   APP3-APP15 (0xE3-0xEF) other application data, e.g. APP13 = IPTC captions
 *   COM   (0xFE) free-text comments
 * We keep APP0 (JFIF basics) and APP2 (colour profile), which only describe
 * how to draw the picture. Once the "start of scan" (0xDA) arrives, the
 * rest of the file is picture data and is copied unchanged.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array {
  const out: number[] = [0xff, 0xd8]; // start-of-image marker
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) throw new Error('Malformed JPEG: expected a segment marker.');
    const marker = bytes[i + 1]!;
    // Some files pad with extra 0xFF bytes between segments.
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    // Start of scan: copy everything that is left (the picture itself).
    if (marker === 0xda) {
      for (let j = i; j < bytes.length; j++) out.push(bytes[j]!);
      return Uint8Array.from(out);
    }
    // Markers with no length field (restart markers, end of image).
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0xd9) {
      out.push(0xff, marker);
      i += 2;
      continue;
    }
    if (i + 3 >= bytes.length) throw new Error('Malformed JPEG: truncated segment.');
    // The two bytes after the marker give the segment length (including themselves).
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (length < 2 || i + 2 + length > bytes.length) throw new Error('Malformed JPEG: bad segment length.');
    const isMetadata = marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadata) {
      for (let j = i; j < i + 2 + length; j++) out.push(bytes[j]!);
    }
    i += 2 + length;
  }
  throw new Error('Malformed JPEG: no picture data found.');
}

/**
 * The PNG chunk types that hold metadata, not pixels:
 *   tEXt, zTXt, iTXt  text notes (author, description, software...)
 *   eXIf              EXIF data, including GPS
 *   tIME              when the image was last changed
 */
const PNG_METADATA_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

/**
 * stripPng — copies a PNG, leaving out its metadata chunks.
 *
 * A PNG is an 8-byte signature followed by chunks: 4-byte length, 4-letter
 * type, the data, and a 4-byte checksum. We copy whole chunks (checksums
 * included, so nothing needs recalculating) and skip metadata chunks.
 */
function stripPng(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let i = 8;
  let sawEnd = false;
  while (i < bytes.length) {
    if (i + 8 > bytes.length) throw new Error('Malformed PNG: truncated chunk header.');
    const length = ((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) >>> 0;
    const type = String.fromCharCode(bytes[i + 4]!, bytes[i + 5]!, bytes[i + 6]!, bytes[i + 7]!);
    const end = i + 12 + length; // header (8) + data + checksum (4)
    if (end > bytes.length) throw new Error('Malformed PNG: chunk runs past the end of the file.');
    if (!PNG_METADATA_CHUNKS.has(type)) parts.push(bytes.subarray(i, end));
    i = end;
    if (type === 'IEND') {
      sawEnd = true;
      break; // anything after the end chunk is junk (or hidden data): drop it
    }
  }
  if (!sawEnd) throw new Error('Malformed PNG: no end chunk.');
  return Buffer.concat(parts);
}
