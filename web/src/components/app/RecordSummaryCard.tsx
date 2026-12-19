/**
 * RecordSummaryCard.tsx — the small dashboard at the top of a record's
 * page and of "My documents": a progress bar ("12 of 20 requirements are
 * good"), a "Total documents" tile, and one tile per status, plus uploads
 * waiting for review.
 * The numbers come from lib/record-summary.ts.
 */
import { percentGood, type RecordSummary } from '@/lib/record-summary';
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
 * Tile — one number with a label. A zero in a "bad" tile is shown grey, so
 * the eye goes only to tiles that need something.
 */
function Tile({ label, value, tone }: { label: string; value: number; tone: keyof typeof TILE_TONES }) {
  const shown = value === 0 && (tone === 'bad' || tone === 'warn') ? 'muted' : tone;
  return (
    <div className={`rounded-xl px-3 py-2.5 ring-1 ring-inset ${TILE_TONES[shown]}`}>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs font-medium">{label}</p>
    </div>
  );
}

/**
 * RecordSummaryCard — takes the record's summary, returns the dashboard card.
 * Tiles that would always be zero for this record (e.g. "Needs a look") are
 * left out to keep it short.
 */
export function RecordSummaryCard({ summary }: { summary: RecordSummary }) {
  const pct = percentGood(summary);
  const fine = summary.good + summary.notDueYet;
  return (
    <Card>
      <div className="space-y-4 p-5">
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <p className="font-semibold">
              {summary.total === 0 ? 'No requirements apply yet' : `${fine} of ${summary.total} requirements are good`}
            </p>
            <p className="text-sm tabular-nums text-slate-500">{pct}%</p>
          </div>
          {/* Progress bar: the share that needs nothing right now. */}
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <Tile label="Total documents" value={summary.totalDocuments} tone="muted" />
          <Tile label="Good" value={summary.good} tone="good" />
          <Tile label="Not due yet" value={summary.notDueYet} tone="info" />
          <Tile label="Expiring soon" value={summary.expiringSoon} tone="warn" />
          <Tile label="Expired" value={summary.expired} tone="bad" />
          <Tile label="Missing" value={summary.missing} tone="bad" />
          <Tile label="Uploads to review" value={summary.uploadsWaiting} tone="warn" />
        </div>
        <p className="text-xs text-slate-500">
          {summary.recordsOnFile} record{summary.recordsOnFile === 1 ? '' : 's'} on file · {summary.uploadsTotal} upload{summary.uploadsTotal === 1 ? '' : 's'}
          {summary.needsAttention ? ` · ${summary.needsAttention} need a person to look (missing facts or a review)` : ''}
        </p>
      </div>
    </Card>
  );
}
