/**
 * file-checks.ts — the first gate every upload passes: is this really a
 * PDF, JPEG or PNG, is it a sensible size, and does it carry risky content?
 *
 * WHY THIS FILE EXISTS
 *   Security baseline: "Assume every upload is hostile." A file's name and
 *   the type the browser claims can both lie, so we look at the file's own
 *   first bytes (its "magic number") instead. PDFs can also carry scripts or
 *   hidden attachments that run when a person opens them to review, so we
 *   refuse PDFs that contain those features. These checks run BEFORE the
 *   malware scan, so obviously wrong files never reach the scanner or
 *   storage.
 *
 * WHAT IT DOES NOT DO
 *   It is not a virus scanner (that is scanner.ts, using ClamAV). It is a
 *   cheap, fast filter that removes whole classes of risk up front.
 */

/** The only file types we accept: what the AI worker and reviewers need. */
export type AllowedMediaType = 'application/pdf' | 'image/jpeg' | 'image/png';

/** Size limits per type. Claude accepts images up to 5 MB each. */
export interface FileLimits {
  maxPdfBytes: number;
  maxImageBytes: number;
}

export const DEFAULT_FILE_LIMITS: FileLimits = {
  maxPdfBytes: 10 * 1024 * 1024, // 10 MB: plenty for a scanned certificate
  maxImageBytes: 5 * 1024 * 1024, // 5 MB: Claude's per-image limit
};

/** The answer from checkFile: accepted with its real type, or refused with a reason. */
export type FileCheckResult =
  | { ok: true; mediaType: AllowedMediaType }
  | { ok: false; reason: string };

/**
 * detectMediaType — works out the real file type from its first bytes.
 *
 * Takes: the file's bytes. Returns: one of the allowed types, or null.
 * Why: every format starts with a fixed signature. A file called
 * "card.pdf" that does not start with "%PDF-" is not a PDF, whatever its
 * name says.
 */
export function detectMediaType(bytes: Uint8Array): AllowedMediaType | null {
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // "%PDF-"
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  return null;
}

/**
 * PDF features that can run code, open other programs, or hide extra files.
 * A training certificate never needs any of them.
 *   /JavaScript, /JS   scripts that run when the PDF is opened
 *   /Launch            asks the viewer to start another program
 *   /EmbeddedFile(s)   files hidden inside the PDF
 *   /RichMedia         Flash or video content
 *   /XFA               dynamic forms, a common attack route
 *   /Encrypt           encrypted PDFs cannot be checked or read
 */
const RISKY_PDF_NAMES = ['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'XFA', 'Encrypt'];

/**
 * findRiskyPdfFeatures — lists the risky PDF features found in a file.
 *
 * Takes: the PDF's bytes. Returns: the names found (empty = none).
 * Why: PDF names can be disguised with "#xx" codes (for example
 * "/J#61vaScript" means "/JavaScript"), so we decode those first. This
 * is a deliberately strict, simple check; ClamAV does a deeper scan next.
 * Known limit: content inside compressed streams is not unpacked here.
 */
export function findRiskyPdfFeatures(bytes: Uint8Array): string[] {
  // "latin1" maps every byte to one character, so nothing is lost.
  const text = Buffer.from(bytes).toString('latin1');
  // Collect every PDF name (a "/" followed by name characters), decoding #xx.
  const found = new Set<string>();
  for (const match of text.matchAll(/\/([A-Za-z0-9#]+)/g)) {
    const decoded = match[1]!.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    if (RISKY_PDF_NAMES.includes(decoded)) found.add(decoded);
  }
  return [...found].sort();
}

/**
 * checkFile — runs every up-front check on an upload.
 *
 * Takes: the bytes, the type the browser claimed, and size limits.
 * Returns: { ok: true, mediaType } or { ok: false, reason } with a plain
 * reason we can show the person who uploaded it.
 * Why: one function, so the upload route cannot forget a check.
 */
export function checkFile(
  bytes: Uint8Array,
  claimedType: string | null,
  limits: FileLimits = DEFAULT_FILE_LIMITS,
): FileCheckResult {
  if (bytes.length === 0) return { ok: false, reason: 'The file is empty.' };

  const mediaType = detectMediaType(bytes);
  if (!mediaType) {
    return { ok: false, reason: 'Only PDF, JPEG and PNG files are accepted.' };
  }
  // If the browser's claim disagrees with the bytes, something is off
  // (a renamed file, or a deliberate disguise). Refuse rather than guess.
  if (claimedType && claimedType !== mediaType && !(claimedType === 'image/jpg' && mediaType === 'image/jpeg')) {
    return { ok: false, reason: `The file says it is ${claimedType}, but its contents are ${mediaType}.` };
  }

  const max = mediaType === 'application/pdf' ? limits.maxPdfBytes : limits.maxImageBytes;
  if (bytes.length > max) {
    return { ok: false, reason: `The file is too large (limit ${Math.round(max / 1024 / 1024)} MB).` };
  }

  if (mediaType === 'application/pdf') {
    const risky = findRiskyPdfFeatures(bytes);
    if (risky.length > 0) {
      return {
        ok: false,
        reason: `This PDF contains features we do not accept (${risky.join(', ')}). Please upload a plain scan or photo instead.`,
      };
    }
  }
  return { ok: true, mediaType };
}
