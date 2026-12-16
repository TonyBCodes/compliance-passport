/**
 * page.tsx (/app/review/<id>) — check one upload: see the document next
 * to the dates the reader found, correct anything wrong, then approve or
 * reject.
 *
 * SAFETY NOTES
 *   - The document is shown through a 5-minute link made for this person
 *     only; every view is logged (src/documents/access.ts).
 *   - What the reader found is only a suggestion. The reviewer's values
 *     are checked against the rule pack again on approval.
 *   - If the reader saw text in the document that tried to give
 *     instructions, a warning says so (house rule 7: documents are data).
 */
import { notFound } from 'next/navigation';
import { requestDocumentAccess } from '@engine-src/documents/access';
import { candidatesFor } from '@engine-src/extraction/candidates';
import { companyPack } from '@/lib/data/compliance';
import { canEdit, requireMembership } from '@/lib/data/workspace';
import { formatMoment, humanize } from '@/lib/format';
import { documentServices, documentSetup, toExtraction } from '@/lib/server/documents';
import { ActionForm } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/app/SubmitButton';
import { Card, CardHeader, Field, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { approveDocument, rejectDocument } from '../../actions';

/** ReviewDocument — takes the document id from the address, returns the review page. */
export default async function ReviewDocument({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, membership } = await requireMembership();

  // Read as the person: row-level security returns it only to members.
  const { data: doc } = await session.supabase
    .from('documents')
    .select('id, company_id, subject_id, status, media_type, storage_path, created_at')
    .eq('id', id)
    .eq('company_id', membership.company_id)
    .maybeSingle();
  if (!doc) notFound();
  const { data: subject } = await session.supabase.from('subjects').select('id, kind, display_name').eq('id', doc.subject_id).maybeSingle();
  if (!subject) notFound();
  const { data: extractionRow } = await session.supabase
    .from('document_extractions')
    .select('*')
    .eq('document_id', doc.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const extraction = extractionRow ? toExtraction(extractionRow) : null;
  const fields = extraction?.fields ?? null;

  const chosen = await companyPack(session, membership.company_id);
  if (!chosen) return <Notice tone="warn">Your company has no rule pack turned on yet.</Notice>;
  const candidates = candidatesFor(chosen.pack, subject.kind as string);
  // Sources an upload can be: ones the pack says the person or an issuer holds.
  const sources = chosen.pack.pack.sources.filter((s) => s.held_by !== 'registry');
  const defaultSource = sources.find((s) => s.held_by === 'subject')?.id ?? sources[0]?.id;

  // A short-lived link to see the file (only once uploads are set up).
  let viewUrl: string | null = null;
  if (documentSetup().ready && doc.storage_path) {
    const services = documentServices();
    const token = await requestDocumentAccess(services, { userId: session.userId, documentId: doc.id as string, action: 'view' });
    viewUrl = `/documents/open/${token}`;
  }
  const decidable = doc.status === 'awaiting_review' && canEdit(membership.role);

  return (
    <>
      <PageHeader back={{ href: '/app/review', label: 'Review uploads' }} title={`Upload for ${subject.display_name}`} description={`Uploaded ${formatMoment(doc.created_at as string)}`} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader title="The document" description="Link expires in 5 minutes; reload the page to see it again. Every view is logged." />
          {viewUrl ? (
            doc.media_type === 'application/pdf' ? (
              <iframe src={viewUrl} title="Uploaded document" className="h-[70vh] w-full" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={viewUrl} alt="Uploaded document" className="w-full" />
            )
          ) : (
            <p className="p-5 text-sm text-slate-500">The file cannot be shown right now.</p>
          )}
        </Card>

        <div className="space-y-6">
          {fields?.instructions_detected ? (
            <Notice tone="error">
              The reader found text in this document that tried to give instructions. That text was ignored. Check this document carefully; it may have been
              altered.
            </Notice>
          ) : null}
          {extraction && extraction.outcome !== 'read' ? <Notice tone="info">{extraction.message ?? 'The dates could not be read. Please type them from the document.'}</Notice> : null}
          {fields ? (
            <Notice tone="info">
              The reader&apos;s guess is filled in below (confidence: {fields.confidence}). Check every value against the document.
              {fields.notes ? ` Note from the reader: ${fields.notes}` : ''}
            </Notice>
          ) : null}

          {decidable ? (
            <>
              <Card>
                <CardHeader title="Approve" />
                <ActionForm action={approveDocument} className="grid gap-4 p-5 sm:grid-cols-2">
                  <input type="hidden" name="document_id" value={doc.id} />
                  <div className="sm:col-span-2">
                    <Field label="What it is">
                      <select name="credential_type" defaultValue={fields?.credential_type ?? ''} required className={inputClass}>
                        <option value="" disabled>
                          Choose…
                        </option>
                        {candidates.map((c) => (
                          <option key={c.credential_type} value={c.credential_type}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <Field label="Kind of proof">
                      <select name="source_id" defaultValue={defaultSource} className={inputClass}>
                        {sources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {humanize(s.id)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field label="Issued or completed on">
                    <input type="date" name="issued_on" defaultValue={fields?.issued_on ?? ''} className={inputClass} />
                  </Field>
                  <Field label="Ends on (as printed)">
                    <input type="date" name="expires_on" defaultValue={fields?.expires_on ?? ''} className={inputClass} />
                  </Field>
                  <div className="sm:col-span-2">
                    <Field label="Given by">
                      <input name="issuer_name" maxLength={120} defaultValue={fields?.issuer_name ?? ''} className={inputClass} />
                    </Field>
                  </div>
                  <label className="flex items-start gap-2 text-sm sm:col-span-2">
                    <input type="checkbox" name="sensitive" defaultChecked={fields?.sensitive_numbers_visible ?? false} className="mt-0.5 size-4 rounded border-slate-300" />
                    <span>
                      A Social Security, driver&apos;s license, state ID, bank or card number is visible.
                      <span className="block text-xs text-slate-500">If ticked, the dates are kept but the file itself is deleted.</span>
                    </span>
                  </label>
                  <div className="sm:col-span-2">
                    <Field label="Note (optional)">
                      <input name="note" maxLength={500} className={inputClass} />
                    </Field>
                  </div>
                  <div className="sm:col-span-2">
                    <SubmitButton busy="Approving…">Approve</SubmitButton>
                  </div>
                </ActionForm>
              </Card>
              <Card>
                <CardHeader title="Reject" description="The file is deleted. Say why, so the person knows what to send instead." />
                <ActionForm action={rejectDocument} className="space-y-3 p-5">
                  <input type="hidden" name="document_id" value={doc.id} />
                  <input name="reason" required maxLength={300} placeholder="e.g. Wrong card, or the dates are not readable" className={inputClass} />
                  <SubmitButton variant="danger" busy="Rejecting…">
                    Reject
                  </SubmitButton>
                </ActionForm>
              </Card>
            </>
          ) : (
            <Notice tone="info">This upload is no longer waiting for review, or your role is read-only.</Notice>
          )}
        </div>
      </div>
    </>
  );
}
