/**
 * StatusBadge.tsx — a small colored label for one engine status
 * ("Good", "Expiring soon", "Missing"...). Words and colors come from
 * STATUS_INFO in lib/format.ts, so every page says the same thing.
 */
import { STATUS_INFO, type Status } from '@/lib/format';

/** Tailwind classes for each tone. */
const TONES = {
  good: { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', dot: 'bg-emerald-500' },
  info: { cls: 'bg-sky-50 text-sky-700 ring-sky-600/20', dot: 'bg-sky-500' },
  warn: { cls: 'bg-amber-50 text-amber-800 ring-amber-600/25', dot: 'bg-amber-500' },
  bad: { cls: 'bg-rose-50 text-rose-700 ring-rose-600/20', dot: 'bg-rose-500' },
  muted: { cls: 'bg-slate-100 text-slate-600 ring-slate-500/15', dot: 'bg-slate-400' },
} as const;

/** StatusBadge — takes a status (and optional custom words), returns the pill. */
export function StatusBadge({ status, label }: { status: Status; label?: string }) {
  const info = STATUS_INFO[status];
  const tone = TONES[info.tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${tone.cls}`}>
      <span className={`size-1.5 rounded-full ${tone.dot}`} aria-hidden />
      {label ?? info.label}
    </span>
  );
}

/** ToneBadge — the same pill for things that are not engine statuses (e.g. document states). */
export function ToneBadge({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  const t = TONES[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${t.cls}`}>
      <span className={`size-1.5 rounded-full ${t.dot}`} aria-hidden />
      {children}
    </span>
  );
}
