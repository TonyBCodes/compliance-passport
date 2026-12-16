/**
 * route.ts (/documents/open/<token>) — serves one kept original, for a
 * signed-in person who was just given a 5-minute link to it.
 *
 * openDocument (src/documents/access.ts) checks the link, checks the
 * person still has access, writes the access log FIRST (no log, no file),
 * then decrypts and returns the file with headers that stop caching.
 * We also check that the person opening the link is the one it was made
 * for, so a copied link is useless to anyone else.
 */
import { AccessDenied, openDocument } from '@engine-src/documents/access';
import { verifyToken } from '@engine-src/security/tokens';
import { createClient } from '@/lib/supabase/server';
import { documentServices, documentSetup } from '@/lib/server/documents';

export const dynamic = 'force-dynamic';

/** GET — takes the request and the token, returns the file or a plain refusal. */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!documentSetup().ready) return refuse('Documents are not switched on yet.', 503);

  // The visitor must be signed in, as the person the link was made for.
  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  const services = documentServices();
  const payload = verifyToken(token, services.linkSecret, new Date());
  if (!data?.claims?.sub || !payload || payload.u !== data.claims.sub) {
    return refuse('This link is not valid or has expired. Please open the document again from the app.', 403);
  }

  try {
    const opened = await openDocument(services, token);
    return new Response(Buffer.from(opened.bytes), { status: 200, headers: opened.headers });
  } catch (err) {
    if (err instanceof AccessDenied) return refuse(err.message, 403);
    return refuse('The document could not be opened right now.', 500);
  }
}

/** refuse — takes a message and status code, returns a plain-text answer that is never cached. */
function refuse(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}
