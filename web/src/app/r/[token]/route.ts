/**
 * route.ts (/r/<token>) — where the "Open" link in a reminder email lands.
 *
 * The token (made by src/reminders/links.ts) says which company, record
 * and requirement the reminder was about, and is signed so it cannot be
 * edited. It does NOT sign anyone in:
 *   - signed out  -> the log-in page, coming back here afterwards;
 *   - signed in   -> the record's page, but only if the person's own
 *                    access (row-level security) lets them see it. A staff
 *                    member opening a reminder about their own card goes to
 *                    "My documents". Anyone else goes to the dashboard.
 * So a forwarded or leaked link shows nothing to someone without access.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { verifyLink } from '@engine-src/reminders/links';
import { ACTIVE_COMPANY_COOKIE } from '@/lib/data/workspace';
import { subjectHref } from '@/lib/sections';
import { linkSettings } from '@/lib/server/reminders';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/** GET — takes the request and the token, returns a redirect. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const go = (path: string) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = '';
    const response = NextResponse.redirect(url);
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  };

  const settings = linkSettings();
  const target = settings ? verifyLink(token, settings.secret, new Date()) : null;
  if (!target) return go('/app');

  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  const userId = data?.claims?.sub;
  if (!supabase || !userId) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = `?next=${encodeURIComponent(`/r/${token}`)}`;
    return NextResponse.redirect(url);
  }

  // Read as the signed-in person: row-level security decides what they see.
  const { data: subject } = await supabase
    .from('subjects')
    .select('id, kind, company_id, account_user_id')
    .eq('id', target.subject_id)
    .eq('company_id', target.company_id)
    .maybeSingle();
  if (!subject) return go('/app');
  if (subject.account_user_id === userId) return go('/app/me');

  const { data: member } = await supabase
    .from('company_members')
    .select('company_id')
    .eq('company_id', subject.company_id)
    .eq('user_id', userId)
    .maybeSingle();
  if (!member) return go('/app');

  // Switch the dashboard to the reminder's company (for people in several).
  const response = go(subjectHref(subject.kind, subject.id));
  response.cookies.set(ACTIVE_COMPANY_COOKIE, subject.company_id, { httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
  return response;
}
