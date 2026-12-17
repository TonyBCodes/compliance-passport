/**
 * compliance.ts — loads a company's records and asks the rules engine for
 * every requirement's status, for the dashboard pages.
 *
 * HOW IT WORKS
 *   1. Read the company's subjects (people, homes...), their links, events
 *      and credentials, as the signed-in user (row-level security applies:
 *      a worker gets only their own rows plus the home they work at).
 *   2. For each subject, build the engine's input (EvaluationInput) and
 *      call evaluate(). "Today" is worked out in the subject's own time
 *      zone (house rule 8).
 *   3. Return plain objects the pages can show.
 *
 * WHY STATUSES ARE WORKED OUT ON EACH PAGE VIEW
 *   The engine is fast and pure (facts in, statuses out), and a pilot
 *   company has tens of people, not thousands. Working them out fresh means
 *   a page can never show a stale status. Saving history to
 *   evaluation_results (for audits) is a later step, done by the nightly job.
 */
import 'server-only';
import {
  effectiveTimeZone,
  evaluate,
  loadCompanyPolicy,
  todayIn,
  type CompanyPolicy,
  type CredentialRecord,
  type EvaluationInput,
  type EvaluationReport,
  type LoadedPack,
  type RequirementResult,
} from '@engine/index';
import { getPack } from '@/lib/engine';
import type { Session } from './workspace';

/** One subject as stored (the columns the dashboard uses). */
export interface SubjectRow {
  id: string;
  company_id: string;
  kind: string;
  display_name: string;
  attributes: Record<string, unknown>;
  time_zone: string;
  archived_at: string | null;
  account_user_id: string | null;
  created_at: string;
}

/** One link between subjects (subject_links). */
export interface LinkRow {
  id: string;
  from_subject_id: string;
  to_subject_id: string;
  link_type: string;
  starts_on: string | null;
  ends_on: string | null;
}

/** One dated event (subject_events). */
export interface EventRow {
  id: string;
  subject_id: string;
  event_type: string;
  occurred_on: string;
  time_zone: string;
}

/** One credential (credentials). */
export interface CredentialRow {
  id: string;
  subject_id: string;
  credential_type: string;
  issuer_name: string | null;
  issued_on: string | null;
  expires_on: string | null;
  issuer_time_zone: string;
  source_id: string | null;
  verification_level: number;
  review_status: 'pending' | 'verified' | 'rejected';
  replaced_by: string | null;
  created_at: string;
}

/** A subject with its engine results. */
export interface EvaluatedSubject {
  subject: SubjectRow;
  /** Requirements that apply (not_applicable ones are left out). */
  results: RequirementResult[];
  report: EvaluationReport;
}

/** Everything about one company that the dashboard shows. */
export interface CompanySnapshot {
  pack: LoadedPack;
  /** The company's own choices for the pack (company_rule_packs.policy), checked by the engine. */
  policy: CompanyPolicy | undefined;
  subjects: SubjectRow[];
  links: LinkRow[];
  events: EventRow[];
  credentials: CredentialRow[];
  /** Evaluated live (non-archived) subjects, by id. */
  evaluated: Map<string, EvaluatedSubject>;
}

/**
 * companyPack — takes the session and a company id, returns the rule pack
 * the company turned on (company_rule_packs) and the company's own policy
 * for it, or null if it has none the site knows.
 */
export async function companyPack(session: Session, companyId: string): Promise<{ pack: LoadedPack; policy: CompanyPolicy | undefined } | null> {
  const { data, error } = await session.supabase
    .from('company_rule_packs')
    .select('pack_id, policy, enabled_at')
    .eq('company_id', companyId)
    .order('enabled_at', { ascending: true })
    .limit(1);
  if (error) throw new Error(`Could not load the company's rule pack: ${error.message}`);
  const row = data?.[0];
  const pack = row ? getPack(row.pack_id as string) : null;
  if (!pack) return null;
  // An empty policy ({}) means "no company choices". Anything else is
  // checked by the engine before use, exactly like in the tests.
  const raw = row!.policy as Record<string, unknown> | null;
  const policy = raw && Object.keys(raw).length > 0 ? loadCompanyPolicy(raw, pack) : undefined;
  return { pack, policy };
}

/**
 * loadCompanySnapshot — takes the session and a company id, returns the
 * company's records and every live subject's statuses. Returns null when
 * the company has no rule pack the site knows (it then shows setup help).
 */
