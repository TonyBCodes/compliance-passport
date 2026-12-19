/**
 * RecordSummaryCard.tsx — the small dashboard at the top of a record's
 * page and of "My documents": a progress bar ("12 of 20 requirements are
 * good") and one tile per count: Uploaded documents, Good, Not due yet,
 * Expiring soon, Expired, Missing and Uploads to review. The numbers come
 * from lib/record-summary.ts.
 *
 * CLICKING A TILE FILTERS THE PAGE (owner's ask, Dec 18, 2026 ~10:19 PM ET)
 *   Each tile is a link that adds ?show=<filter> to the page's address;
 *   the page then shows only those items. The active tile is outlined, and
 *   a "Showing only: … · Show all" bar (FilterBar below) clears the filter.
 *   Clicking the active tile again also shows everything. Using the
 *   address (not hidden browser state) means a filtered view can be
 *   bookmarked, and it works without any JavaScript.
 */
import Link from 'next/link';
import { X } from 'lucide-react';
import { FILTER_LABELS, percentGood, type RecordSummary, type SummaryFilter } from '@/lib/record-summary';
import { Card } from './ui';

/** Tile colours, matching the status badges (good, warn, bad, info, muted). */
const TILE_TONES = {
  good: 'bg-emerald-50 text-emerald-800 ring-emerald-600/15',
  info: 'bg-sky-50 text-sky-800 ring-sky-600/15',
  warn: 'bg-amber-50 text-amber-900 ring-amber-600/20',
  bad: 'bg-rose-50 text-rose-800 ring-rose-600/15',
  muted: 'bg-slate-50 text-slate-700 ring-slate-500/10',
} as const;

/**
 * filterHref — takes the page's own address and a filter (or null),
 * returns the address that shows only that filter (or everything).
 * The #requirements part scrolls to the list the filter changes.
 */
export function filterHref(basePath: string, filter: SummaryFilter | null): string {
  return filter ? `${basePath}?show=${filter}#requirements` : `${basePath}#requirements`;
}

/**
 * Tile — one number with a label, as a link that filters the page.
 * A zero in a "bad" or "warn" tile is shown grey, so the eye goes only to
 * tiles that need something. The active tile gets a dark outline.
 */
function Tile({
  label,
  value,
  tone,
  href,
  active,
}: {
  label: string;
  value: number;
  tone: keyof typeof TILE_TONES;
  href: string;
  active: boolean;
}) {
  const shown = value === 0 && (tone === 'bad' || tone === 'warn') ? 'muted' : tone;
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? 'true' : undefined}
      title={active ? 'Showing only these. Click again, or "Show all", to see everything.' : `Show only: ${label}`}
      className={`block rounded-xl px-3 py-2.5 ring-inset transition hover:brightness-95 ${TILE_TONES[shown]} ${active ? 'ring-2 ring-slate-900' : 'ring-1'}`}
    >
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs font-medium">{label}</p>
    </Link>
  );
}

/**
 * RecordSummaryCard — takes the record's summary, the page's own address
 * (for the filter links) and the filter now in use (or null). Returns the
 * dashboard card.
 */
export function RecordSummaryCard({ summary, basePath, active }: { summary: RecordSummary; basePath: string; active: SummaryFilter | null }) {
  const pct = percentGood(summary);
  const fine = summary.good + summary.notDueYet;
  /** tile — a Tile for one filter, with its link and active state filled in. */
  const tile = (filter: SummaryFilter, value: number, tone: keyof typeof TILE_TONES) => (
    <Tile label={FILTER_LABELS[filter]} value={value} tone={tone} href={filterHref(basePath, active === filter ? null : filter)} active={active === filter} />
  );
  return (
    <Card>
      <div className="space-y-4 p-5">
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <p className="font-semibold">{summary.total === 0 ? 'No requirements apply yet' : `${fine} of ${summary.total} requirements are good`}</p>
            <p className="text-sm tabular-nums text-slate-500">{pct}%</p>
          </div>
          {/* Progress bar: the share that needs nothing right now. */}
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {tile('uploads', summary.uploadsTotal, 'muted')}
          {tile('good', summary.good, 'good')}
          {tile('not_due', summary.notDueYet, 'info')}
          {tile('expiring', summary.expiringSoon, 'warn')}
          {tile('expired', summary.expired, 'bad')}
          {tile('missing', summary.missing, 'bad')}
          {tile('review', summary.uploadsWaiting, 'warn')}
        </div>
        <p className="text-xs text-slate-500">
          Click a box to show only those items. {summary.recordsOnFile} record{summary.recordsOnFile === 1 ? '' : 's'} on file
          {summary.needsAttention ? ` · ${summary.needsAttention} need a person to look (missing facts or a review)` : ''}
        </p>
      </div>
    </Card>
  );
}

/**
 * FilterBar — the "Showing only: Expired · Show all" line above a filtered
 * list. Takes the page's address and the active filter; shows nothing when
 * no filter is in use.
 */
export function FilterBar({ basePath, active }: { basePath: string; active: SummaryFilter | null }) {
  if (!active) return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-900/10 bg-slate-50 px-4 py-2 text-sm">
      <span>
        Showing only: <span className="font-semibold">{FILTER_LABELS[active]}</span>
      </span>
      <Link href={filterHref(basePath, null)} scroll={false} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
        <X className="size-4" aria-hidden />
        Show all
      </Link>
    </div>
  );
}
