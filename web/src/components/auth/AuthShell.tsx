/**
 * AuthShell.tsx — the shared look of the sign-up and log-in pages.
 *
 * Left half: the form (passed in as children). Right half (wide screens
 * only): a calm gradient panel that reminds people what they get.
 * If Supabase is not connected yet, a yellow notice appears above the form.
 */
import { ShieldCheck } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { getBrand } from '@/config/brand';
import { getSupabaseEnv } from '@/lib/supabase/config';

/**
 * AuthShell — takes a title, a subtitle and the form, returns the full page.
 */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle: React.ReactNode; children: React.ReactNode }) {
  const brand = getBrand();
  const connected = getSupabaseEnv() !== null;
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <Logo />
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
          <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-2 text-slate-600">{subtitle}</p>
          {!connected && (
            <p role="status" className="mt-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
              Preview mode: sign-in is not connected to a live account yet.
            </p>
          )}
          <div className="mt-8">{children}</div>
        </div>
      </div>

      <aside className="relative hidden overflow-hidden bg-ink lg:block">
        <div className="absolute -left-20 top-10 size-[480px] rounded-full bg-brand/50 blur-[110px]" aria-hidden />
        <div className="absolute -bottom-20 right-0 size-[420px] rounded-full bg-brand-2/40 blur-[110px]" aria-hidden />
        <div className="relative flex h-full flex-col justify-end p-14 text-white">
          <ShieldCheck className="size-10 text-teal-300" />
          <p className="mt-6 max-w-md text-3xl font-semibold leading-tight tracking-tight">{brand.headline.replaceAll('*', '')}</p>
          <p className="mt-4 max-w-md text-slate-300">{brand.tagline}.</p>
        </div>
      </aside>
    </div>
  );
}
