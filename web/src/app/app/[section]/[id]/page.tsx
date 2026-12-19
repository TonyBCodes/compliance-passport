/**
 * page.tsx (/app/staff/<id>, /app/homes/<id>, ...) — one record's page.
 *
 * WHAT IT SHOWS
 *   - a summary dashboard: counts by status, records on file, uploads
 *     waiting (owner's ask, Dec 18, 2026 ET; lib/record-summary.ts);
 *   - every requirement that applies, as ONE collapsible row with its
 *     status flag (owner's ask, Dec 18, 2026 ET). Opening a row shows the
 *     engine's plain-English reasons, that requirement's records on file
 *     and uploads (each shown once; lib/requirement-items.ts sorts them),
 *     and its actions: review, change or undo, upload for this, record
 *     from your own files;
 *   - "Other records and uploads" for anything tied to no requirement;
 *   - one upload block, where the requirement is chosen;
 *   - details (name, attributes such as roles, links such as homes);
 *   - dates (hire date and other events the rule pack measures from);
 *   - for staff: their own email (under Details), an invite to sign in
 *     (emailed to them, or a link to copy), and reminder emails;
 *   - for places: who is linked to it (e.g. staff working at a home).
 * Owners and admins can change things; viewers only read.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { candidatesFor, uploadChoices } from '@engine-src/extraction/candidates';
import { ChevronRight } from 'lucide-react';
import { loadCompanySnapshot, type CredentialRow } from '@/lib/data/compliance';
import { groupByRequirement } from '@/lib/requirement-items';
import { documentMatches, isUploadFilter, parseFilter, statusMatches, summarizeRecord } from '@/lib/record-summary';
import { FilterBar, RecordSummaryCard } from '@/components/app/RecordSummaryCard';
import { canEdit, requireMembership } from '@/lib/data/workspace';
import { DOCUMENT_STATUS_LABELS, formatDate, formatMoment, friendlyReason, humanize, relativeDays, worstStatus } from '@/lib/format';
import { documentSetup } from '@/lib/server/documents';
import { sectionByKind, sectionByPath, subjectHref } from '@/lib/sections';
import { getBrand } from '@/config/brand';
import { ActionForm } from '@/components/app/ActionForm';
import { AttributeInputs } from '@/components/app/AttributeInputs';
import { attributeLabel, valueLabel } from '@/lib/pack-forms';
import { InviteBox } from '@/components/app/InviteBox';
import { ContactList } from '@/components/app/ContactList';
import { StatusBadge, ToneBadge } from '@/components/app/StatusBadge';
import { SubmitButton } from '@/components/app/SubmitButton';
import { UploadForm } from '@/components/app/UploadForm';
import { buttonClass, Card, CardHeader, EmptyState, Field, inputClass, Notice, PageHeader } from '@/components/app/ui';
import {
  addContact,
  addEvent,
  createInvite,
  cancelInvite,
  deleteEvent,
  recordCredential,
  setArchived,
  unlinkLogin,
  updateSubject,
  uploadDocument,
} from '../../actions';

/** Words for the four verification levels (same as the engine's VERIFICATION_LEVELS). */
const LEVELS: Record<number, string> = { 1: 'Self-reported', 2: 'Document on file', 3: 'Reviewed by a person', 4: 'Confirmed with the source' };

/** One upload (documents row) as this page reads it. */
interface DocRow {
  id: string;
  status: string;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  credential_id: string | null;
  original_deleted_at: string | null;
  intended_credential_type: string | null;
}

