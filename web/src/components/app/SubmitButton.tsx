/**
 * SubmitButton.tsx — a form's submit button that shows "Saving…" and
 * stops double clicks while the server works.
 *
 * "use client" because it reads the form's live state in the browser.
 */
'use client';

import { useFormStatus } from 'react-dom';
import { buttonClass } from './ui';

/**
 * SubmitButton — takes the button text, an optional busy text and style,
 * and an optional name and value. With a name, the form sends
 * name=value only when THIS button was pressed, so one form can have two
 * buttons that do different things (e.g. "Email the invite" and "Make a
 * link to copy").
 */
export function SubmitButton({
  children,
  busy = 'Saving…',
  variant = 'primary',
  name,
  value,
}: {
  children: React.ReactNode;
  busy?: string;
  variant?: keyof typeof buttonClass;
  name?: string;
  value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" name={name} value={value} disabled={pending} className={buttonClass[variant]}>
      {pending ? busy : children}
    </button>
  );
}
