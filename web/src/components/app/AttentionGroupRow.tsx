/**
 * AttentionGroupRow.tsx — one collapsible line in the Overview's "Needs
 * attention" card: a home or person, with how many of their requirements
 * are missing, expired and so on. Opening the line lists each one.
 * The grouping itself is worked out in lib/attention-groups.ts.
 */
import Link from 'next/link';
import { ChevronRight, Home, User } from 'lucide-react';
import { getBrand } from '@/config/brand';
import { countsText, type AttentionGroup, type GroupResult, type GroupSubject } from '@/lib/attention-groups';
import { formatDate, humanize } from '@/lib/format';
import { sectionByKind, subjectHref } from '@/lib/sections';
import { StatusBadge } from './StatusBadge';

/** The parts of a requirement result this line shows (the engine's RequirementResult has them all). */
interface RowResult extends GroupResult {
  name: string;
  valid_until: string | null;
  due_on: string | null;
}

/**
 * AttentionGroupRow — takes one record's group of "needs attention" items,
 * returns a collapsible line: an icon (home or person), the name ("You"
 * for your own record), what it is (Home, Staff member...), the counts
 * ("6 missing, 1 expired") and the worst status. Clicking the line opens
 * the full list; each item links to the record's page.
 *
 * Uses a plain <details>/<summary>, which opens and closes without any
 * JavaScript (the same as "Add staff member" on the Staff page).
 */
export function AttentionGroupRow({ group }: { group: AttentionGroup<GroupSubject, RowResult> }) {
  const { subject, items, counts, worst, isMine } = group;
  const section = sectionByKind(subject.kind);
  const href = subjectHref(subject.kind, subject.id);
  // Homes (the first section) get a house icon; everything else a person.
  const Icon = section && section === getBrand().app.sections[0] ? Home : User;
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-3 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        {/* The arrow turns to point down while the line is open. */}
        <ChevronRight className="size-4 shrink-0 text-slate-400 transition-transform group-open:rotate-90" />
        <Icon className="size-4 shrink-0 text-brand" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {subject.display_name}
            {isMine ? <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand">You</span> : null}
          </p>
          <p className="truncate text-sm text-slate-500">
            {section?.singular ?? humanize(subject.kind)} · {countsText(counts)}
          </p>
        </div>
        <StatusBadge status={worst} />
      </summary>
      <ul className="divide-y divide-slate-900/5 border-t border-slate-900/5 bg-slate-50/50">
        {items.map(({ result }) => (
          <li key={result.requirement_id}>
            <Link href={href} className="flex items-center justify-between gap-4 py-2.5 pl-14 pr-5 hover:bg-slate-100">
              <span className="min-w-0 truncate text-sm">{result.name}</span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <StatusBadge status={result.status} />
                <span className="text-xs text-slate-500">
                  {result.valid_until ? `Ends ${formatDate(result.valid_until)}` : result.due_on ? `Due ${formatDate(result.due_on)}` : ''}
                </span>
              </span>
            </Link>
          </li>
        ))}
        <li>
          <Link href={href} className="block py-2.5 pl-14 pr-5 text-sm font-medium text-brand hover:underline">
            Open {isMine ? 'your record' : subject.display_name} to upload or record documents
          </Link>
        </li>
      </ul>
    </details>
  );
}
