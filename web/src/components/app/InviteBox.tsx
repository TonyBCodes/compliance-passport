/**
 * InviteBox.tsx — the invite buttons on a staff record. Two ways to invite:
 *   - "Email the invite": we email the one-time link to the person's own
 *     email (shown only when one is saved under Details);
 *   - "Create invite link": the link is shown once with a Copy button, for
 *     the admin to send any way they like. Kept on purpose for staff with
 *     no email, or when a text message is easier.
 * Only a fingerprint of the link is stored, so it cannot be shown again
 * later; making another link is always possible.
 */
'use client';

import { useActionState, useState } from 'react';
import type { ActionState } from '@/app/app/action-state';
import { buttonClass, inputClass, Notice } from './ui';
import { SubmitButton } from './SubmitButton';

/**
 * InviteBox — takes the createInvite action, the record's id, and the
 * person's own email (or null when none is saved). Returns the buttons and
 * the result of the last press.
 */
export function InviteBox({
  action,
  subjectId,
  ownEmail,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  subjectId: string;
  ownEmail: string | null;
}) {
  const [state, formAction] = useActionState(action, {} as ActionState);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
      {/* Emailed: a success message and no link (it went to their inbox). */}
      {state.message && !state.link ? <Notice tone="success">{state.message}</Notice> : null}
      {state.link ? (
        <div className="space-y-2">
          <Notice tone="success">{state.message}</Notice>
          <div className="flex gap-2">
            <input readOnly value={state.link} className={inputClass} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
            <button
              type="button"
              className={buttonClass.quiet}
              onClick={async () => {
                await navigator.clipboard.writeText(state.link!);
                setCopied(true);
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      ) : null}
      {ownEmail ? (
        <form action={formAction}>
          <input type="hidden" name="subject_id" value={subjectId} />
          <input type="hidden" name="deliver" value="email" />
          <SubmitButton busy="Sending…">Email the invite to {ownEmail}</SubmitButton>
        </form>
      ) : (
        <p className="text-xs text-slate-500">Add this person’s email under Details to email the invite to them.</p>
      )}
      <form action={formAction}>
        <input type="hidden" name="subject_id" value={subjectId} />
        <input type="hidden" name="deliver" value="link" />
        <SubmitButton variant="quiet" busy="Making link…">
          {state.link ? 'Make another link' : 'Create invite link to copy'}
        </SubmitButton>
      </form>
    </div>
  );
}