export async function loadCompanySnapshot(session: Session, companyId: string): Promise<CompanySnapshot | null> {
  const chosen = await companyPack(session, companyId);
  if (!chosen) return null;

  const db = session.supabase;
  // Four reads at once. Each is limited by row-level security as well as
  // by the company filter.
  const [subjects, links, events, credentials] = await Promise.all([
    db.from('subjects').select('id, company_id, kind, display_name, attributes, time_zone, archived_at, account_user_id, created_at').eq('company_id', companyId).order('display_name'),
    db.from('subject_links').select('id, from_subject_id, to_subject_id, link_type, starts_on, ends_on').eq('company_id', companyId),
    db.from('subject_events').select('id, subject_id, event_type, occurred_on, time_zone').eq('company_id', companyId).order('occurred_on'),
    db
      .from('credentials')
      .select('id, subject_id, credential_type, issuer_name, issued_on, expires_on, issuer_time_zone, source_id, verification_level, review_status, replaced_by, created_at')
      .eq('company_id', companyId)
      .order('created_at', { ascending: false }),
  ]);
  for (const r of [subjects, links, events, credentials]) {
    if (r.error) throw new Error(`Could not load company records: ${r.error.message}`);
  }

  const snapshot: CompanySnapshot = {
    ...chosen,
    subjects: (subjects.data ?? []) as SubjectRow[],
    links: (links.data ?? []) as LinkRow[],
    events: (events.data ?? []) as EventRow[],
    credentials: (credentials.data ?? []) as CredentialRow[],
    evaluated: new Map(),
  };
  for (const subject of snapshot.subjects) {
    if (subject.archived_at) continue;
    const report = evaluateSubject(snapshot, subject);
    snapshot.evaluated.set(subject.id, {
      subject,
      report,
      results: report.results.filter((r) => r.status !== 'not_applicable'),
    });
  }
  return snapshot;
}

/**
 * subjectZone — takes the records and one subject, returns the time zone
 * its day follows. A staff member follows the home they work at when the
 * pack's link type says so (src/engine/subject-zone.ts); anything else
 * keeps its own saved zone.
 */
export function subjectZone(snapshot: Pick<CompanySnapshot, 'pack' | 'subjects' | 'links'>, subject: SubjectRow): string {
  const own = subject.time_zone || snapshot.pack.pack.pack.time_zone;
  const today = todayIn(own);
  const current = snapshot.links.filter((l) => (!l.starts_on || l.starts_on <= today) && (!l.ends_on || l.ends_on >= today));
  const byId = new Map(snapshot.subjects.filter((s) => !s.archived_at).map((s) => [s.id, s]));
  return effectiveTimeZone(snapshot.pack, { ...subject, time_zone: own }, current, byId);
}

/**
 * factsFor — takes the records, one subject and the date to judge on,
 * returns the engine's input (everything except as_of):
 *   related     = the subjects it links to that are current on that date
 *   events      = its events
 *   credentials = its credentials
 * Shared by the dashboard (evaluateSubject below) and the daily reminder
 * job (lib/server/reminders.ts), so both judge a record the same way.
 */
export function factsFor(
  snapshot: Pick<CompanySnapshot, 'subjects' | 'links' | 'events' | 'credentials'>,
  subject: SubjectRow,
  asOf: string,
): Omit<EvaluationInput, 'as_of'> {
  const byId = new Map(snapshot.subjects.map((s) => [s.id, s]));

  const related = snapshot.links
    .filter((l) => l.from_subject_id === subject.id)
    // A link counts on days between its start and end (either may be open).
    .filter((l) => (!l.starts_on || l.starts_on <= asOf) && (!l.ends_on || l.ends_on >= asOf))
    .map((l) => ({ link: l, target: byId.get(l.to_subject_id) }))
    .filter((x): x is { link: LinkRow; target: SubjectRow } => Boolean(x.target && !x.target.archived_at))
    .map(({ link, target }) => ({
      link_type: link.link_type,
      subject: { id: target.id, kind: target.kind, attributes: target.attributes as Record<string, never> },
    }));

  const credentials: CredentialRecord[] = snapshot.credentials
    .filter((c) => c.subject_id === subject.id)
    .map((c) => ({
      id: c.id,
      credential_type: c.credential_type,
      issued_on: c.issued_on,
      expires_on: c.expires_on,
      source_id: c.source_id,
      verification_level: c.verification_level,
      review_status: c.review_status,
      replaced_by: c.replaced_by,
    }));

  return {
    subject: { id: subject.id, kind: subject.kind, attributes: subject.attributes as Record<string, never> },
    related,
    events: snapshot.events.filter((e) => e.subject_id === subject.id).map((e) => ({ event_type: e.event_type, occurred_on: e.occurred_on })),
    credentials,
  };
}

/**
 * evaluateSubject — takes the snapshot and one subject, returns the
 * engine's report for it. "Today" is worked out in the time zone the
 * subject follows (house rule 8): for staff, the home they work at.
 */
export function evaluateSubject(snapshot: Omit<CompanySnapshot, 'evaluated'>, subject: SubjectRow): EvaluationReport {
  const asOf = todayIn(subjectZone(snapshot, subject));
  return evaluate(snapshot.pack, { ...factsFor(snapshot, subject, asOf), as_of: asOf }, snapshot.policy);
}

/** One row of the "needs attention" and "coming up" lists. */
export interface AttentionItem {
  subject: SubjectRow;
  result: RequirementResult;
}

/**
 * attentionItems — takes evaluated subjects and a list of statuses, returns
 * every requirement in one of those statuses, worst first, then soonest.
 */
export function attentionItems(evaluated: Iterable<EvaluatedSubject>, statuses: string[], severity: Record<string, number>): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const e of evaluated) for (const r of e.results) if (statuses.includes(r.status)) items.push({ subject: e.subject, result: r });
  return items.sort(
    (a, b) =>
      (severity[b.result.status] ?? 0) - (severity[a.result.status] ?? 0) ||
      (a.result.days_until_expiry ?? 0) - (b.result.days_until_expiry ?? 0) ||
      a.subject.display_name.localeCompare(b.subject.display_name),
  );
}
