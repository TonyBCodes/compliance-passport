/**
 * SubmitButton.tsx — a form's submit button that shows "Saving…" and
 * stops double clicks while the server works.
 *
 * "use client" because it reads the form's live state in the browser.
 */
'use client';

import { useFormStatus } from 'react-dom';
import { buttonClass } from './ui';

/** SubmitButton — takes the button text, an optional busy text and style. */
export function SubmitButton({
  children,
  busy = 'Saving…',
  variant = 'primary',
}: {
  children: React.ReactNode;
  busy?: string;
  variant?: keyof typeof buttonClass;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={buttonClass[variant]}>
      {pending ? busy : children}
    </button>
  );
}
