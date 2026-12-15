/**
 * client.ts — a Supabase connection for code that runs in the visitor's browser.
 *
 * Used by "client components" (interactive parts of a page). It only ever
 * uses the public publishable key; row-level security in the database
 * decides what that key can see.
 */
import { createBrowserClient } from '@supabase/ssr';
import { getSupabaseEnv } from './config';

/**
 * createClient — takes nothing, returns a browser Supabase client,
 * or null when Supabase is not configured yet.
 */
export function createClient() {
  const env = getSupabaseEnv();
  if (!env) return null;
  return createBrowserClient(env.url, env.key);
}
