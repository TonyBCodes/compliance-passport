/**
 * page.tsx (/app/review) — uploads waiting for a person to check them.
 *
 * Nothing uploaded counts toward compliance until an owner or admin opens
 * it here, compares the dates the reader found with the document, and
 * approves or rejects it (security baseline: a person always decides).
 */
import Link from 'next/link';
import { requireMembership } from '@/lib/data/workspace';
import { formatMoment } from '@/lib/format';
import { documentSetup } from '@/lib/server/documents';
import { subjectHref } from '@/lib/sections';
import { Card, CardHeader, EmptyState, Notice, PageHeader } from '@/components/app/ui';

/** ReviewQueue — takes the query (?done=approved|rejected after a decision), returns the list. */
export default async function ReviewQueue({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { done } = await searchParams;
  const { session, membership } = await requireMembership();
  const setup = documentSetup();

  const { data: docs } = await session.supabase
    .from('documents')
    .select('id, subject_id, created_at, subjects(display_name, kind)')
    .eq('company_id', membership.company_id)
    .eq('status', 'awaiting_review')
    .order('created_at', { ascending: true });

  return (
    <>
      <PageHeader title="Review uploads" description="Oldest first. Uploads that wait more than 30 days are deleted and must be sent again." />
      {done ? (
        <div className="mb-6">
          <Notice tone="success">{done === 'approved' ? 'Approved. The record now counts.' : 'Rejected. The file was deleted.'}</Notice>
        </div>
      ) : null}
      {!setup.ready ? (
        <div className="mb-6">
          <Notice tone="info">Uploads are not switched on yet, so there is nothing to review. Settings shows what is left to set up.</Notice>
        </div>
      ) : null}
      <Card>
        <CardHeader title={`${docs?.length ?? 0} waiting`} />
        {!docs || docs.length === 0 ? (
          <EmptyState title="Nothing to review" body="New uploads from staff and admins will appear here." />
        ) : (
          <ul className="divide-y divide-slate-900/5">
            {docs.map((d) => {
              const s = (Array.isArray(d.subjects) ? d.subjects[0] : d.subjects) as { display_name: string; kind: string } | null;
              return (
                <li key={d.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div>
                    <p className="font-medium">
                      {s ? (
                        <Link href={subjectHref(s.kind, d.subject_id as string)} className="hover:text-brand">
                          {s.display_name}
                        </Link>
                      ) : (
                        'Unknown record'
                      )}
                    </p>
                    <p className="text-sm text-slate-500">Uploaded {formatMoment(d.created_at as string)}</p>
                  </div>
                  <Link href={`/app/review/${d.id}`} className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90">
                    Review
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
