/**
 * page.tsx (/app/homes, /app/staff, ...) — the list of one kind of record,
 * with each one's overall status, and a form to add a new one.
 *
 * Which kinds exist, and what to call them, comes from the brand config
 * (sections) and the company's rule pack (attributes, links, events).
 * Nothing here is written for one industry (house rule 3).
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus } from 'lucide-react';
import { getBrand } from '@/config/brand';
import { loadCompanySnapshot } from '@/lib/data/compliance';
import { canEdit, requireMembership } from '@/lib/data/workspace';
import { ATTENTION_STATUSES, humanize, worstStatus } from '@/lib/format';
import { sectionByKind, sectionByPath } from '@/lib/sections';
import { ActionForm } from '@/components/app/ActionForm';
import { AttributeInputs } from '@/components/app/AttributeInputs';
import { StatusBadge } from '@/components/app/StatusBadge';
import { SubmitButton } from '@/components/app/SubmitButton';
import { Card, EmptyState, Field, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { summaryValues, valueLabel, type AttributeDef } from '@/lib/pack-forms';
import { addSubject } from '../actions';

/**
 * SectionPage — takes the address's section ("homes") and query
 * (?archived=1 shows archived records), returns the list page.
 */
export default async function SectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ archived?: string }>;
}) {
  const section = sectionByPath((await params).section);
  if (!section) notFound();
  const showArchived = (await searchParams).archived === '1';

  const { session, membership } = await requireMembership();
  const snapshot = await loadCompanySnapshot(session, membership.company_id);
  if (!snapshot) return <Notice tone="warn">Your company has no rule pack turned on yet.</Notice>;

  const pack = snapshot.pack.pack;
  const kindDef = pack.subject_kinds[section.kind];
  const editable = canEdit(membership.role);
  const byId = new Map(snapshot.subjects.map((s) => [s.id, s]));

  // Link types that start from this kind (e.g. a person works_at a home),
  // and link types that point at it (e.g. homes have staff who work there).
  const outgoing = Object.entries(pack.link_types).filter(([, d]) => d.from === section.kind);
  const incoming = Object.entries(pack.link_types).filter(([, d]) => d.to === section.kind);
  // Events to ask for when adding one (e.g. the hire date).
  const events = Object.entries(pack.events).filter(([, d]) => d.subject_kind === section.kind);

  const rows = snapshot.subjects
    .filter((s) => s.kind === section.kind && Boolean(s.archived_at) === showArchived)
    .map((s) => {
      const results = snapshot.evaluated.get(s.id)?.results ?? [];
      return {
        subject: s,
        worst: worstStatus(results.map((r) => r.status)),
        problems: results.filter((r) => ATTENTION_STATUSES.includes(r.status)).length,
        good: results.filter((r) => r.status === 'met').length,
        total: results.length,
        linksOut: snapshot.links.filter((l) => l.from_subject_id === s.id).map((l) => byId.get(l.to_subject_id)?.display_name).filter(Boolean),
        linksIn: snapshot.links.filter((l) => l.to_subject_id === s.id && incoming.some(([t]) => t === l.link_type)).length,
      };
    });

  return (
    <>
      <PageHeader
        title={section.label}
        description={kindDef?.description}
        actions={
          <Link href={showArchived ? `/app/${section.path}` : `/app/${section.path}?archived=1`} className="text-sm font-medium text-slate-500 hover:text-slate-800">
            {showArchived ? `Show current ${section.label.toLowerCase()}` : 'Show archived'}
          </Link>
        }
      />

      {editable && !showArchived && kindDef ? (
        <details className="group mb-6 rounded-2xl border border-slate-900/5 bg-white shadow-sm" open={rows.length === 0}>
          <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4 font-semibold">
            <Plus className="size-4 text-brand" /> Add {section.singular.toLowerCase()}
          </summary>
          <ActionForm action={addSubject} className="space-y-5 border-t border-slate-900/5 px-5 py-5">
            <input type="hidden" name="kind" value={section.kind} />
            <Field label="Name" hint="A short name people recognize. Not a legal name field.">
              <input name="display_name" required maxLength={80} placeholder={section.namePlaceholder} className={inputClass} />
            </Field>
            {/* Staff only: their own email, for the sign-in invite and their reminders. */}
            {section.kind === getBrand().app.inviteKind ? (
              <Field label="Email (optional)" hint="Their own email. You can email them a sign-in invite, and they get reminders about their own renewals.">
                <input type="email" name="own_email" maxLength={254} placeholder="name@example.com" className={inputClass} />
              </Field>
            ) : null}
            <AttributeInputs defs={kindDef.attributes} />
            {outgoing.map(([linkType, def]) => {
              const targets = snapshot.subjects.filter((t) => t.kind === def.to && !t.archived_at);
              const targetSection = sectionByKind(def.to);
              return (
                <fieldset key={linkType}>
                  <input type="hidden" name={`linkset:${linkType}`} value="1" />
                  <legend className="text-sm font-medium text-slate-700">
                    {humanize(linkType)}
                    {/* The pack can say every record must link to at least one (e.g. staff work at a home). */}
                    {def.required ? <span className="ml-1 font-normal text-rose-600">(pick at least one)</span> : null}
                  </legend>
                  <p className="text-xs text-slate-500">{def.description}</p>
                  {targets.length === 0 ? (
                    <p className="mt-1 text-sm text-slate-500">
                      No {targetSection?.label.toLowerCase() ?? def.to} yet.{' '}
                      {targetSection ? (
                        <Link className="text-brand hover:underline" href={`/app/${targetSection.path}`}>
                          Add one first
                        </Link>
                      ) : null}
                    </p>
                  ) : (
                    <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                      {targets.map((t) => (
                        <label key={t.id} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name={`link:${linkType}`} value={t.id} className="size-4 rounded border-slate-300 text-brand" />
                          {t.display_name}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              );
            })}
            {events.length > 0 ? (
              <div className="grid gap-4 sm:grid-cols-2">
                {events.slice(0, 2).map(([eventType, def]) => (
                  <Field key={eventType} label={`${humanize(eventType)} date (optional)`} hint={def.description}>
                    <input type="date" name={`event:${eventType}`} className={inputClass} />
                  </Field>
                ))}
              </div>
            ) : null}
            <SubmitButton busy="Adding…">Add {section.singular.toLowerCase()}</SubmitButton>
          </ActionForm>
        </details>
      ) : null}

      <Card>
        {rows.length === 0 ? (
          <EmptyState
            title={showArchived ? `No archived ${section.label.toLowerCase()}` : `No ${section.label.toLowerCase()} yet`}
            body={showArchived || !editable ? undefined : `Add your first ${section.singular.toLowerCase()} above.`}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-900/5 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Name</th>
                  <th className="px-5 py-3 font-medium">Details</th>
                  <th className="px-5 py-3 font-medium">Requirements</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/5">
                {rows.map((r) => (
                  <tr key={r.subject.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <Link href={`/app/${section.path}/${r.subject.id}`} className="font-medium text-ink hover:text-brand">
                        {r.subject.display_name}
                      </Link>
                      {r.subject.account_user_id ? <span className="ml-2 text-xs text-emerald-700">signed in</span> : null}
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      <SubjectDetails defs={kindDef?.attributes ?? {}} attributes={r.subject.attributes} links={r.linksOut as string[]} linksIn={r.linksIn} />
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      {r.total === 0 ? '—' : `${r.good} of ${r.total} good`}
                      {r.problems > 0 ? <span className="ml-2 font-medium text-rose-700">{r.problems} need attention</span> : null}
                    </td>
                    <td className="px-5 py-3">{showArchived ? <span className="text-slate-500">Archived</span> : <StatusBadge status={r.worst === 'not_applicable' ? 'met' : r.worst} label={r.total === 0 ? 'Nothing due' : undefined} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

/**
 * SubjectDetails — a one-line summary of a record's attributes and links,
 * e.g. "Direct care staff, Medication staff · Maple St" for staff, or
 * "Detroit · Wayne · Specially certified · 4 linked" for a home.
 * Takes the pack's attribute definitions (defs) so it knows which plain
 * answers the pack marks "summary: true" (e.g. a home's city and county).
 */
function SubjectDetails({
  defs,
  attributes,
  links,
  linksIn,
}: {
  defs: Record<string, AttributeDef>;
  attributes: Record<string, unknown>;
  links: string[];
  linksIn: number;
}) {
  // Answers the pack picked for the summary come first (where it is).
  const parts: string[] = summaryValues(defs, attributes);
  for (const [k, v] of Object.entries(attributes)) {
    if (defs[k]?.summary) continue; // already shown above
    if (Array.isArray(v) && v.length) parts.push(v.map((x) => valueLabel(String(x))).join(', '));
    else if (v === true) parts.push(humanize(k));
  }
  if (links.length) parts.push(links.join(', '));
  if (linksIn) parts.push(`${linksIn} linked`);
  return <span>{parts.length ? parts.join(' · ') : '—'}</span>;
}