/** SubjectPage — takes the section and record id from the address (and ?for= from an "Upload for this" link), returns the record's page. */
export default async function SubjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string; id: string }>;
  searchParams: Promise<{ for?: string; show?: string }>;
}) {
  const { section: sectionPath, id } = await params;
  // ?for=<requirement id>: set by "Upload a document for this".
  // ?show=<filter>: set by clicking a box in the summary dashboard.
  const { for: forRequirement, show } = await searchParams;
  const filter = parseFilter(show);
  const section = sectionByPath(sectionPath);
  if (!section) notFound();

  const { session, membership } = await requireMembership();
  const snapshot = await loadCompanySnapshot(session, membership.company_id);
  if (!snapshot) return <Notice tone="warn">Your company has no rule pack turned on yet.</Notice>;
  const subject = snapshot.subjects.find((s) => s.id === id && s.kind === section.kind);
  if (!subject) notFound();

  const pack = snapshot.pack.pack;
  const kindDef = pack.subject_kinds[subject.kind];
  const editable = canEdit(membership.role) && !subject.archived_at;
  const evaluated = snapshot.evaluated.get(subject.id);
  const results = evaluated?.results ?? [];
  const byId = new Map(snapshot.subjects.map((s) => [s.id, s]));
  const candidates = candidatesFor(snapshot.pack, subject.kind);
  // "What is this for?" choices in the upload box: only what applies here.
  const choices = uploadChoices(
    snapshot.pack,
    subject.kind,
    results.filter((r) => r.status !== 'not_applicable').map((r) => r.requirement_id),
  );
  const typeName = new Map(candidates.map((c) => [c.credential_type, c.name]));
  const operatorSources = pack.sources.filter((s) => s.held_by === 'operator');
  // Credential types that can be recorded from the operator's own files:
  // those some requirement accepts from an operator-held source (the rule
  // pack decides; e.g. a CPR card must be uploaded, a fire drill log need not).
  const operatorIds = new Set(operatorSources.map((s) => s.id));
  const recordable = candidates.filter((c) =>
    pack.requirements.some(
      (r) =>
        ((r.credential_type ?? r.id) === c.credential_type || r.also_satisfied_by.includes(c.credential_type)) &&
        r.evidence.sources.some((src) => operatorIds.has(src)),
    ),
  );
  const events = snapshot.events.filter((e) => e.subject_id === subject.id);
  const eventTypes = Object.entries(pack.events).filter(([, d]) => d.subject_kind === subject.kind);
  const credentials = snapshot.credentials.filter((c) => c.subject_id === subject.id);
  // For each record on file, the last day the RULES count it for (the
  // engine's valid_until on a requirement that record satisfies). This can
  // differ from the end date typed on the record: e.g. a quarterly drill
  // counts only to the end of its quarter, whatever end date was typed.
  // Showing the typed date alone made an expired drill look current.
  const countsUntil = new Map<string, string | null>();
  for (const r of results) {
    // Only results where the record was actually counted (met, ending soon
    // or expired); a record still waiting for review has no end date yet.
    const counted = r.status === 'met' || r.status === 'expiring_soon' || r.status === 'expired';
    if (r.credential_id && counted && !countsUntil.has(r.credential_id)) {
      countsUntil.set(r.credential_id, r.valid_until);
    }
  }
  const outgoing = Object.entries(pack.link_types).filter(([, d]) => d.from === subject.kind);
  const reqById = new Map(pack.requirements.map((r) => [r.id, r]));
  const recordableTypes = new Set(recordable.map((c) => c.credential_type));
  const incoming = Object.entries(pack.link_types).filter(([, d]) => d.to === subject.kind);
  const isInviteKind = subject.kind === getBrand().app.inviteKind;
  const setup = documentSetup();

  // Documents, invites and reminder contacts for this record (row-level security applies).
  const [docs, invites, contacts] = await Promise.all([
    session.supabase
      .from('documents')
      .select('id, status, rejection_reason, created_at, reviewed_at, credential_id, original_deleted_at, intended_credential_type')
      .eq('subject_id', subject.id)
      .order('created_at', { ascending: false })
      .limit(30),
    isInviteKind
      ? session.supabase.from('subject_invites').select('id, created_at, expires_at, claimed_at').eq('subject_id', subject.id).order('created_at', { ascending: false }).limit(5)
      : Promise.resolve({ data: [] as { id: string; created_at: string; expires_at: string; claimed_at: string | null }[] }),
    session.supabase.from('notification_contacts').select('id, address, channel, is_subject_self, confirmed_at, opted_out_at').eq('subject_id', subject.id),
  ]);
  // The person's own email (staff records), if one is saved. It is also one
  // of the record's reminder emails, so they hear about their own renewals.
  const ownEmail = ((contacts.data ?? []).find((c) => c.is_subject_self)?.address as string | undefined) ?? null;

  // Put each record on file and each upload under the requirement it
  // belongs to (lib/requirement-items.ts), so each shows up in one place.
  const docRows = (docs.data ?? []) as DocRow[];
  const grouped = groupByRequirement(
    results.map((r) => r.requirement_id),
    pack.requirements,
    credentials,
    docRows,
  );
  // "Upload a document for this" opens the row and pre-picks its type.
  const openFor = forRequirement && reqById.has(forRequirement) ? forRequirement : null;
  const forReq = openFor ? reqById.get(openFor) : undefined;
  const uploadDefault = forReq ? (forReq.credential_type ?? forReq.id) : '';

  // The dashboard filter (owner's ask, Dec 18, 2026 ~10:19 PM ET). A status
  // box keeps only requirements with that status; an upload box keeps only
  // requirements that have matching uploads, opens them, and lists just
  // those uploads (and the records they created).
  const basePath = subjectHref(subject.kind, subject.id);
  /** filteredItems — takes a row's records and uploads, returns what the active upload filter keeps. */
  const filteredItems = (items: { credentials: CredentialRow[]; documents: DocRow[] }) => {
    if (!filter || !isUploadFilter(filter)) return items;
    const documents = items.documents.filter((d) => documentMatches(d.status, filter));
    const linked = new Set(documents.map((d) => d.credential_id));
    return { credentials: items.credentials.filter((c) => linked.has(c.id)), documents };
  };
  const visibleResults = results.filter((r) => {
    if (!filter) return true;
    if (!isUploadFilter(filter)) return statusMatches(r.status, filter);
    return filteredItems(grouped.byRequirement.get(r.requirement_id) ?? { credentials: [], documents: [] }).documents.length > 0;
  });
  const otherItems = filteredItems(grouped.other);
  // Under an upload box ("Uploaded documents" or "Uploads to review") the
  // page shows ONE plain list of the uploads themselves instead of the
  // requirement rows (owner's report, Dec 18, 2026 ~10:29 PM ET: the rows
  // folded an approved upload into its record line, so no list of
  // uploads appeared). That list already includes uploads tied to no
  // requirement, so the "Other" card is hidden then.
  const uploadView = filter !== null && isUploadFilter(filter);
  const uploadList = uploadView ? docRows.filter((d) => documentMatches(d.status, filter)) : [];
  const showOther = !filter && (otherItems.credentials.length > 0 || otherItems.documents.length > 0);

  const worst = worstStatus(results.map((r) => r.status));

  return (
    <>
      <PageHeader
        back={{ href: `/app/${section.path}`, label: section.label }}
        title={subject.display_name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {subject.archived_at ? <ToneBadge tone="muted">Archived {formatMoment(subject.archived_at)}</ToneBadge> : <StatusBadge status={worst === 'not_applicable' ? 'met' : worst} label={results.length === 0 ? 'Nothing due' : undefined} />}
            <span className="text-sm text-slate-500">
              {section.singular} · checked against {pack.pack.name} {pack.pack.version} as of {formatDate(evaluated?.report.as_of)}
            </span>
          </span>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left: the summary dashboard, one collapsible row per requirement, then the upload block */}
        <div className="space-y-6 lg:col-span-2">
          <RecordSummaryCard summary={summarizeRecord(results, credentials, docRows)} basePath={basePath} active={filter} />
          <div id="requirements" className="scroll-mt-6">
          <Card>
            {uploadView ? (
              <CardHeader title={filter === 'review' ? 'Uploads to review' : 'Uploaded documents'} description="Every upload for this record, newest first, with what it is for and where it stands." />
            ) : (
              <CardHeader title="Requirements" description="Each row shows where a requirement stands. Open a row to see its records and uploads, and what you can do." />
            )}
            {filter ? (
              <div className="px-5 pb-3">
                <FilterBar basePath={basePath} active={filter} />
              </div>
            ) : null}
            {uploadView ? (
              <div className="px-5 pb-5 text-sm">
                <UploadedDocsList documents={uploadList} credentials={credentials} editable={editable} typeName={typeName} />
              </div>
            ) : results.length === 0 ? (
              <EmptyState title="No requirements apply" body={subject.kind === getBrand().app.inviteKind ? 'Tick this person’s roles under Details, so the right rules apply.' : undefined} />
            ) : visibleResults.length === 0 ? (
              <EmptyState title={showOther ? 'None under a requirement' : 'Nothing here'} body={showOther ? 'See "Other records and uploads" below.' : 'Nothing matches this box. Use "Show all" to see everything.'} />
            ) : (
              <ul className="divide-y divide-slate-900/5">
                {visibleResults.map((r) => {
                  const items = filteredItems(grouped.byRequirement.get(r.requirement_id) ?? { credentials: [], documents: [] });
                  const req = reqById.get(r.requirement_id);
                  const ownType = req ? (req.credential_type ?? req.id) : r.requirement_id;
                  // Sources of the operator's own that THIS requirement accepts.
                  const ownSources = req ? operatorSources.filter((src) => req.evidence.sources.includes(src.id)) : [];
                  const canUploadFor = choices.some((c) => c.credential_type === ownType);
                  const waiting = items.documents.filter((d) => d.status === 'awaiting_review' || d.status === 'awaiting_extraction').length;
                  return (
                    <li key={r.requirement_id}>
                      <details className="group" open={openFor === r.requirement_id}>
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-3 hover:bg-slate-50">
                          <div className="flex min-w-0 items-center gap-2">
                            <ChevronRight className="size-4 shrink-0 text-slate-400 transition-transform group-open:rotate-90" aria-hidden />
                            <div className="min-w-0">
                              <p className="font-medium">{r.name}</p>
                              <p className="text-sm text-slate-500">
                                {r.valid_until
                                  ? `Good until ${formatDate(r.valid_until)} (${relativeDays(r.days_until_expiry)})`
                                  : r.due_on
                                    ? `Due ${formatDate(r.due_on)}`
                                    : r.status === 'met'
                                      ? 'No end date'
                                      : 'Open for details'}
                                {r.verification_level ? ` · ${LEVELS[r.verification_level]}` : ''}
                                {waiting ? ` · ${waiting} upload${waiting === 1 ? '' : 's'} waiting for review` : ''}
                              </p>
                            </div>
                          </div>
                          <StatusBadge status={r.status} />
                        </summary>

                        <div className="space-y-4 px-5 pb-4 pl-11 text-sm">
                          {/* Why it has this status (the engine's reasons). */}
                          <div className="rounded-xl bg-slate-50 p-3 text-slate-700">
                            <ul className="list-disc space-y-1 pl-5">
                              {r.reasons.map((reason, i) => (
                                <li key={i}>{friendlyReason(reason)}</li>
                              ))}
                            </ul>
                            {r.warnings.length ? (
                              <ul className="mt-2 list-disc space-y-1 pl-5 text-amber-800">
                                {r.warnings.map((w, i) => (
                                  <li key={i}>{w}</li>
                                ))}
                              </ul>
                            ) : null}
                          </div>

                          {/* Its records and uploads. */}
                          <RecordList credentials={items.credentials} documents={items.documents} editable={editable} typeName={typeName} countsUntil={countsUntil} />

                          {/* What you can do here. */}
                          {editable ? (
                            <div className="flex flex-wrap items-center gap-4">
                              {setup.ready && canUploadFor ? (
                                <Link href={`?for=${encodeURIComponent(r.requirement_id)}#upload`} scroll={false} className="font-medium text-brand hover:underline">
                                  Upload a document for this
                                </Link>
                              ) : null}
                            </div>
                          ) : null}
                          {editable && ownSources.length > 0 && recordableTypes.has(ownType) ? (
                            <details className="rounded-xl border border-slate-900/10">
                              <summary className="cursor-pointer list-none px-4 py-2.5 font-semibold text-brand">+ Record from your own files</summary>
                              <RecordOwnFilesForm subjectId={subject.id} credentialType={ownType} sources={ownSources} />
                            </details>
                          ) : null}
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          </div>

          {showOther ? (
            <Card>
              <CardHeader title="Other records and uploads" description="Not tied to any requirement above, e.g. an upload sent without saying what it is for." />
              <div className="p-5 text-sm">
                <RecordList credentials={otherItems.credentials} documents={otherItems.documents} editable={editable} typeName={typeName} countsUntil={countsUntil} />
              </div>
            </Card>
          ) : null}

          {editable ? (
            <div id="upload" className="scroll-mt-6">
              <Card>
                <CardHeader title="Upload a document" description="Choose which requirement it is for. It counts only after an owner or admin approves it." />
                <div className="p-5">
                  <UploadForm
                    action={uploadDocument}
                    subjectId={subject.id}
                    enabled={setup.ready}
                    choices={choices}
                    defaultChoice={uploadDefault}
                    disabledNote="Uploads switch on once secure storage and virus scanning are set up. Until then, record trainings from your own files."
                  />
                </div>
              </Card>
            </div>
          ) : null}
        </div>

        {/* Right: details, dates, links, access */}
        <div className="space-y-6">
          {incoming.map(([linkType, def]) => {
            const linked = snapshot.links.filter((l) => l.link_type === linkType && l.to_subject_id === subject.id).map((l) => byId.get(l.from_subject_id)).filter((s) => s && !s.archived_at);
            const fromSection = sectionByKind(def.from);
            return (
              <Card key={linkType}>
                <CardHeader title={`${fromSection?.label ?? humanize(def.from)} (${humanize(linkType).toLowerCase()})`} description={def.description} />
                {linked.length === 0 ? (
                  <EmptyState title="Nobody linked yet" />
                ) : (
                  <ul className="divide-y divide-slate-900/5">
                    {linked.map((s) => {
                      const st = worstStatus((snapshot.evaluated.get(s!.id)?.results ?? []).map((r) => r.status));
                      return (
                        <li key={s!.id}>
                          <Link href={subjectHref(s!.kind, s!.id)} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-slate-50">
                            <span className="font-medium">{s!.display_name}</span>
                            <StatusBadge status={st === 'not_applicable' ? 'met' : st} />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            );
          })}

          <Card>
            <CardHeader title="Details" />
            {editable && kindDef ? (
              <ActionForm action={updateSubject} className="space-y-4 p-5">
                <input type="hidden" name="subject_id" value={subject.id} />
                <Field label="Name">
                  <input name="display_name" required maxLength={80} defaultValue={subject.display_name} className={inputClass} />
                </Field>
                {isInviteKind ? (
                  <Field label="Email (optional)" hint="Their own email. Their sign-in invite and reminders about their own renewals go here.">
                    <input type="email" name="own_email" maxLength={254} defaultValue={ownEmail ?? ''} placeholder="name@example.com" className={inputClass} />
                  </Field>
                ) : null}
                <AttributeInputs defs={kindDef.attributes} values={subject.attributes} />
                {outgoing.map(([linkType, def]) => {
                  const current = new Set(snapshot.links.filter((l) => l.from_subject_id === subject.id && l.link_type === linkType).map((l) => l.to_subject_id));
                  const targets = snapshot.subjects.filter((t) => t.kind === def.to && (!t.archived_at || current.has(t.id)));
                  return (
                    <fieldset key={linkType}>
                      <input type="hidden" name={`linkset:${linkType}`} value="1" />
                      <legend className="text-sm font-medium text-slate-700">
                        {humanize(linkType)}
                        {/* The pack can say every record must link to at least one (e.g. staff work at a home). */}
                        {def.required ? <span className="ml-1 font-normal text-rose-600">(pick at least one)</span> : null}
                      </legend>
                      {targets.length === 0 ? <p className="text-sm text-slate-500">Nothing to link to yet.</p> : null}
                      <div className="mt-1.5 space-y-1.5">
                        {targets.map((t) => (
                          <label key={t.id} className="flex items-center gap-2 text-sm">
                            <input type="checkbox" name={`link:${linkType}`} value={t.id} defaultChecked={current.has(t.id)} className="size-4 rounded border-slate-300 text-brand" />
                            {t.display_name}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
                <SubmitButton>Save details</SubmitButton>
              </ActionForm>
            ) : (
              <div className="space-y-1 p-5 text-sm text-slate-600">
                {isInviteKind ? (
                  <p>
                    <span className="font-medium text-slate-700">Email:</span> {ownEmail ?? '—'}
                  </p>
                ) : null}
                {/* Labels come from the pack when it gives one (e.g. "ZIP code").
                    Typed text (an address, a phone number) is shown exactly as typed. */}
                {Object.entries(subject.attributes).map(([k, v]) => (
                  <p key={k}>
                    <span className="font-medium text-slate-700">{attributeLabel(k, kindDef?.attributes[k])}:</span>{' '}
                    {Array.isArray(v) ? v.map((x) => valueLabel(String(x))).join(', ') || '—' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : kindDef?.attributes[k]?.type === 'choice' ? valueLabel(String(v)) : String(v)}
                  </p>
                ))}
              </div>
            )}
          </Card>

          {eventTypes.length > 0 ? (
            <Card>
              <CardHeader title="Dates" description="Due dates are measured from these." />
              {events.length === 0 ? (
                <EmptyState title="No dates yet" />
              ) : (
                <ul className="divide-y divide-slate-900/5">
                  {events.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                      <span>
                        <span className="font-medium">{humanize(e.event_type)}</span> · {formatDate(e.occurred_on)}
                      </span>
                      {editable ? (
                        <form action={deleteEvent}>
                          <input type="hidden" name="event_id" value={e.id} />
                          <button className="text-xs text-slate-400 hover:text-rose-600">Remove</button>
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {editable ? (
                <ActionForm action={addEvent} className="space-y-3 border-t border-slate-900/5 p-5">
                  <input type="hidden" name="subject_id" value={subject.id} />
                  <select name="event_type" className={inputClass} aria-label="Which date">
                    {eventTypes.map(([t, d]) => (
                      <option key={t} value={t} title={d.description}>
                        {humanize(t)}
                      </option>
                    ))}
                  </select>
                  <input type="date" name="occurred_on" required className={inputClass} aria-label="Date" />
                  <SubmitButton variant="quiet">Add date</SubmitButton>
                </ActionForm>
              ) : null}
            </Card>
          ) : null}

          {isInviteKind ? (
            <Card>
              <CardHeader title="Sign-in for this person" description="Lets them see their own statuses and upload their own documents. They cannot see anyone else." />
              <div className="space-y-4 p-5 text-sm">
                {subject.account_user_id ? (
                  <Notice tone="success">
                    {subject.account_user_id === session.userId
                      ? 'This record is linked to your own login.'
                      : 'This person has signed in and is linked to this record.'}
                    {/* Undo a link made by mistake (e.g. an invite opened while
                        someone else was logged in), or when a person leaves. */}
                    {editable ? (
                      <form action={unlinkLogin} className="mt-2">
                        <input type="hidden" name="subject_id" value={subject.id} />
                        <button className="text-sm font-medium underline">Unlink this login</button>
                      </form>
                    ) : null}
                  </Notice>
                ) : null}
                {(invites.data ?? []).length > 0 ? (
                  <ul className="space-y-1.5 text-slate-600">
                    {(invites.data ?? []).map((inv) => (
                      <li key={inv.id} className="flex items-center justify-between gap-2">
                        <span>
                          Link made {formatMoment(inv.created_at)} ·{' '}
                          {inv.claimed_at ? `used ${formatMoment(inv.claimed_at)}` : new Date(inv.expires_at) < new Date() ? 'expired' : 'not used yet'}
                        </span>
                        {!inv.claimed_at && editable ? (
                          <form action={cancelInvite}>
                            <input type="hidden" name="invite_id" value={inv.id} />
                            <button className="text-xs text-slate-400 hover:text-rose-600">Cancel</button>
                          </form>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {editable && !subject.account_user_id ? <InviteBox action={createInvite} subjectId={subject.id} ownEmail={ownEmail} /> : null}
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Reminder emails" description="Who hears about this record’s renewals. Company-wide contacts are in Settings." />
            <div className="space-y-3 p-5 text-sm">
              <ContactList contacts={contacts.data ?? []} editable={editable} />
              {editable ? (
                <ActionForm action={addContact} className="flex gap-2">
                  <input type="hidden" name="subject_id" value={subject.id} />
                  <input type="email" name="email" required placeholder="name@example.com" className={inputClass} aria-label="Email" />
                  <SubmitButton variant="quiet">Add</SubmitButton>
                </ActionForm>
              ) : null}
              <p className="text-xs text-slate-500">One email a day lists what is due. Their own email is confirmed at once; any other address must confirm first (we email it a link).</p>
            </div>
          </Card>

          {canEdit(membership.role) ? (
            // ActionForm (not a plain form) so a refusal shows, e.g. when a
            // restored home's address now belongs to another current home.
            <ActionForm action={setArchived}>
              <input type="hidden" name="subject_id" value={subject.id} />
              <input type="hidden" name="archive" value={subject.archived_at ? '0' : '1'} />
              <button className={subject.archived_at ? buttonClass.quiet : buttonClass.danger}>{subject.archived_at ? 'Restore this record' : `Archive this ${section.singular.toLowerCase()}`}</button>
              {!subject.archived_at ? <p className="mt-2 text-xs text-slate-500">Archived records keep their history for inspections. Record a last-day date first for staff who left.</p> : null}
            </ActionForm>
          ) : null}
        </div>
      </div>
    </>
  );
}

/**
 * RecordList — the records on file and uploads for one requirement (or
 * for "Other records and uploads").
 *
 * Takes: the credentials and uploads to show, whether the person may make
 * changes, the plain names of credential types, and the date the rules
 * count each record until. Returns: one list. An upload that created a
 * record is shown on that record's line (with "Change or undo"), so the
 * same document never appears twice; other uploads (waiting, rejected...)
 * get their own lines.
 */
function RecordList({
  credentials,
  documents,
  editable,
  typeName,
  countsUntil,
}: {
  credentials: CredentialRow[];
  documents: DocRow[];
  editable: boolean;
  typeName: Map<string, string>;
  countsUntil: Map<string, string | null>;
}) {
  const docByCredential = new Map(documents.filter((d) => d.credential_id).map((d) => [d.credential_id!, d]));
  // Uploads not shown on a record's line: waiting, rejected, refused, or
  // approved but whose record is not in this list.
  const shownCredentialIds = new Set(credentials.map((c) => c.id));
  const looseDocs = documents.filter((d) => !d.credential_id || !shownCredentialIds.has(d.credential_id));
  if (credentials.length === 0 && looseDocs.length === 0) {
    return <p className="text-slate-500">Nothing on file or uploaded for this yet.</p>;
  }
  return (
    <ul className="divide-y divide-slate-900/5 rounded-xl border border-slate-900/10">
      {credentials.map((c) => {
        const doc = docByCredential.get(c.id);
        return (
          <li key={c.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="min-w-0">
              <p className="font-medium">{typeName.get(c.credential_type) ?? humanize(c.credential_type)}</p>
              <p className="text-slate-500">
                {c.issued_on ? `Done ${formatDate(c.issued_on)}` : 'No completion date'}
                {/* Prefer the date the rules use; fall back to the typed end date
                    only when no requirement has counted this record. */}
                {countsUntil.has(c.id)
                  ? countsUntil.get(c.id)
                    ? ` · counts until ${formatDate(countsUntil.get(c.id)!)}`
                    : ' · does not expire'
                  : c.expires_on
                    ? ` · ends ${formatDate(c.expires_on)}`
                    : ''}
                {c.issuer_name ? ` · ${c.issuer_name}` : ''}
                {doc ? ` · uploaded ${formatMoment(doc.created_at)}` : c.source_id ? ` · ${humanize(c.source_id)}` : ''}
                {doc?.original_deleted_at ? ' · original deleted (dates kept)' : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {/* Only the upload behind a counting record can be changed or undone. */}
              {doc && doc.status === 'verified' && editable ? (
                <Link className="font-medium text-brand hover:underline" href={`/app/review/${doc.id}`}>
                  Change or undo
                </Link>
              ) : null}
              <ToneBadge tone={c.review_status === 'verified' && !c.replaced_by ? 'good' : c.review_status === 'rejected' ? 'bad' : c.replaced_by ? 'muted' : 'warn'}>
                {c.replaced_by ? 'Replaced' : c.review_status === 'verified' ? LEVELS[c.verification_level] : humanize(c.review_status)}
              </ToneBadge>
            </div>
          </li>
        );
      })}
      {looseDocs.map((d) => (
        <li key={d.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
          <div className="min-w-0">
            <p className="font-medium">Upload, {formatMoment(d.created_at)}</p>
            {d.rejection_reason ? <p className="text-slate-500">{d.rejection_reason}</p> : null}
            {!d.rejection_reason && d.original_deleted_at ? <p className="text-slate-500">Original deleted</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {d.status === 'awaiting_review' && editable ? (
              <Link className="font-medium text-brand hover:underline" href={`/app/review/${d.id}`}>
                Review
              </Link>
            ) : null}
            {d.status === 'verified' && editable ? (
              <Link className="font-medium text-brand hover:underline" href={`/app/review/${d.id}`}>
                Change or undo
              </Link>
            ) : null}
            <ToneBadge tone={d.status === 'verified' ? 'good' : d.status === 'awaiting_review' || d.status === 'awaiting_extraction' ? 'warn' : 'bad'}>
              {DOCUMENT_STATUS_LABELS[d.status] ?? d.status}
            </ToneBadge>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * UploadedDocsList — the plain list shown when an upload box on the
 * dashboard is clicked: one line per upload, newest first.
 *
 * Takes:
 *   - documents: the uploads to show (already filtered by the box);
 *   - credentials: this record's records on file, to name what an
 *     approved upload became;
 *   - editable: true for owners and admins (shows Review / Change links);
 *   - typeName: credential type id -> its plain name from the rule pack.
 * Returns the list, or a short note when there is nothing to show.
 *
 * Why it exists: the requirement rows show an approved upload only as a
 * few words on its record's line ("uploaded <date>"), which did not read
 * as a list of documents. Here each upload is its own line, saying what it
 * counts as (if approved) or what the uploader said it was for.
 */
function UploadedDocsList({
  documents,
  credentials,
  editable,
  typeName,
}: {
  documents: DocRow[];
  credentials: CredentialRow[];
  editable: boolean;
  typeName: Map<string, string>;
}) {
  if (documents.length === 0) {
    return <p className="text-slate-500">No uploads match this box. Use "Show all" to see everything.</p>;
  }
  const credentialById = new Map(credentials.map((c) => [c.id, c]));
  /** nameFor — takes a credential type id (or null), returns its plain name. */
  const nameFor = (type: string | null) => (type ? (typeName.get(type) ?? humanize(type)) : null);
  return (
    <ul className="divide-y divide-slate-900/5 rounded-xl border border-slate-900/10">
      {documents.map((d) => {
        // An approved upload counts as its record's type; otherwise use
        // what the uploader picked ("What is this document for?").
        const record = d.credential_id ? credentialById.get(d.credential_id) : undefined;
        const countsAs = nameFor(record?.credential_type ?? null);
        const intended = nameFor(d.intended_credential_type);
        const title = countsAs ?? intended ?? 'Not sure what it is for';
        const waiting = d.status === 'awaiting_review' || d.status === 'awaiting_extraction';
        return (
          <li key={d.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="min-w-0">
              <p className="font-medium">{title}</p>
              <p className="text-slate-500">
                Uploaded {formatMoment(d.created_at)}
                {countsAs ? ' · counts as this' : intended ? ' · sent as this' : ''}
                {d.status === 'verified' && d.reviewed_at ? ` · approved ${formatMoment(d.reviewed_at)}` : ''}
                {record?.expires_on ? ` · ends ${formatDate(record.expires_on)}` : ''}
                {d.original_deleted_at ? ' · original deleted (dates kept)' : ''}
              </p>
              {d.rejection_reason ? <p className="text-slate-500">Reason: {d.rejection_reason}</p> : null}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {editable && d.status === 'awaiting_review' ? (
                <Link className="font-medium text-brand hover:underline" href={`/app/review/${d.id}`}>
                  Review
                </Link>
              ) : null}
              {editable && d.status === 'verified' ? (
                <Link className="font-medium text-brand hover:underline" href={`/app/review/${d.id}`}>
                  Change or undo
                </Link>
              ) : null}
              <ToneBadge tone={d.status === 'verified' ? 'good' : waiting ? 'warn' : 'bad'}>{DOCUMENT_STATUS_LABELS[d.status] ?? d.status}</ToneBadge>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * RecordOwnFilesForm — "Record from your own files" for one requirement:
 * the credential type is fixed to that requirement's, and only the
 * operator's own sources that this requirement accepts are offered (both
 * from the rule pack). The server checks it all again (recordCredential).
 *
 * Takes: the record id, the credential type and the allowed sources.
 * Returns: the form.
 */
function RecordOwnFilesForm({
  subjectId,
  credentialType,
  sources,
}: {
  subjectId: string;
  credentialType: string;
  sources: { id: string; description: string }[];
}) {
  return (
    <ActionForm action={recordCredential} className="grid gap-4 px-4 pb-4 sm:grid-cols-2">
      <input type="hidden" name="subject_id" value={subjectId} />
      <input type="hidden" name="credential_type" value={credentialType} />
      <div className="sm:col-span-2">
        <Field label="Where the proof is kept">
          <select name="source_id" required className={inputClass}>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.description}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Completed or issued on">
        <input type="date" name="issued_on" className={inputClass} />
      </Field>
      <Field
        label="Ends on (if printed)"
        hint="Only for cards or certificates with a printed end date. Leave empty for drills and other things the rules count per month, quarter or year: those count only for the period they were done in."
      >
        <input type="date" name="expires_on" className={inputClass} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Given by (optional)" hint="e.g. the training company">
          <input name="issuer_name" maxLength={120} className={inputClass} />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <SubmitButton>Save record</SubmitButton>
      </div>
    </ActionForm>
  );
}
