/**
 * ActionForm.tsx — a form that sends its fields to a server action and
 * shows the action's answer (an error or a success note) above the fields.
 *
 * Server actions in app/app/actions.ts return { error } or { message };
 * this wraps React's useActionState so every form handles that the same way.
 */
'use client';

import { useActionState } from 'react';
import type { ActionState } from '@/app/app/action-state';
import { Notice } from './ui';

/** ActionForm — takes the server action, optional classes and the form's fields. */
export function ActionForm({
  action,
  className = '',
  children,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  className?: string;
  children: React.ReactNode;
}) {
  const [state, formAction] = useActionState(action, {} as ActionState);
  return (
    <form action={formAction} className={className}>
      {state.error ? (
        <div className="mb-3">
          <Notice tone="error">{state.error}</Notice>
        </div>
      ) : null}
      {state.message ? (
        <div className="mb-3">
          <Notice tone="success">{state.message}</Notice>
        </div>
      ) : null}
      {children}
    </form>
  );
}
