/**
 * page.tsx (/app/me) — "My documents": a worker's own page.
 *
 * A worker who signed in through an invite link sees, for each record
 * they are linked to, the same requirement statuses the office sees, the
 * documents they have uploaded and an upload box, with a summary
 * dashboard of counts at the top (lib/record-summary.ts). Row-level security
 * gives them their own rows only (plus the home they work at, which some
 * rules depend on); they cannot see coworkers or change any record.
 */
import { uploadChoices } from '@engine-src/extraction/candidates';
import { loadCompanySnapshot } from '@/lib/data/compliance';
import { documentMatches, isUploadFilter, parseFilter, statusMatches, summarizeRecord } from '@/lib/record-summary';
import { FilterBar, RecordSummaryCard } from '@/components/app/RecordSummaryCard';
import { getSession } from '@/lib/data/workspace';
import { DOCUMENT_STATUS_LABELS, formatDate, formatMoment, relativeDays } from '@/lib/format';
import { documentSetup } from '@/lib/server/documents';
import { StatusBadge, ToneBadge } from '@/components/app/StatusBadge';
import { UploadForm } from '@/components/app/UploadForm';
import { Card, CardHeader, EmptyState, Notice, PageHeader } from '@/components/app/ui';
import { uploadDocument } from '../actions';

/**
 * MyDocuments — takes the query (?welcome=1 or ?invite=invalid after an
 * invite link; ?show=<filter> after clicking a summary box), returns the page.
 */
export default async function MyDocuments({ searchParams }: { searchParams: Promise<{ welcome?: string; invite?: string; show?: string }> }) {
  const { welcome, invite, show } = await searchParams;
  // The dashboard filter: a status box filters the requirement list; an
  // upload box filters "Your uploads".
  const filter = parseFilter(show);
  const uploadFilter = filter !== null && isUploadFilter(filter);
  const session = await getSession();
  const setup = documentSetup();

  // The company names this worker may read (their own employers).
  const companyIds = [...new Set(session.selfLinks.map((s) => s.company_id))];
  const { data: companies } = companyIds.length
    ? await session.supabase.from('companies').select('id, name').in('id', companyIds)
    : { data: [] as { id: string; name: string }[] };
  const companyName = new Map((companies ?? []).map((c) => [c.id as string, c.name as string]));

  const sections = await Promise.all(
    session.selfLinks.map(async (link) => {
      const snapshot = await loadCompanySnapshot(session, link.company_id);
      const evaluated = snapshot?.evaluated.get(link.subject_id);
      const { data: docs } = await session.supabase
        .from('documents')
        .select('id, status, rejection_reason, created_at, intended_credential_type, credential_id')
        .eq('subject_id', link.subject_id)
        .order('created_at', { ascending: false })
        .limit(20);
      // "What is this for?" choices: only what applies to this person.
      const applicable = (evaluated?.results ?? []).filter((r) => r.status !== 'not_applicable').map((r) => r.requirement_id);
      const kind = snapshot?.subjects.find((s) => s.id === link.subject_id)?.kind;
      const choices = snapshot && kind ? uploadChoices(snapshot.pack, kind, applicable) : [];
      // The worker's own records on file, for the summary at the top.
      const credentials = snapshot?.credentials.filter((c) => c.subject_id === link.subject_id) ?? [];
      const summary = summarizeRecord(evaluated?.results ?? [], credentials, (docs ?? []) as { status: string; credential_id: string | null }[]);
      return { link, evaluated, docs: docs ?? [], choices, summary };
    }),
  );

  return (
    <>
      <PageHeader title="My documents" description="Your own cards, certificates and trainings, and when each one is due." />
      {welcome ? (
        <div className="mb-6">
          <Notice tone="success">You are signed in and linked to your employer. Upload your documents below.</Notice>
        </div>
      ) : null}
      {invite === 'invalid' ? (
        <div className="mb-6">
          <Notice tone="error">That invite link is not valid, was already used, or has expired. Please ask your employer for a new one.</Notice>
        </div>
      ) : null}

      {sections.length === 0 ? (
        <Card>
          <EmptyState title="You are not linked to any records yet" body="Ask your employer to send you an invite link, then open it while signed in." />
        </Card>
      ) : null}

      {sections.map(({ link, evaluated, docs, choices, summary }) => (
        <div key={link.subject_id} className="mb-10 grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-3">
            <RecordSummaryCard summary={summary} basePath="/app/me" active={filter} />
          </div>
          <Card className="lg:col-span-2">
            <div id="requirements" className="scroll-mt-6" />
            <CardHeader title={link.display_name} description={companyName.get(link.company_id)} />
            {filter ? (
              <div className="px-5 pb-3">
                <FilterBar basePath="/app/me" active={filter} />
              </div>
            ) : null}
            {!evaluated || evaluated.results.length === 0 ? (
              <EmptyState title="Nothing is required of you yet" body="Your employer may still be setting up your role." />
            ) : uploadFilter ? (
              <EmptyState title="Your matching uploads are listed under Your uploads" />
            ) : evaluated.results.filter((r) => !filter || statusMatches(r.status, filter)).length === 0 ? (
              <EmptyState title="Nothing here" body='Nothing matches this box. Use "Show all" to see everything.' />
            ) : (
              <ul className="divide-y divide-slate-900/5">
                {evaluated.results.filter((r) => !filter || statusMatches(r.status, filter)).map((r) => (
                  <li key={r.requirement_id} className="flex items-center justify-between gap-4 px-5 py-3">
                    <div className="min-w-0">
                      <p className="font-medium">{r.name}</p>
                      <p className="text-sm text-slate-500">
                        {r.valid_until ? `Good until ${formatDate(r.valid_until)} (${relativeDays(r.days_until_expiry)})` : r.due_on ? `Due ${formatDate(r.due_on)}` : ''}
                      </p>
                    </div>
                    <StatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <div className="space-y-6">
            <Card>
              <CardHeader title="Upload a document" description="Your employer checks it before it counts." />
              <div className="p-5">
                <UploadForm
                  action={uploadDocument}
                  subjectId={link.subject_id}
                  enabled={setup.ready}
                  choices={choices}
                  disabledNote="Uploading is not switched on yet. Please give your documents to your employer for now."
                />
              </div>
            </Card>
            <Card>
              <CardHeader title="Your uploads" />
              {docs.filter((d) => !uploadFilter || documentMatches(d.status as string, filter!)).length === 0 ? (
                <EmptyState title={uploadFilter ? 'Nothing here' : 'No uploads yet'} />
              ) : (
                <ul className="divide-y divide-slate-900/5 text-sm">
                  {docs.filter((d) => !uploadFilter || documentMatches(d.status as string, filter!)).map((d) => (
                    <li key={d.id as string} className="px-5 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span>{formatMoment(d.created_at as string)}</span>
                        <ToneBadge tone={d.status === 'verified' ? 'good' : d.status === 'awaiting_review' ? 'warn' : 'bad'}>{DOCUMENT_STATUS_LABELS[d.status as string] ?? String(d.status)}</ToneBadge>
                      </div>
                      {d.intended_credential_type ? (
                        <p className="mt-1 text-slate-500">For: {choices.find((c) => c.credential_type === d.intended_credential_type)?.name ?? String(d.intended_credential_type)}</p>
                      ) : null}
                      {d.rejection_reason ? <p className="mt-1 text-slate-500">{String(d.rejection_reason)}</p> : null}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      ))}
    </>
  );
}
