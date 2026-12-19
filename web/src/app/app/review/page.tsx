/**
 * page.tsx (/app/review) — uploads waiting for a person to check them.
 *
 * Nothing uploaded counts toward compliance until an owner or admin opens
 * it here, compares the dates the reader found with the document, and
 * approves or rejects it (security baseline: a person always decides).
 */
import Link from 'next/link';
import { firstCheck } from '@engine-src/documents/first-check';
import { candidatesFor } from '@engine-src/extraction/candidates';
import { todayIn } from '@engine/index';
import { companyPack } from '@/lib/data/compliance';
import { requireMembership } from '@/lib/data/workspace';
import { formatMoment } from '@/lib/format';
import { documentSetup, toExtraction } from '@/lib/server/documents';
import { ToneBadge } from '@/components/app/StatusBadge';
import { subjectHref } from '@/lib/sections';
import { Card, CardHeader, EmptyState, Notice, PageHeader } from '@/components/app/ui';

/** ReviewQueue — takes the query (?done=approved|rejected after a decision), returns the list. */
export default async function ReviewQueue({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const { done } = await searchParams;
  const { session, membership } = await requireMembership();
  const setup = documentSetup();

  const { data: docs } = await session.supabase
    .from('documents')
    .select('id, subject_id, created_at, intended_credential_type, subjects(display_name, kind, time_zone)')
    .eq('company_id', membership.company_id)
    .eq('status', 'awaiting_review')
    .order('created_at', { ascending: true });

  // The AI first check for each upload, so the list shows at a glance which
  // ones look right and which need a closer look. Newest reading per upload.
  const ids = (docs ?? []).map((d) => d.id as string);
  const { data: extractionRows } = ids.length
    ? await session.supabase.from('document_extractions').select('*').in('document_id', ids).order('created_at', { ascending: true })
    : { data: [] };
  const latest = new Map((extractionRows ?? []).map((row) => [row.document_id as string, toExtraction(row)]));
  const chosen = await companyPack(session, membership.company_id);

  // Recently approved uploads, so a mistake can be fixed straight away
  // (change what it counts as, or undo the approval).
  const { data: approved } = await session.supabase
    .from('documents')
    .select('id, subject_id, reviewed_at, subjects(display_name)')
    .eq('company_id', membership.company_id)
    .eq('status', 'verified')
    .order('reviewed_at', { ascending: false })
    .limit(10);

  return (
    <>
      <PageHeader title="Review uploads" description="Oldest first. Uploads that wait more than 30 days are deleted and must be sent again." />
      {done ? (
        <div className="mb-6">
          <Notice tone="success">
            {done === 'approved' ? 'Approved. The record now counts. Made a mistake? Use "Change or undo" under Recently approved below.' : 'Rejected. The file was deleted.'}
          </Notice>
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
              const s = (Array.isArray(d.subjects) ? d.subjects[0] : d.subjects) as { display_name: string; kind: string; time_zone: string } | null;
              const candidates = chosen && s ? candidatesFor(chosen.pack, s.kind) : [];
              const intended = (d.intended_credential_type as string | null) ?? null;
              const check = firstCheck({
                intended,
                extraction: latest.get(d.id as string) ?? null,
                candidates,
                today: todayIn(s?.time_zone || 'America/New_York'),
              });
              const tone = { good: 'good', warn: 'warn', bad: 'bad', none: 'muted' } as const;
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
                    <p className="text-sm text-slate-500">
                      Uploaded {formatMoment(d.created_at as string)}
                      {intended ? ` · for ${candidates.find((c) => c.credential_type === intended)?.name ?? intended}` : ''}
                    </p>
                  </div>
                  <ToneBadge tone={tone[check.tone]}>{check.label}</ToneBadge>
                  <Link href={`/app/review/${d.id}`} className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90">
                    Review
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {(approved ?? []).length > 0 ? (
        <div className="mt-6">
          <Card>
            <CardHeader title="Recently approved" description="Approved by mistake, or for the wrong requirement? Open it to change or undo the approval." />
            <ul className="divide-y divide-slate-900/5">
              {(approved ?? []).map((d) => {
                const s = (Array.isArray(d.subjects) ? d.subjects[0] : d.subjects) as { display_name: string } | null;
                return (
                  <li key={d.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                    <div>
                      <p className="font-medium">{s?.display_name ?? 'Unknown record'}</p>
                      <p className="text-slate-500">{d.reviewed_at ? `Approved ${formatMoment(d.reviewed_at as string)}` : 'Approved'}</p>
                    </div>
                    <Link href={`/app/review/${d.id}`} className="font-medium text-brand hover:underline">
                      Change or undo
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>
      ) : null}
    </>
  );
}
