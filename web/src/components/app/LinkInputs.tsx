/**
 * LinkInputs.tsx — tick boxes for a record's links, drawn from the rule
 * pack's link types (house rule 3: the pack decides which links exist,
 * e.g. a staff member "works_at" one or more homes; nothing here is
 * specific to one industry).
 *
 * Used by the "Add staff member" form on the list page and by the first
 * sign-in question "Do you also work in your homes?". Field names follow
 * actions.ts: a hidden linkset:<link_type> says "this form edits this kind
 * of link", and each ticked box is link:<link_type> = the target's id.
 */
import Link from 'next/link';
import { humanize } from '@/lib/format';
import type { LinkTypeDef } from '@/lib/pack-forms';
import { sectionByKind } from '@/lib/sections';

/** One record a link can point to (e.g. a home). */
export interface LinkTarget {
  id: string;
  kind: string;
  display_name: string;
  archived_at: string | null;
}

/**
 * LinkInputs — takes:
 *   linkTypes  the pack's link types that start from this kind of record,
 *              as [id, definition] pairs (e.g. [["works_at", {...}]])
 *   targets    the company's records (only current ones of the right kind
 *              are offered)
 *   preTicked  ids to tick in advance (optional; e.g. the only home there is)
 * Returns one group of tick boxes per link type, or a "add one first" note
 * when there is nothing to link to yet.
 */
export function LinkInputs({
  linkTypes,
  targets,
  preTicked = new Set<string>(),
}: {
  linkTypes: [string, LinkTypeDef][];
  targets: LinkTarget[];
  preTicked?: Set<string>;
}) {
  return (
    <>
      {linkTypes.map(([linkType, def]) => {
        const choices = targets.filter((t) => t.kind === def.to && !t.archived_at);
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
            {choices.length === 0 ? (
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
                {choices.map((t) => (
                  <label key={t.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name={`link:${linkType}`}
                      value={t.id}
                      defaultChecked={preTicked.has(t.id)}
                      className="size-4 rounded border-slate-300 text-brand"
                    />
                    {t.display_name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        );
      })}
    </>
  );
}
