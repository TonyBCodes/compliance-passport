/**
 * page.tsx (/email/confirm/<token>) — where the "Confirm or decline" link
 * in a confirmation email lands. Shows which company wants to send
 * reminders to which (partly hidden) address, with two buttons:
 * "Yes, send me reminders" and "No, this is not me". Opening the page
 * changes nothing (see ../../actions.ts for why).
 */
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { loadContactForLink, maskAddress } from '@/lib/server/reminders';
import { confirmAddress, declineAddress } from '../../actions';

export const metadata: Metadata = { title: 'Confirm reminder emails', robots: { index: false } };
export const dynamic = 'force-dynamic';

/** ConfirmPage — takes the token from the address, returns the page. */
export default async function ConfirmPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const contact = await loadContactForLink('contact_confirm', token);

  if (!contact) {
    return (
      <AuthShell title="This link has expired" subtitle="Confirmation links work for 7 days. Ask the company to send a new one if you want their reminders.">
        <p className="text-sm text-slate-500">Nothing has been changed.</p>
      </AuthShell>
    );
  }
  if (contact.opted_out_at) {
    return (
      <AuthShell title="Reminders are off" subtitle={`You already asked ${contact.company_name} not to send reminders here.`}>
        <p className="text-sm text-slate-500">Nothing has been changed.</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={contact.confirmed_at ? 'Already confirmed' : 'Confirm reminder emails'}
      subtitle={`${contact.company_name} would like to send compliance reminder emails to ${maskAddress(contact.address)}.`}
    >
      <div className="flex flex-col gap-3">
        {contact.confirmed_at ? null : (
          <form action={confirmAddress}>
            <input type="hidden" name="token" value={token} />
            <button type="submit" className="w-full rounded-xl bg-brand px-4 py-2.5 font-medium text-white hover:opacity-90">
              Yes, send me reminders
            </button>
          </form>
        )}
        <form action={declineAddress}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className="w-full rounded-xl px-4 py-2.5 font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
            {contact.confirmed_at ? 'Stop these reminders' : 'No, this is not me'}
          </button>
        </form>
        <p className="text-xs text-slate-500">We never ask for passwords or codes by email.</p>
      </div>
    </AuthShell>
  );
}
