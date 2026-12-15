/**
 * access.ts — showing a kept document to a person, for viewing or
 * printing (for example during a licensing inspection), with every view
 * and print logged.
 *
 * HOW A VIEW WORKS
 *   1. The signed-in person clicks "View" or "Print". The app asks
 *      requestDocumentAccess, which checks they may see this document
 *      (a member of the company, or the person the document is about)
 *      and returns a link that works for 5 minutes, for that person and
 *      that one action only.
 *   2. The browser opens the link. openDocument checks the link, writes
 *      the access log entry FIRST (no log, no file), then decrypts the
 *      file and returns it with headers that stop browsers and proxies
 *      from caching a copy.
 *
 * WHY NOT A STORAGE "SIGNED URL"
 *   Files are encrypted with the company's key (encryption.ts), so the
 *   storage provider only holds unreadable data. Our server decrypts on
 *   the way out, which is also what lets us log every single view.
 *
 * The link secret comes from the environment (DOCUMENT_LINK_SECRET).
 */
import { signToken, verifyToken } from '../security/tokens.js';
import { decryptDocument, type KeyProvider } from './encryption.js';
import type { AccessLog, DocumentRecord, DocumentRepository, DocumentStore } from './ports.js';

export type AccessAction = 'view' | 'print' | 'download';

/** A view/print link lasts 5 minutes: enough to open it, too short to be worth stealing. */
export const ACCESS_LINK_SECONDS = 5 * 60;

/**
 * Answers "may this signed-in user see this document?". In production
 * this is a read of the documents row as that user, so row-level security
 * decides (company members, or the subject themself).
 */
export interface AccessChecker {
  userCanSee(userId: string, documentId: string): Promise<boolean>;
}

export interface AccessDeps {
  repo: DocumentRepository;
  store: DocumentStore;
  keys: KeyProvider;
  log: AccessLog;
  checker: AccessChecker;
  /** DOCUMENT_LINK_SECRET from the environment. */
  linkSecret: string;
  now?: () => Date;
}

/** A refused request, with a reason safe to show the person. */
export class AccessDenied extends Error {}

/** What the server sends back to the browser. */
export interface OpenedDocument {
  bytes: Uint8Array;
  headers: Record<string, string>;
}

/**
 * requestDocumentAccess — gives a signed-in user a short-lived link.
 * Takes: the dependencies, the user, the document and the action.
 * Returns: the token for the link (/documents/open/<token>).
 * Throws AccessDenied if they may not see it or the original is gone.
 */
export async function requestDocumentAccess(
  deps: AccessDeps,
  args: { userId: string; documentId: string; action: AccessAction },
): Promise<string> {
  if (!args.userId || !(await deps.checker.userCanSee(args.userId, args.documentId))) {
    throw new AccessDenied('You do not have access to this document.');
  }
  const doc = await deps.repo.getDocument(args.documentId);
  if (!doc || !doc.storage_path) throw new AccessDenied('The original of this document is no longer kept.');
  return signToken({ k: 'document', d: doc.id, u: args.userId, a: args.action }, deps.linkSecret, deps.now?.() ?? new Date(), ACCESS_LINK_SECONDS);
}

/**
 * responseHeaders — headers for serving a document safely.
 *   no-store            no copy left in the browser cache or a proxy
 *   nosniff             the browser must not guess another file type
 *   no-referrer         the link is not leaked to other sites
 *   inline / attachment view or print in the browser, or save a file
 *   frame-ancestors     only our own app may embed it (for the print view)
 */
function responseHeaders(doc: DocumentRecord, action: AccessAction): Record<string, string> {
  const ext = doc.media_type === 'application/pdf' ? 'pdf' : doc.media_type === 'image/png' ? 'png' : 'jpg';
  return {
    'Content-Type': doc.media_type ?? 'application/octet-stream',
    'Content-Disposition': `${action === 'download' ? 'attachment' : 'inline'}; filename="document-${doc.id}.${ext}"`,
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "frame-ancestors 'self'",
  };
}

/**
 * openDocument — checks a link, logs the access, and returns the file.
 * Takes: the dependencies and the token from the link.
 * Throws AccessDenied for a bad, expired or reused-elsewhere link, or if
 * the user lost access since the link was made. The log is written before
 * the file is decrypted, so an unlogged view is impossible.
 */
export async function openDocument(deps: AccessDeps, token: string): Promise<OpenedDocument> {
  const now = deps.now?.() ?? new Date();
  const p = verifyToken(token, deps.linkSecret, now);
  if (!p || p.k !== 'document' || !p.d || !p.u || !['view', 'print', 'download'].includes(p.a ?? '')) {
    throw new AccessDenied('This link is not valid or has expired. Please open the document again from the app.');
  }
  // Check again: access could have been removed in the last 5 minutes.
  if (!(await deps.checker.userCanSee(p.u, p.d))) throw new AccessDenied('You do not have access to this document.');
  const doc = await deps.repo.getDocument(p.d);
  if (!doc || !doc.storage_path) throw new AccessDenied('The original of this document is no longer kept.');

  const action = p.a as AccessAction;
  await deps.log.record({ company_id: doc.company_id, document_id: doc.id, user_id: p.u, action, accessed_at: now });
  const bytes = decryptDocument(await deps.store.get(doc.storage_path), { company_id: doc.company_id, document_id: doc.id }, deps.keys);
  return { bytes, headers: responseHeaders(doc, action) };
}
