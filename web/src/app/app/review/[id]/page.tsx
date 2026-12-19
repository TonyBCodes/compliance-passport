/**
 * page.tsx (/app/review/<id>) — check one upload: see the document next
 * to the dates the reader found, correct anything wrong, then approve or
 * reject. For an upload that is already approved, the same page lets an
 * owner or admin CHANGE what it counts as (another requirement, or fixed
 * dates) or UNDO the approval (owner ask, Dec 18, 2026 ET).
 *
 * SAFETY NOTES
 *   - The document is shown through a 5-minute link made for this person
 *     only; every view is logged (src/documents/access.ts).
 *   - What the reader found, and the "AI first check" summary, are only
 *     suggestions. The reviewer's values are checked against the rule pack
 *     again on approval, and only a signed-in person can decide.
 *   - If the reader saw text in the document that tried to give
 *     instructions, a warning says so (house rule 7: documents are data).
 */
import { notFound } from 'next/navigation';
import { requestDocumentAccess } from '@engine-src/documents/access';
import { firstCheck } from '@engine-src/documents/first-check';
import { candidatesFor } from '@engine-src/extraction/candidates';
import { todayIn } from '@engine/index';
import { companyPack } from '@/lib/data/compliance';
import { canEdit, requireMembership } from '@/lib/data/workspace';
import { formatDate, formatMoment, humanize } from '@/lib/format';
import { documentServices, documentSetup, toExtraction } from '@/lib/server/documents';
import { ActionForm } from '@/components/app/ActionForm';
import { ToneBadge } from '@/components/app/StatusBadge';
import { SubmitButton } from '@/components/app/SubmitButton';
import { Card, CardHeader, Field, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { approveDocument, changeDocumentApproval, rejectDocument, undoDocumentApproval } from '../../actions';

/** Badge colours for each first-check tone. */
const CHECK_TONE = { good: 'good', warn: 'warn', bad: 'bad', none: 'muted' } as const;

/** Messages shown after an undo or change sends the reviewer back here. */
const DONE_MESSAGES: Record<string, string> = {
  undone: 'Approval undone. The record no longer counts, and the upload is waiting for review again.',
  changed: 'Approval changed. The new record counts; the old one no longer does.',
};

/** ReviewDocument — takes the document id from the address (and ?done= after a change), returns the review page. */
export default async function ReviewDocument({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { id } = await params;
  const { done } = await searchParams;
  const { session, membership } = await requireMembership();

  // Read as the person: row-level security returns it only to members.
  const { data: doc } = await session.supabase
    .from('documents')
    .select('id, company_id, subject_id, status, media_type, storage_path, created_at, credential_id, intended_credential_type, review_note, reviewed_at, original_deleted_at')
    .eq('id', id)
    .eq('company_id', membership.company_id)
    .maybeSingle();
  if (!doc) notFound();
  const { data: subject } = await session.supabase.from('subjects').select('id, kind, display_name, time_zone').eq('id', doc.subject_id).maybeSingle();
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

  // For an approved upload: the record (credential) it counts as now.
  const { data: credential } = doc.credential_id
    ? await session.supabase
        .from('credentials')
        .select('credential_type, issuer_name, issued_on, expires_on, source_id')
        .eq('id', doc.credential_id)
        .maybeSingle()
    : { data: null };

  const chosen = await companyPack(session, membership.company_id);
  if (!chosen) return <Notice tone="warn">Your company has no rule pack turned on yet.</Notice>;
  const candidates = candidatesFor(chosen.pack, subject.kind as string);
  /** nameOf — the pack's plain name for a credential type id. */
  const nameOf = (type: string | null | undefined) => candidates.find((c) => c.credential_type === type)?.name ?? (type ? humanize(type) : '');
  // Sources an upload can be: ones the pack says the person or an issuer holds.
  const sources = chosen.pack.pack.sources.filter((s) => s.held_by !== 'registry');
  const defaultSource = sources.find((s) => s.held_by === 'subject')?.id ?? sources[0]?.id;

  const intended = (doc.intended_credential_type as string | null) ?? null;
  // The AI first check, in the record's own time zone for "today".
  const check = firstCheck({ intended, extraction, candidates, today: todayIn((subject.time_zone as string) || 'America/New_York') });

  // A short-lived link to see the file (only once uploads are set up).
  let viewUrl: string | null = null;
  if (documentSetup().ready && doc.storage_path) {
    const services = documentServices();
    const token = await requestDocumentAccess(services, { userId: session.userId, documentId: doc.id as string, action: 'view' });
    viewUrl = `/documents/open/${token}`;
  }
  const editor = canEdit(membership.role);
  const decidable = doc.status === 'awaiting_review' && editor;
  const changeable = doc.status === 'verified' && editor;

  // What the approve form starts with: the AI's reading, else the
  // uploader's pick. The change form starts with the current record.
  const startType = fields?.credential_type ?? intended ?? '';

  return (
    <>
      <PageHeader back={{ href: '/app/review', label: 'Review uploads' }} title={`Upload for ${subject.display_name}`} description={`Uploaded ${formatMoment(doc.created_at as string)}`} />

      {done && DONE_MESSAGES[done] ? (
        <div className="mb-6">
          <Notice tone="success">{DONE_MESSAGES[done]}</Notice>
        </div>
      ) : null}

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
            <p className="p-5 text-sm text-slate-500">
              {doc.original_deleted_at
                ? 'The original file was deleted (for example because an ID number was visible). The dates that were read are below.'
                : 'The file cannot be shown right now.'}
            </p>
          )}
        </Card>

        <div className="space-y-6">
          {fields?.instructions_detected ? (
            <Notice tone="error">
              The reader found text in this document that tried to give instructions. That text was ignored. Check this document carefully; it may have been
              altered.
            </Notice>
          ) : null}
          {/* The AI first check: one verdict and a few plain findings. */}
          <Card>
            <CardHeader
              title="First check"
              description={intended ? `The uploader said this is for: ${nameOf(intended)}` : 'The uploader did not say what this is for.'}
            />
            <div className="space-y-3 p-5">
              <ToneBadge tone={CHECK_TONE[check.tone]}>{check.label}</ToneBadge>
              <ul className="space-y-1.5 text-sm">
                {check.findings.map((f, i) => (
                  <li key={i} className="flex gap-2">
                    <ToneBadge tone={CHECK_TONE[f.tone]}>{f.tone === 'good' ? 'OK' : f.tone === 'bad' ? 'Problem' : 'Check'}</ToneBadge>
                    <span>{f.text}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-slate-500">This is a suggestion from the AI reader. You decide; nothing counts until a person approves it.</p>
              {fields?.notes ? <p className="text-xs text-slate-500">Note from the reader: {fields.notes}</p> : null}
            </div>
          </Card>

          {doc.status === 'awaiting_review' && doc.review_note && String(doc.review_note).startsWith('Approval undone') ? (
            <Notice tone="warn">{String(doc.review_note)}</Notice>
          ) : null}

          {decidable ? (
            <>
              <Card>
                <CardHeader title="Approve" />
                <ReviewValuesForm
                  action={approveDocument}
                  documentId={doc.id as string}
                  candidates={candidates}
                  sources={sources.map((s) => s.id)}
                  start={{
                    credential_type: startType,
                    source_id: defaultSource ?? '',
                    issued_on: fields?.issued_on ?? '',
                    expires_on: fields?.expires_on ?? '',
                    issuer_name: fields?.issuer_name ?? '',
                    sensitive: fields?.sensitive_numbers_visible ?? false,
                  }}
                  submitLabel="Approve"
                  busyLabel="Approving…"
                />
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
          ) : changeable ? (
            <>
              <Card>
                <CardHeader
                  title="Approved"
                  description={`Counts as ${nameOf(credential?.credential_type as string | undefined) || 'a record'}${doc.reviewed_at ? `, approved ${formatMoment(doc.reviewed_at as string)}` : ''}.`}
                />
                <div className="px-5 pb-5 text-sm text-slate-600">
                  {credential?.issued_on ? `Issued ${formatDate(credential.issued_on as string)}. ` : ''}
                  {credential?.expires_on ? `Ends ${formatDate(credential.expires_on as string)}.` : ''}
                </div>
              </Card>
              <Card>
                <details>
                  <summary className="cursor-pointer px-5 py-4 font-semibold">Change what this counts as</summary>
                  <p className="px-5 text-sm text-slate-500">
                    Move it to another requirement, or fix a date. The old record stops counting and the new one counts straight away.
                  </p>
                  <ReviewValuesForm
                    action={changeDocumentApproval}
                    documentId={doc.id as string}
                    candidates={candidates}
                    sources={sources.map((s) => s.id)}
                    start={{
                      credential_type: (credential?.credential_type as string | undefined) ?? startType,
                      source_id: (credential?.source_id as string | undefined) ?? defaultSource ?? '',
                      issued_on: (credential?.issued_on as string | undefined) ?? '',
                      expires_on: (credential?.expires_on as string | undefined) ?? '',
                      issuer_name: (credential?.issuer_name as string | undefined) ?? '',
                      sensitive: fields?.sensitive_numbers_visible ?? false,
                    }}
                    submitLabel="Save the change"
                    busyLabel="Saving…"
                  />
                </details>
              </Card>
              <Card>
                <CardHeader
                  title="Undo approval"
                  description="The record stops counting and this upload goes back to the review queue, where you can approve it again or reject it."
                />
                <ActionForm action={undoDocumentApproval} className="space-y-3 p-5">
                  <input type="hidden" name="document_id" value={doc.id} />
                  <input name="reason" required maxLength={300} placeholder="e.g. Approved for the wrong person" className={inputClass} />
                  <SubmitButton variant="danger" busy="Undoing…">
                    Undo approval
                  </SubmitButton>
                </ActionForm>
              </Card>
            </>
          ) : (
            <Notice tone="info">This upload is not waiting for review, or your role is read-only.</Notice>
          )}
        </div>
      </div>
    </>
  );
}

/** The starting values for ReviewValuesForm. */
interface StartValues {
  credential_type: string;
  source_id: string;
  issued_on: string;
  expires_on: string;
  issuer_name: string;
  sensitive: boolean;
}

/**
 * ReviewValuesForm — the "what is it, which dates" form used both to
 * approve an upload and to change an approval.
 *
 * Takes: the server action to send it to, the document id, the pack's
 * credential types and sources, the values to start with, and the button
 * words. Returns: the form. One form for both keeps the two in step, so a
 * change is checked exactly like a first approval.
 */
function ReviewValuesForm({
  action,
  documentId,
  candidates,
  sources,
  start,
  submitLabel,
  busyLabel,
}: {
  action: typeof approveDocument;
  documentId: string;
  candidates: { credential_type: string; name: string }[];
  sources: string[];
  start: StartValues;
  submitLabel: string;
  busyLabel: string;
}) {
  return (
    <ActionForm action={action} className="grid gap-4 p-5 sm:grid-cols-2">
      <input type="hidden" name="document_id" value={documentId} />
      <div className="sm:col-span-2">
        <Field label="What it is">
          <select name="credential_type" defaultValue={start.credential_type} required className={inputClass}>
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
          <select name="source_id" defaultValue={start.source_id} className={inputClass}>
            {sources.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Issued or completed on">
        <input type="date" name="issued_on" defaultValue={start.issued_on} className={inputClass} />
      </Field>
      <Field label="Ends on (as printed)">
        <input type="date" name="expires_on" defaultValue={start.expires_on} className={inputClass} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Given by">
          <input name="issuer_name" maxLength={120} defaultValue={start.issuer_name} className={inputClass} />
        </Field>
      </div>
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="sensitive" defaultChecked={start.sensitive} className="mt-0.5 size-4 rounded border-slate-300" />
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
        <SubmitButton busy={busyLabel}>{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
