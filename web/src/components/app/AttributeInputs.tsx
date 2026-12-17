/**
 * AttributeInputs.tsx — form fields for a record's attributes, drawn from
 * the rule pack's attribute list (house rule 3: the pack decides which
 * attributes exist, e.g. a person's roles or whether a home is specially
 * certified; nothing here is specific to one industry).
 *
 * Field names follow lib/pack-forms.ts (attr:<name>), which reads them back.
 * Labels come from the pack's "label" when it gives one (e.g. "ZIP code").
 */
import { attrField, attributeLabel, valueLabel, type AttributeDef } from '@/lib/pack-forms';
import { inputClass } from './ui';

/**
 * AttributeInputs — takes the pack's attribute definitions and the current
 * values (empty for a new record), returns one field per attribute.
 */
export function AttributeInputs({ defs, values = {} }: { defs: Record<string, AttributeDef>; values?: Record<string, unknown> }) {
  return (
    <>
      {Object.entries(defs).map(([name, def]) => {
        const field = attrField(name);
        const current = values[name];
        if (def.type === 'list') {
          const chosen = new Set(Array.isArray(current) ? current.map(String) : []);
          return (
            <fieldset key={name}>
              <legend className="text-sm font-medium text-slate-700">
                {attributeLabel(name, def)}
                {/* The pack can say at least one must be ticked (e.g. staff roles). */}
                {def.required ? <span className="ml-1 font-normal text-rose-600">(pick at least one)</span> : null}
              </legend>
              <p className="text-xs text-slate-500">{def.description}</p>
              <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                {(def.values ?? []).map((v) => (
                  <label key={v} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name={field} value={v} defaultChecked={chosen.has(v)} className="size-4 rounded border-slate-300 text-brand" />
                    {valueLabel(v)}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        }
        if (def.type === 'boolean') {
          return (
            <label key={name} className="flex items-start gap-2 text-sm">
              <input type="checkbox" name={field} defaultChecked={current === true} className="mt-0.5 size-4 rounded border-slate-300 text-brand" />
              <span>
                <span className="font-medium text-slate-700">{attributeLabel(name, def)}</span>
                <span className="block text-xs text-slate-500">{def.description}</span>
              </span>
            </label>
          );
        }
        if (def.type === 'choice') {
          return (
            <label key={name} className="block">
              <span className="text-sm font-medium text-slate-700">
                {attributeLabel(name, def)}
                {def.required ? <span className="ml-1 font-normal text-rose-600">(required)</span> : null}
              </span>
              <select name={field} required={def.required} defaultValue={typeof current === 'string' ? current : ''} className={`mt-1 ${inputClass}`}>
                <option value="">Not set</option>
                {(def.values ?? []).map((v) => (
                  <option key={v} value={v}>
                    {valueLabel(v)}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-slate-500">{def.description}</span>
            </label>
          );
        }
        return (
          <label key={name} className="block">
            <span className="text-sm font-medium text-slate-700">
              {attributeLabel(name, def)}
              {def.required ? <span className="ml-1 font-normal text-rose-600">(required)</span> : null}
            </span>
            <input
              name={field}
              required={def.required}
              type={def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text'}
              defaultValue={current === undefined || current === null ? '' : String(current)}
              className={`mt-1 ${inputClass}`}
            />
            <span className="mt-1 block text-xs text-slate-500">{def.description}</span>
          </label>
        );
      })}
    </>
  );
}
