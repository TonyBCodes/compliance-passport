/**
 * InviteBox.tsx — the "Invite to sign in" button on a staff record. After
 * the server makes the link, it is shown once with a Copy button (only a
 * fingerprint is stored, so it cannot be shown again later).
 */
'use client';

import { useActionState, useState } from 'react';
import type { ActionState } from '@/app/app/action-state';
import { buttonClass, inputClass, Notice } from './ui';
import { SubmitButton } from './SubmitButton';

/** InviteBox — takes the createInvite action and the record's id. */
export function InviteBox({ action, subjectId }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; subjectId: string }) {
  const [state, formAction] = useActionState(action, {} as ActionState);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      {state.error ? <Notice tone="error">{state.error}</Notice> : null}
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
      <form action={formAction}>
        <input type="hidden" name="subject_id" value={subjectId} />
        <SubmitButton variant="quiet" busy="Making link…">
          {state.link ? 'Make another link' : 'Create invite link'}
        </SubmitButton>
      </form>
    </div>
  );
}
