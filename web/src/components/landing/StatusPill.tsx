/**
 * StatusPill.tsx — a small colored label showing a credential's status.
 *
 * The status names match the engine's statuses (met, upcoming,
 * expiring_soon, expired) so the landing page and the real app speak the
 * same language.
 */
import type { PreviewItem } from '@/config/brand';

/** Colors and words for each status. */
const STYLES: Record<PreviewItem['status'], { label: string; cls: string; dot: string }> = {
  met: { label: 'Good', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', dot: 'bg-emerald-500' },
  upcoming: { label: 'Upcoming', cls: 'bg-sky-50 text-sky-700 ring-sky-600/20', dot: 'bg-sky-500' },
  expiring_soon: { label: 'Expiring soon', cls: 'bg-amber-50 text-amber-800 ring-amber-600/25', dot: 'bg-amber-500' },
  expired: { label: 'Expired', cls: 'bg-rose-50 text-rose-700 ring-rose-600/20', dot: 'bg-rose-500' },
};

/** StatusPill — takes a status, returns the colored pill. */
export function StatusPill({ status }: { status: PreviewItem['status'] }) {
  const s = STYLES[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${s.cls}`}>
      <span className={`size-1.5 rounded-full ${s.dot}`} aria-hidden />
      {s.label}
    </span>
  );
}
