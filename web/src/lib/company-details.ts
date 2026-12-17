/**
 * company-details.ts — reads the optional company details (legal name,
 * phone, mailing address, rough number of homes) from a form, for the
 * sign-up step and the Settings page.
 *
 * The limits here match the database's checks on the companies table
 * (migration 20261221000000), so a typed answer that is too long is
 * trimmed to fit instead of failing to save.
 *
 * Kept free of Next.js and database code so tests/company-details.test.ts
 * can run it directly.
 */

/** The company's optional details, as columns of the companies table. null = not given. */
export interface CompanyDetails {
  legal_name: string | null;
  phone: string | null;
  mailing_street: string | null;
  mailing_city: string | null;
  mailing_region: string | null;
  mailing_postal_code: string | null;
  approx_location_count: number | null;
}

/** Each text field and its longest allowed length (same as the database). */
const TEXT_FIELDS: [keyof CompanyDetails, number][] = [
  ['legal_name', 160],
  ['phone', 40],
  ['mailing_street', 200],
  ['mailing_city', 100],
  ['mailing_region', 50],
  ['mailing_postal_code', 20],
];

/** The column names, for selecting them from the database. */
export const COMPANY_DETAIL_COLUMNS = [...TEXT_FIELDS.map(([f]) => f), 'approx_location_count'].join(', ');

/**
 * companyDetailsFromForm — takes the submitted form, returns the details
 * to save. Blank answers become null (not given). The number of homes must
 * be a whole number from 1 to 10,000; anything else is left out (null)
 * rather than blocking sign-up, since it is only a rough guide.
 */
export function companyDetailsFromForm(form: FormData): CompanyDetails {
  const out = {} as CompanyDetails;
  for (const [field, max] of TEXT_FIELDS) {
    const v = String(form.get(field) ?? '').trim().slice(0, max);
    (out as unknown as Record<string, string | null>)[field] = v === '' ? null : v;
  }
  const n = Number(String(form.get('approx_location_count') ?? '').trim());
  out.approx_location_count = Number.isInteger(n) && n >= 1 && n <= 10000 ? n : null;
  return out;
}
