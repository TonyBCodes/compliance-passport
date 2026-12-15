/**
 * proxy.ts — Next.js runs this before each matching request.
 * (In Next.js 16 this file replaced the older "middleware.ts".)
 *
 * All the real work is in lib/supabase/proxy-session.ts. This file only
 * says which requests to run it for.
 */
import type { NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy-session';

/** proxy — takes the request, returns the (possibly redirected) response. */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Skip static files and images; they never need a sign-in check.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
};
