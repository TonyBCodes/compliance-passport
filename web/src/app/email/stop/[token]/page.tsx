/**
 * page.tsx (/email/stop/<token>) — where "Stop these emails" in a reminder
 * lands. Asks once ("Stop reminder emails from <company>?") with a button;
 * opening the page changes nothing (see ../../actions.ts for why).
 * Mail apps' own "Unsubscribe" button uses ./one-click instead.
 */
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { loadContactForLink, maskAddress } from '@/lib/server/reminders';
import { stopEmails } from '../../actions';

export const metadata: Metadata = { title: 'Stop reminder emails', robots: { index: false } };
export const dynamic = 'force-dynamic';

/** StopPage — takes the token from the address, returns the page. */
export default async function StopPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const contact = await loadContactForLink('contact_stop', token);

  if (!contact) {
    return (
      <AuthShell title="This link has expired" subtitle="Use the stop link in your most recent reminder email, or ask the company to remove your address.">
        <p className="text-sm text-slate-500">Nothing has been changed.</p>
      </AuthShell>
    );
  }
  if (contact.opted_out_at) {
    return (
      <AuthShell title="Reminders are off" subtitle={`${contact.company_name} will not send reminders to ${maskAddress(contact.address)}.`}>
        <p className="text-sm text-slate-500">Nothing more to do.</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Stop reminder emails?"
      subtitle={`${contact.company_name} sends compliance reminders to ${maskAddress(contact.address)}. If you stop them, the company cannot turn them back on for this address.`}
    >
      <form action={stopEmails}>
        <input type="hidden" name="token" value={token} />
        <button type="submit" className="w-full rounded-xl bg-brand px-4 py-2.5 font-medium text-white hover:opacity-90">
          Stop these emails
        </button>
      </form>
    </AuthShell>
  );
}
