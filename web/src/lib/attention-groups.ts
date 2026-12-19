/**
 * attention-groups.ts — sorts the Overview's "Needs attention" items into
 * one group per record (each home, each person), so the Overview can show
 * a short collapsible list: "Maple House · 4 missing", "Jordan · 6 missing,
 * 1 expired", and the full list only when a group is opened.
 *
 * WHY THIS EXISTS
 *   The Overview used to show one flat list of every problem, cut off at
 *   25 rows. With one home and one new staff member that is already more
 *   than 25 rows, so the owner's own record (further down the alphabet)
 *   was cut off and never showed (owner's report, Dec 18, 2026 ET).
 *   Grouping by record means every record with a problem gets a line,
 *   however many problems the others have.
 *
 * Kept free of server and engine code so tests/attention-groups.test.ts
 * can run it directly (same idea as format.ts).
 */
import { STATUS_INFO, type Status } from './format.ts';

/** The few things this file needs to know about a record. */
export interface GroupSubject {
  id: string;
  kind: string;
  display_name: string;
  account_user_id: string | null;
}

/** The few things this file needs to know about one requirement's result. */
export interface GroupResult {
  requirement_id: string;
  status: Status;
}

/** One "needs attention" item: a record and one of its requirement results. */
export interface GroupItem<S extends GroupSubject, R extends GroupResult> {
  subject: S;
  result: R;
}

/** All of one record's items, with counts by status for the summary line. */
export interface AttentionGroup<S extends GroupSubject, R extends GroupResult> {
  subject: S;
  /** That record's items, worst first (kept in the order they came in). */
  items: GroupItem<S, R>[];
  /** How many items have each status, worst status first, e.g. [["expired", 1], ["missing", 6]]. */
  counts: [Status, number][];
  /** The most serious status in the group, used for sorting and the badge. */
  worst: Status;
  /** True when this record is the signed-in person's own staff record. */
  isMine: boolean;
}

/**
 * groupAttention — takes:
 *   items      the "needs attention" items, already sorted worst first
 *              (attentionItems in lib/data/compliance.ts does that)
 *   kindOrder  the record kinds in the order the sections show them, e.g.
 *              ["home", "person"], so homes come before staff like the
 *              rest of the dashboard
 *   myUserId   the signed-in login's id, so their own record is marked
 *              "You" and listed first among the people
 * Returns one group per record. Within a kind, groups are sorted by:
 *   the signed-in person's own record first, then worst status, then the
 *   most items, then name. Kinds that are not in kindOrder go last.
 */
export function groupAttention<S extends GroupSubject, R extends GroupResult>(
  items: GroupItem<S, R>[],
  kindOrder: string[],
  myUserId: string | null,
): AttentionGroup<S, R>[] {
  // Gather the items by record id. A Map keeps the first-seen order, which
  // does not matter here because we sort below.
  const byId = new Map<string, GroupItem<S, R>[]>();
  for (const item of items) {
    const list = byId.get(item.subject.id);
    if (list) list.push(item);
    else byId.set(item.subject.id, [item]);
  }

  const severity = (s: Status) => STATUS_INFO[s].severity;

  const groups: AttentionGroup<S, R>[] = [...byId.values()].map((list) => {
    // Count each status, then list the counts worst status first.
    const tally = new Map<Status, number>();
    for (const { result } of list) tally.set(result.status, (tally.get(result.status) ?? 0) + 1);
    const counts = [...tally.entries()].sort((a, b) => severity(b[0]) - severity(a[0]));
    const subject = list[0].subject;
    return {
      subject,
      items: list,
      counts,
      worst: counts[0][0],
      isMine: Boolean(myUserId && subject.account_user_id === myUserId),
    };
  });

  // Where a kind sits in the section order; unknown kinds go to the end.
  const kindRank = (kind: string) => {
    const i = kindOrder.indexOf(kind);
    return i === -1 ? kindOrder.length : i;
  };

  return groups.sort(
    (a, b) =>
      kindRank(a.subject.kind) - kindRank(b.subject.kind) ||
      Number(b.isMine) - Number(a.isMine) ||
      severity(b.worst) - severity(a.worst) ||
      b.items.length - a.items.length ||
      a.subject.display_name.localeCompare(b.subject.display_name),
  );
}

/**
 * countsText — takes a group's counts, returns the words for its summary
 * line, e.g. "6 missing, 1 expired". Uses the same status words as the
 * badges (STATUS_INFO), in lower case.
 */
export function countsText(counts: [Status, number][]): string {
  return counts.map(([status, n]) => `${n} ${STATUS_INFO[status].label.toLowerCase()}`).join(', ');
}
