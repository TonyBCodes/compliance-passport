/**
 * UploadForm.tsx — choose a photo or PDF of a card or certificate and send
 * it to the server's upload pipeline (app/app/actions.ts, uploadDocument).
 *
 * WHY PHOTOS ARE SHRUNK HERE FIRST
 *   Phone photos are often 4 to 12 MB, and our host refuses uploads over
 *   about 4.5 MB. A certificate is perfectly readable at 2,000 pixels, so
 *   big photos are redrawn smaller (as JPEG) in the browser before
 *   sending. Redrawing also drops the photo's hidden data (like GPS); the
 *   server strips it again anyway, because it never trusts the browser.
 *   PDFs are sent as they are and must be under 4 MB.
 */
'use client';

import { useActionState, useRef, useState, useTransition } from 'react';
import { UploadCloud } from 'lucide-react';
import type { ActionState } from '@/app/app/action-state';
import { buttonClass, Notice } from './ui';

/** Longest side, in pixels, that photos are shrunk to. */
const MAX_SIDE = 2000;
/** Largest file we send (the host's limit is ~4.5 MB). */
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * shrinkImage — takes a photo file, returns a JPEG no larger than MAX_SIDE
 * on its longest side. Small images come back unchanged.
 */
async function shrinkImage(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= MAX_BYTES / 2) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) return file;
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

/**
 * UploadForm — takes the upload action, the record id, whether uploads are
 * switched on, and the note to show while they are not.
 */
export function UploadForm({
  action,
  subjectId,
  enabled,
  disabledNote,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  subjectId: string;
  enabled: boolean;
  disabledNote: string;
}) {
  const [state, formAction] = useActionState(action, {} as ActionState);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  /** Runs when the person submits: shrink if needed, check size, send. */
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLocalError(null);
    const original = input.current?.files?.[0];
    if (!original) return setLocalError('Please choose a file.');
    let file = original;
    try {
      if (original.type === 'image/jpeg' || original.type === 'image/png' || original.type === 'image/heic') file = await shrinkImage(original);
    } catch {
      // If the browser cannot redraw it, send the original and let the server decide.
    }
    if (file.size > MAX_BYTES) return setLocalError('That file is over 4 MB. Please use a smaller PDF or a photo.');
    const form = new FormData();
    form.set('subject_id', subjectId);
    form.set('file', file);
    startTransition(() => formAction(form));
  }

  if (!enabled) {
    return <Notice tone="info">{disabledNote}</Notice>;
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {localError ? <Notice tone="error">{localError}</Notice> : null}
      {state.error && !pending ? <Notice tone="error">{state.error}</Notice> : null}
      {state.message && !pending ? <Notice tone="success">{state.message}</Notice> : null}
      <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600 hover:border-brand/50">
        <UploadCloud className="size-6 text-brand" />
        <span>Choose a photo or PDF of the card or certificate</span>
        <input ref={input} type="file" name="file" accept="application/pdf,image/jpeg,image/png" className="text-xs" />
      </label>
      <button type="submit" disabled={pending} className={buttonClass.primary}>
        {pending ? 'Uploading and reading…' : 'Upload'}
      </button>
      <p className="text-xs text-slate-500">Please cover any Social Security, driver&apos;s license or account numbers before uploading.</p>
    </form>
  );
}
