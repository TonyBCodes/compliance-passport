/**
 * CompanyDetailsFields.tsx — the optional company detail boxes (legal
 * name, phone, mailing address, rough number of homes), shared by the
 * sign-up step and the Settings page so both always ask the same things.
 *
 * Field names match lib/company-details.ts, which reads them back.
 */
import type { CompanyDetails } from '@/lib/company-details';
import { Field, inputClass } from './ui';

/**
 * CompanyDetailsFields — takes the saved values (empty at sign-up) and
 * the brand's word for its locations (e.g. "homes" or "trucks"); returns
 * the boxes. Every box is optional.
 */
export function CompanyDetailsFields({ values, locationsLabel }: { values?: Partial<CompanyDetails>; locationsLabel: string }) {
  const v = values ?? {};
  return (
    <div className="space-y-4">
      <Field label="Legal name (optional)" hint="Only if it differs from the name above, e.g. the LLC name on your license.">
        <input name="legal_name" maxLength={160} defaultValue={v.legal_name ?? ''} className={inputClass} />
      </Field>
      <Field label="Business phone (optional)">
        <input name="phone" type="tel" maxLength={40} defaultValue={v.phone ?? ''} className={inputClass} autoComplete="tel" />
      </Field>
      <Field label="Mailing address (optional)" hint={`Your office address, not one of your ${locationsLabel}.`}>
        <input name="mailing_street" maxLength={200} defaultValue={v.mailing_street ?? ''} placeholder="Street" className={inputClass} autoComplete="street-address" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <input name="mailing_city" maxLength={100} defaultValue={v.mailing_city ?? ''} placeholder="City" aria-label="City" className={inputClass} autoComplete="address-level2" />
        <input name="mailing_region" maxLength={50} defaultValue={v.mailing_region ?? ''} placeholder="State" aria-label="State" className={inputClass} autoComplete="address-level1" />
        <input name="mailing_postal_code" maxLength={20} defaultValue={v.mailing_postal_code ?? ''} placeholder="ZIP code" aria-label="ZIP code" className={inputClass} autoComplete="postal-code" />
      </div>
      <Field label={`About how many ${locationsLabel}? (optional)`} hint="A rough number is fine. It helps us set things up for you.">
        <input name="approx_location_count" type="number" min={1} max={10000} step={1} defaultValue={v.approx_location_count ?? ''} className={inputClass} />
      </Field>
    </div>
  );
}
