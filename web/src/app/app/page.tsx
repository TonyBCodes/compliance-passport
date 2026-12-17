/**
 * page.tsx (/app) — the first page after logging in.
 *
 * It shows one of these:
 *   1. Company members: the Overview (how many homes and staff, what needs
 *      attention now, what is coming due, uploads waiting for review).
 *      Before that, an owner or admin whose company has never added a home
 *      (the brand's first "places" section) gets the "Tell us about your
 *      first home" step: where it is, from the rule pack's home fields
 *      (owner's ask, Dec 16, 2026: location comes first at first sign-in).
 *   2. A worker who is only linked to their own record: sends them to
 *      /app/me ("My documents").
 *   3. Someone with neither: the one-step company setup.
 * A worker who just opened an invite link (and then signed up) is sent to
 * /join/finish first, which links their account.
 */
import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AlertTriangle, CalendarClock, ClipboardCheck, Home, Users } from 'lucide-react';
import { getBrand } from '@/config/brand';
import { attentionItems, loadCompanySnapshot } from '@/lib/data/compliance';
import { canEdit, getActiveMembership, getSession } from '@/lib/data/workspace';
import { requiredProblems, type LinkTypeDef } from '@/lib/pack-forms';
import { sectionByKind, subjectHref } from '@/lib/sections';
import type { LoadedPack } from '@engine/index';
import { ATTENTION_STATUSES, formatDate, humanize, relativeDays, STATUS_INFO } from '@/lib/format';
import { INVITE_COOKIE } from '@/lib/invite';
import { Card, CardHeader, EmptyState, Field, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { StatusBadge } from '@/components/app/StatusBadge';
import { ActionForm } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/app/SubmitButton';
import { AttributeInputs } from '@/components/app/AttributeInputs';
import { CompanyDetailsFields } from '@/components/app/CompanyDetailsFields';
import { addSubject, createCompany } from './actions';

/** How far ahead "Coming up" looks, in days. */
const COMING_UP_DAYS = 60;

/** Severity numbers by status, for sorting. */
const SEVERITY = Object.fromEntries(Object.entries(STATUS_INFO).map(([k, v]) => [k, v.severity]));

/** AppHome — takes nothing, returns the right first page for the visitor. */
export default async function AppHome() {
  // Just signed up from an invite link? Finish linking the account first.
  if ((await cookies()).get(INVITE_COOKIE)) redirect('/join/finish');

  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) {
    if (session.selfLinks.length > 0) redirect('/app/me');
    return <CompanySetup defaultName={session.signupCompanyName} />;
  }

  const brand = getBrand();
  const snapshot = await loadCompanySnapshot(session, membership.company_id);
  if (!snapshot) {
    return (
      <>
        <PageHeader title="Overview" />
        <Notice tone="warn">Your company has no rule pack turned on yet, so there is nothing to check. Please contact support.</Notice>
      </>
    );
  }

  // First sign-in: no home (or other "place") has ever been added, so ask
  // where the first one is before anything else. Archived ones count as
  // "added", so this step never comes back once it has been done. Viewers
  // cannot add records, so they go straight to the Overview.
  const places = brand.app.sections[0];
  const placeKind = places ? snapshot.pack.pack.subject_kinds[places.kind] : undefined;
  if (places && placeKind && canEdit(membership.role) && !snapshot.subjects.some((s) => s.kind === places.kind)) {
    return <FirstPlaceStep pack={snapshot.pack} sectionKind={places.kind} />;
  }

  // Records saved before a field became required (e.g. homes added before
  // the address fields existed) are listed so someone can fill them in.
  const incomplete = incompleteRecords(snapshot.pack, snapshot.subjects, snapshot.links);

  const evaluated = [...snapshot.evaluated.values()];
  const attention = attentionItems(evaluated, ATTENTION_STATUSES, SEVERITY);
  // "Coming up": things not yet a problem that end or fall due soon.
  const comingUp = attentionItems(evaluated, ['met', 'upcoming'], SEVERITY)
    .filter((i) => {
      const d = i.result.days_until_expiry;
      return d !== null && d >= 0 && d <= COMING_UP_DAYS;
    })
    .sort((a, b) => (a.result.days_until_expiry ?? 0) - (b.result.days_until_expiry ?? 0));

  const { count: pendingReviews } = await session.supabase
    .from('documents')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', membership.company_id)
    .eq('status', 'awaiting_review');

  // Counts per section (e.g. 3 homes, 14 staff) and how many are all good.
  const sectionStats = brand.app.sections.map((s) => {
    const items = evaluated.filter((e) => e.subject.kind === s.kind);
    const allGood = items.filter((e) => e.results.every((r) => !ATTENTION_STATUSES.includes(r.status))).length;
    return { section: s, total: items.length, allGood };
  });
  const people = evaluated.filter((e) => e.subject.kind === brand.app.inviteKind);
  const isEmpty = evaluated.length === 0;

  return (
    <>
      <PageHeader title="Overview" description={`Statuses are worked out live from ${snapshot.pack.pack.pack.name} (version ${snapshot.pack.pack.pack.version}).`} />

      {snapshot.pack.pack.pack.status === 'draft' ? (
        <div className="mb-6">
          <Notice tone="warn">
            These rules are a <strong>draft</strong> that has not been checked by a lawyer yet. Use the statuses as a helpful guide, not as proof of
            compliance.
          </Notice>
        </div>
      ) : null}

      {incomplete.length > 0 ? (
        <div className="mb-6">
          <Notice tone="warn">
            <strong>
              {incomplete.length === 1 ? '1 record is' : `${incomplete.length} records are`} missing required details.
            </strong>{' '}
            Open each one and fill in the missing answers:{' '}
            {incomplete.slice(0, 8).map((r, i) => (
              <span key={r.id}>
                {i > 0 ? ', ' : ''}
                <Link className="font-medium underline" href={subjectHref(r.kind, r.id)} title={r.problems.join(' ')}>
                  {r.name}
                </Link>
              </span>
            ))}
            {incomplete.length > 8 ? ` and ${incomplete.length - 8} more` : ''}.
          </Notice>
        </div>
      ) : null}

      {isEmpty ? (
        <Card className="mb-8 p-6">
          <h2 className="text-lg font-semibold">Let&apos;s get started</h2>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-slate-600">
            {brand.app.sections.map((s) => (
              <li key={s.path}>
                <Link className="font-medium text-brand hover:underline" href={`/app/${s.path}`}>
                  Add your {s.label.toLowerCase()}
                </Link>
              </li>
            ))}
            <li>Record hire dates and the trainings you already have on file, or upload certificates.</li>
            <li>Invite staff so they can upload their own documents.</li>
          </ol>
        </Card>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {sectionStats.map(({ section, total, allGood }, i) => {
          const Icon = i === 0 ? Home : Users;
          return (
            <Link key={section.path} href={`/app/${section.path}`} className="rounded-2xl border border-slate-900/5 bg-white p-5 shadow-sm hover:border-brand/30">
              <Icon className="size-5 text-brand" />
              <p className="mt-3 text-3xl font-semibold">{total}</p>
              <p className="text-sm text-slate-600">
                {section.label} · {allGood} all good
              </p>
            </Link>
          );
        })}
        <div className="rounded-2xl border border-slate-900/5 bg-white p-5 shadow-sm">
          <AlertTriangle className="size-5 text-rose-600" />
          <p className="mt-3 text-3xl font-semibold">{attention.length}</p>
          <p className="text-sm text-slate-600">Items need attention</p>
        </div>
        <Link href="/app/review" className="rounded-2xl border border-slate-900/5 bg-white p-5 shadow-sm hover:border-brand/30">
          <ClipboardCheck className="size-5 text-amber-600" />
          <p className="mt-3 text-3xl font-semibold">{pendingReviews ?? 0}</p>
          <p className="text-sm text-slate-600">Uploads to review</p>
        </Link>
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title="Needs attention" description="Expired, missing, waiting for review, or ending soon. Worst first." />
          {attention.length === 0 ? (
            <EmptyState title={isEmpty ? 'Nothing to check yet' : 'All clear'} body={isEmpty ? undefined : 'Nothing is expired, missing or ending soon.'} />
          ) : (
            <ul className="divide-y divide-slate-900/5">
              {attention.slice(0, 25).map(({ subject, result }) => (
                <li key={`${subject.id}-${result.requirement_id}`}>
                  <SubjectRequirementRow subjectId={subject.id} kind={subject.kind} name={subject.display_name} requirement={result.name}>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge status={result.status} />
                      <span className="text-xs text-slate-500">
                        {result.valid_until ? `Ends ${formatDate(result.valid_until)}` : result.due_on ? `Due ${formatDate(result.due_on)}` : ''}
                      </span>
                    </div>
                  </SubjectRequirementRow>
                </li>
              ))}
            </ul>
          )}
          {attention.length > 25 ? <p className="px-5 py-3 text-sm text-slate-500">And {attention.length - 25} more. Open each record to see them all.</p> : null}
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Coming up" description={`Ending or due in the next ${COMING_UP_DAYS} days.`} />
          {comingUp.length === 0 ? (
            <EmptyState title="Nothing in the next two months" />
          ) : (
            <ul className="divide-y divide-slate-900/5">
              {comingUp.slice(0, 15).map(({ subject, result }) => (
                <li key={`${subject.id}-${result.requirement_id}`}>
                  <SubjectRequirementRow subjectId={subject.id} kind={subject.kind} name={subject.display_name} requirement={result.name}>
                    <span className="flex items-center gap-1.5 text-sm text-slate-600">
                      <CalendarClock className="size-4" />
                      {relativeDays(result.days_until_expiry)}
                    </span>
                  </SubjectRequirementRow>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {people.length > 0 ? (
        <p className="mt-6 text-sm text-slate-500">
          {people.filter((p) => p.subject.account_user_id).length} of {people.length} staff have signed in to upload their own documents.
        </p>
      ) : null}
    </>
  );
}

/**
 * SubjectRequirementRow — one row: who/what, which requirement, and a
 * right-hand detail (status or date). Links to the record's page.
 */
function SubjectRequirementRow({
  subjectId,
  kind,
  name,
  requirement,
  children,
}: {
  subjectId: string;
  kind: string;
  name: string;
  requirement: string;
  children: React.ReactNode;
}) {
  const section = getBrand().app.sections.find((s) => s.kind === kind);
  return (
    <Link href={section ? `/app/${section.path}/${subjectId}` : '/app'} className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-slate-50">
      <div className="min-w-0">
        <p className="truncate font-medium">{name}</p>
        <p className="truncate text-sm text-slate-500">{requirement}</p>
      </div>
      {children}
    </Link>
  );
}

/** CompanySetup — the one-step form that creates the person's company. */
function CompanySetup({ defaultName }: { defaultName: string }) {
  const brand = getBrand();
  return (
    <div className="mx-auto max-w-lg py-10">
      {/* Step 2 is FirstPlaceStep (below): where the first home is. */}
      <p className="text-sm font-medium text-brand">Step 1 of 2</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Welcome to {brand.name}</h1>
      <p className="mt-2 text-slate-600">
        First, name your company. You will be its owner, and you can add {brand.app.sections.map((s) => s.label.toLowerCase()).join(' and ')} next.
      </p>
      <Card className="mt-8 p-6">
        <ActionForm action={createCompany} className="space-y-4">
          <Field label="Company name" hint="The name people know you by.">
            <input name="name" required maxLength={120} defaultValue={defaultName} className={inputClass} placeholder="e.g. Maple Care Homes" />
          </Field>
          {/* Optional extras (legal name, phone, mailing address, rough
              number of homes); they can also be filled in later in Settings. */}
          <CompanyDetailsFields locationsLabel={brand.app.sections[0]?.label.toLowerCase() ?? 'locations'} />
          <SubmitButton busy="Setting up…">Create my company</SubmitButton>
        </ActionForm>
      </Card>
      <p className="mt-4 text-sm text-slate-500">
        Were you invited by your employer? Open the invite link they sent you instead, and you will see your own documents.
      </p>
    </div>
  );
}

/**
 * incompleteRecords — finds current records that are missing an answer the
 * rule pack marks "required" (for example a home with no county, or a
 * staff member with no home).
 *
 * Takes the company's pack, its records (subjects) and the links between
 * them. Returns one entry per incomplete record: its id, kind, name and the
 * plain-English problems. Only kinds shown in the dashboard are checked,
 * and archived records are skipped (nobody needs to fix a closed home).
 *
 * Why: a field can become required after records already exist (as the
 * home address did on Dec 16, 2026). Saving checks new answers, but old
 * records only get checked here, so they are not forgotten.
 */
function incompleteRecords(
  pack: LoadedPack,
  subjects: { id: string; kind: string; display_name: string; attributes: Record<string, unknown>; archived_at: string | null }[],
  links: { from_subject_id: string; to_subject_id: string; link_type: string }[],
): { id: string; kind: string; name: string; problems: string[] }[] {
  const out: { id: string; kind: string; name: string; problems: string[] }[] = [];
  for (const s of subjects) {
    if (s.archived_at || !sectionByKind(s.kind)) continue;
    const kindDef = pack.pack.subject_kinds[s.kind];
    if (!kindDef) continue;
    // Link types that start from this kind, and how many links it has of each.
    const linkDefs: Record<string, LinkTypeDef> = {};
    const linkCounts: Record<string, number> = {};
    for (const [linkType, def] of Object.entries(pack.pack.link_types)) {
      if (def.from !== s.kind) continue;
      linkDefs[linkType] = def;
      linkCounts[linkType] = links.filter((l) => l.from_subject_id === s.id && l.link_type === linkType).length;
    }
    const problems = requiredProblems(kindDef.attributes, s.attributes, linkDefs, linkCounts);
    if (problems.length) out.push({ id: s.id, kind: s.kind, name: s.display_name, problems });
  }
  return out;
}

/**
 * FirstPlaceStep — the "Tell us about your first home" page shown right
 * after the company is set up (step 2 of 2).
 *
 * Takes the company's pack and the subject kind of the brand's first
 * section (e.g. "home"). Returns a form with the home's name, every field
 * the pack declares for homes (street address, city, county, ZIP code,
 * phone, specially certified...), and the pack's dates for homes (e.g. the
 * date it opened). Nothing here is written for one industry: a food truck
 * brand would get its own first record's fields from its own pack
 * (house rule 3). Saving uses the normal addSubject action, so the same
 * checks apply, then returns to the Overview (then=overview).
 */
function FirstPlaceStep({ pack, sectionKind }: { pack: LoadedPack; sectionKind: string }) {
  const brand = getBrand();
  const section = sectionByKind(sectionKind)!;
  const kindDef = pack.pack.subject_kinds[sectionKind]!;
  const noun = section.singular.toLowerCase();
  // Dates the pack records for this kind (e.g. "start operating").
  const events = Object.entries(pack.pack.events).filter(([, d]) => d.subject_kind === sectionKind);
  return (
    <div className="mx-auto max-w-lg py-10">
      <p className="text-sm font-medium text-brand">Step 2 of 2</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Tell us about your first {noun}</h1>
      <p className="mt-2 text-slate-600">
        Where it is comes first. {brand.name} uses it to show which {noun} each record belongs to, and to work out dates in the {noun}&apos;s own time
        zone. You can add more {section.label.toLowerCase()} later.
      </p>
      <Card className="mt-8 p-6">
        <ActionForm action={addSubject} className="space-y-5">
          <input type="hidden" name="kind" value={sectionKind} />
          <input type="hidden" name="then" value="overview" />
          <Field label="Name" hint="A short name people recognize. Not a legal name field.">
            <input name="display_name" required maxLength={80} placeholder={section.namePlaceholder} className={inputClass} />
          </Field>
          <AttributeInputs defs={kindDef.attributes} />
          {events.map(([eventType, def]) => (
            <Field key={eventType} label={`${humanize(eventType)} date (optional)`} hint={def.description}>
              <input type="date" name={`event:${eventType}`} className={inputClass} />
            </Field>
          ))}
          <SubmitButton busy="Saving…">Save and continue</SubmitButton>
        </ActionForm>
      </Card>
    </div>
  );
}
