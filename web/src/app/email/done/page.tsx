/**
 * page.tsx (/email/done?result=...) — the plain "done" page after someone
 * confirms, declines or stops reminder emails. Shows only a fixed message
 * chosen from the list below; nothing from the address bar is printed.
 */
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';

export const metadata: Metadata = { title: 'Reminder emails', robots: { index: false } };

/** The message for each outcome. */
const RESULTS: Record<string, { title: string; body: string }> = {
  confirmed: { title: 'Thank you, you are all set', body: 'Reminder emails will come to this address. Every email has a link to stop them.' },
  declined: { title: 'Got it', body: 'We will not send reminders to this address for that company.' },
  stopped: { title: 'Reminder emails stopped', body: 'You will not get more reminder emails from that company at this address.' },
  invalid: { title: 'This link is no longer valid', body: 'Nothing has been changed. Use the link in your most recent email.' },
};

/** DonePage — takes the address-bar values, returns the result page. */
export default async function DonePage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  const { result } = await searchParams;
  const shown = RESULTS[result ?? ''] ?? RESULTS.invalid!;
  return (
    <AuthShell title={shown.title} subtitle={shown.body}>
      <p className="text-sm text-slate-500">You can close this page.</p>
    </AuthShell>
  );
}
