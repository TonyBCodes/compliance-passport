/**
 * route.ts (/email/stop/<token>/one-click) — the address in each reminder's
 * "List-Unsubscribe" header. Gmail, Yahoo, Apple Mail and others show their
 * own "Unsubscribe" button and, when it is pressed, send a POST here with
 * the body "List-Unsubscribe=One-Click" (the RFC 8058 standard). The large
 * mail providers expect this on regular automated email.
 *
 * A POST stops the emails at once (no page to click through: that is what
 * "one-click" means). Link scanners only use GET, so a GET just shows the
 * normal stop page with its button.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { serverClient } from '@/lib/server/documents';
import { loadContactForLink } from '@/lib/server/reminders';

export const dynamic = 'force-dynamic';

/** POST — takes the request and the token, stops the emails, returns 200 (or 400 for a bad link). */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const contact = await loadContactForLink('contact_stop', token);
  if (!contact) return new Response('This link is not valid.', { status: 400 });
  const { error } = await serverClient().rpc('stop_contact_emails', { p_contact_id: contact.id, p_reason: 'stopped' });
  if (error) return new Response('Please try again later.', { status: 500 });
  return new Response('Reminder emails stopped.', { status: 200 });
}

/** GET — takes the request and the token, sends the visitor to the stop page. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = request.nextUrl.clone();
  url.pathname = `/email/stop/${token}`;
  return NextResponse.redirect(url);
}
