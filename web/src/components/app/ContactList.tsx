/**
 * ContactList.tsx — the list of reminder email addresses on the Settings
 * page (company-wide) and on a record's page (that record only).
 *
 * Each address shows where it stands:
 *   Confirmed               reminders go here
 *   Waiting to confirm      we emailed a "please confirm" link; nothing is
 *                           sent until the owner of the address clicks it.
 *                           Owners and admins get a "Send again" button.
 *   Stopped                 the owner of the address asked to stop; the
 *                           company cannot turn it back on
 * Why: the owner's rule of Dec 16, 2026 (ET) that a new outside address
 * must be confirmed before it gets reminders.
 */
import { removeContact, resendConfirmation } from '@/app/app/actions';
import { ActionForm } from './ActionForm';
import { SubmitButton } from './SubmitButton';
import { ToneBadge } from './StatusBadge';

/** One contact row as the pages read it. */
export interface ContactListItem {
  id: string;
  address: string;
  confirmed_at: string | null;
  opted_out_at: string | null;
  is_subject_self?: boolean;
}

/** ContactStatus — takes a contact, returns its small colored label. */
function ContactStatus({ c }: { c: ContactListItem }) {
  if (c.opted_out_at) return <ToneBadge tone="muted">Stopped by recipient</ToneBadge>;
  if (c.confirmed_at) return <ToneBadge tone="good">Confirmed</ToneBadge>;
  return <ToneBadge tone="warn">Waiting to confirm</ToneBadge>;
}

/**
 * ContactList — takes the contacts and whether the viewer may change them,
 * returns the list. Adding a contact stays on each page (its form differs).
 */
export function ContactList({ contacts, editable }: { contacts: ContactListItem[]; editable: boolean }) {
  return (
    <>
      {contacts.map((c) => (
        <div key={c.id} className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              {c.address}
              {c.is_subject_self ? <span className="text-slate-500"> (their own email)</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-3">
              <ContactStatus c={c} />
              {editable ? (
                <form action={removeContact}>
                  <input type="hidden" name="contact_id" value={c.id} />
                  <button className="text-xs text-slate-400 hover:text-rose-600">Remove</button>
                </form>
              ) : null}
            </span>
          </div>
          {editable && !c.confirmed_at && !c.opted_out_at ? (
            <ActionForm action={resendConfirmation} className="text-right">
              <input type="hidden" name="contact_id" value={c.id} />
              <SubmitButton variant="quiet" busy="Sending…">
                Send confirmation again
              </SubmitButton>
            </ActionForm>
          ) : null}
        </div>
      ))}
    </>
  );
}
