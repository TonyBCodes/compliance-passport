/**
 * server.ts — a Supabase connection for code that runs on the server
 * (server components, server actions and route handlers).
 *
 * The visitor's sign-in lives in cookies. This client reads those cookies
 * and, when Supabase refreshes the sign-in, writes new ones back.
 */
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { getSupabaseEnv } from './config';

/**
 * createClient — takes nothing, returns a server Supabase client tied to the
 * current request's cookies, or null when Supabase is not configured yet.
 * It is async because reading cookies in Next.js is async.
 */
export async function createClient() {
  const env = getSupabaseEnv();
  if (!env) return null;
  const cookieStore = await cookies();

  return createServerClient(env.url, env.key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server components are not allowed to set cookies. That is fine:
          // proxy.ts refreshes the sign-in cookies on every request instead.
        }
      },
    },
  });
}
