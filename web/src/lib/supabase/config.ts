/**
 * config.ts — reads the two public Supabase settings from the environment.
 *
 * Why: the site must still build and show the landing page before a live
 * Supabase project is connected. So instead of crashing when the settings
 * are missing, we report "not configured" and the sign-in pages show a
 * friendly notice.
 */

/**
 * getSupabaseEnv — takes nothing, returns { url, key } or null.
 * Returns null when either setting is missing, meaning "auth is not set up yet".
 */
export function getSupabaseEnv(): { url: string; key: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  return { url, key };
}
