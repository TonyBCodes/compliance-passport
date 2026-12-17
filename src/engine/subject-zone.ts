/**
 * subject-zone.ts — works out which time zone a record (a "subject") really
 * lives in, so "today" and the 9:30 AM reminder time are right for it.
 *
 * WHY THIS FILE EXISTS
 *   Every record is saved with a time zone (subjects.time_zone). For a
 *   home, the app picks it from the home's answers (e.g. its county, via
 *   the pack's time_zone_by_value). A staff member has no county of their
 *   own: they keep the clock of the home they work at. The rule pack says
 *   which link carries that clock (link type "time_zone_from_target", e.g.
 *   Michigan's works_at), so nothing about homes or staff is written here
 *   (house rule 3).
 *
 *   Working it out from the CURRENT links each time, instead of copying the
 *   home's zone onto the staff record when it is saved, means that when a
 *   home's county is corrected, or a person moves to another home, their
 *   reminders follow at once with nothing to keep in step.
 *
 * WHEN A PERSON WORKS AT HOMES IN TWO ZONES
 *   Rare (Michigan has four Central-time counties), but possible. We pick
 *   the zone most of their current homes share; on a tie, the record's own
 *   saved zone if it is one of them, otherwise the earliest name in
 *   alphabetical order, so the answer never changes from run to run.
 */
import type { LoadedPack } from './rule-pack/loader.js';

/** The parts of a record this needs. */
export interface ZoneSubject {
  id: string;
  kind: string;
  time_zone: string;
}

/** The parts of a link this needs (a row of subject_links that is current today). */
export interface ZoneLink {
  from_subject_id: string;
  to_subject_id: string;
  link_type: string;
}

/**
 * effectiveTimeZone — the time zone a record's day and reminders follow.
 *
 * Takes:
 *   pack      the company's rule pack (says which link types carry a clock)
 *   subject   the record
 *   links     links that are current today (the caller drops ended ones)
 *   byId      every record of the company, by id, to look up link targets
 * Returns: an IANA zone name, e.g. "America/Menominee". Falls back to the
 * record's own saved zone when no clock-carrying link applies.
 */
export function effectiveTimeZone(
  pack: LoadedPack,
  subject: ZoneSubject,
  links: readonly ZoneLink[],
  byId: ReadonlyMap<string, ZoneSubject>,
): string {
  const linkTypes = pack.pack.link_types;
  const counts = new Map<string, number>();
  for (const link of links) {
    if (link.from_subject_id !== subject.id) continue;
    const def = linkTypes[link.link_type];
    if (!def?.time_zone_from_target || def.from !== subject.kind) continue;
    const target = byId.get(link.to_subject_id);
    if (!target || target.kind !== def.to) continue;
    counts.set(target.time_zone, (counts.get(target.time_zone) ?? 0) + 1);
  }
  if (counts.size === 0) return subject.time_zone;

  const most = Math.max(...counts.values());
  const tied = [...counts.entries()].filter(([, n]) => n === most).map(([zone]) => zone);
  if (tied.includes(subject.time_zone)) return subject.time_zone;
  return tied.sort()[0]!;
}
