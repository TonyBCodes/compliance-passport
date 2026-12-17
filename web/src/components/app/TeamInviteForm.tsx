/**
 * TeamInviteForm.tsx — the "Invite someone" form on the Team card in
 * Settings (owners only). The owner types the person's email, picks admin
 * or viewer, and presses one of two buttons:
 *   - "Email the invite": we email the one-time link to that address;
 *   - "Make a link to copy": the link is shown once with a Copy button,
 *     to send any way they like (text, chat). The owner asked to keep this
 *     option alongside email, as for staff invites.
 * Either way the link only works for someone who logs in with that same
 * email address (the database checks it), so a forwarded link is useless.
 */
'use client';

import { useActionState, useState } from 'react';
import type { ActionState } from '@/app/app/action-state';
import { buttonClass, Field, inputClass, Notice } from './ui';
import { SubmitButton } from './SubmitButton';

/**
 * TeamInviteForm — takes the createTeamInvite server action and the two
 * role descriptions to show under the role picker. Returns the form and
 * the result of the last press (a message, an error, or a link to copy).
 */
export function TeamInviteForm({
  action,
  roleHints,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  roleHints: { admin: string; viewer: string };
}) {
  const [state, formAction] = useActionState(action, {} as ActionState);
  const [copied, setCopied] = useState(false);
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');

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

      <form action={formAction} className="space-y-3" onSubmit={() => setCopied(false)}>
        <Field label="Their email" hint="They must log in or sign up with this address to join.">
          <input type="email" name="email" required maxLength={254} placeholder="office@example.com" className={inputClass} />
        </Field>
        <Field label="What they can do" hint={roleHints[role]}>
          <select name="role" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'viewer')} className={inputClass}>
            <option value="viewer">Viewer (read only)</option>
            <option value="admin">Admin (can add and change)</option>
          </select>
        </Field>
        <div className="flex flex-wrap gap-2">
          {/* Which button was pressed is sent as "deliver". */}
          <SubmitButton name="deliver" value="email" busy="Sending…">
            Email the invite
          </SubmitButton>
          <SubmitButton name="deliver" value="link" variant="quiet" busy="Making link…">
            Make a link to copy
          </SubmitButton>
        </div>
      </form>
    </div>
  );
}
