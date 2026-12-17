/**
 * page.tsx (/app/settings) — company settings: the company's name (owners
 * can change it), who is in the company,
 * company-wide reminder emails, which rule pack is on, and whether
 * uploads are switched on (and if not, which settings are missing).
 */
import { requireMembership, canEdit } from '@/lib/data/workspace';
import { companyPack } from '@/lib/data/compliance';
import { formatMoment } from '@/lib/format';
import { documentSetup } from '@/lib/server/documents';
import { ActionForm } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/app/SubmitButton';
import { Card, CardHeader, EmptyState, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { getBrand } from '@/config/brand';
import { COMPANY_DETAIL_COLUMNS, type CompanyDetails } from '@/lib/company-details';
import { CompanyDetailsFields } from '@/components/app/CompanyDetailsFields';
import { addContact, removeContact, renameCompany, saveCompanyDetails, switchCompany } from '../actions';

/** SettingsPage — takes nothing, returns the settings page for the active company. */
export default async function SettingsPage() {
  const { session, membership } = await requireMembership();
  const editable = canEdit(membership.role);
  // Renaming is owners only (the database's companies_update policy).
  const isOwner = membership.role === 'owner';
  const chosen = await companyPack(session, membership.company_id);
  const setup = documentSetup();

  const [members, contacts, detailsRow] = await Promise.all([
    session.supabase.from('company_members').select('user_id, role, created_at').eq('company_id', membership.company_id).order('created_at'),
    session.supabase.from('notification_contacts').select('id, address, channel').eq('company_id', membership.company_id).is('subject_id', null),
    // The optional company details (legal name, phone, mailing address...).
    session.supabase.from('companies').select(COMPANY_DETAIL_COLUMNS).eq('id', membership.company_id).maybeSingle(),
  ]);
  const details = (detailsRow.data ?? {}) as Partial<CompanyDetails>;
  const locationsLabel = getBrand().app.sections[0]?.label.toLowerCase() ?? 'locations';

  return (
    <>
      <PageHeader title="Settings" description={membership.company_name} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Company name" description="Shown across your dashboard and on your workers' own pages." />
          <div className="p-5 text-sm">
            {isOwner ? (
              <ActionForm action={renameCompany} className="flex gap-2">
                {/* key resets the box to the saved name after a change. */}
                <input
                  key={membership.company_name}
                  name="name"
                  required
                  maxLength={120}
                  defaultValue={membership.company_name}
                  className={inputClass}
                  aria-label="Company name"
                />
                <SubmitButton variant="quiet">Save</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-slate-700">
                {membership.company_name}
                <span className="block text-xs text-slate-500">Only an owner can change the company name.</span>
              </p>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Company details" description="Optional. Owners can change these." />
          <div className="p-5 text-sm">
            {isOwner ? (
              <ActionForm action={saveCompanyDetails} className="space-y-4">
                <CompanyDetailsFields values={details} locationsLabel={locationsLabel} />
                <SubmitButton variant="quiet">Save details</SubmitButton>
              </ActionForm>
            ) : (
              <div className="space-y-1 text-slate-700">
                <p>Legal name: {details.legal_name ?? '—'}</p>
                <p>Phone: {details.phone ?? '—'}</p>
                <p>
                  Mailing address:{' '}
                  {[details.mailing_street, details.mailing_city, details.mailing_region, details.mailing_postal_code].filter(Boolean).join(', ') || '—'}
                </p>
                <p>
                  About how many {locationsLabel}: {details.approx_location_count ?? '—'}
                </p>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Rules in use" />
          <div className="space-y-2 p-5 text-sm text-slate-700">
            {chosen ? (
              <>
                <p className="font-medium">{chosen.pack.pack.pack.name}</p>
                <p>
                  Version {chosen.pack.pack.pack.version} ({chosen.pack.pack.pack.status}), last reviewed {chosen.pack.pack.pack.last_reviewed}.
                </p>
                <p className="break-all text-xs text-slate-500">Fingerprint {chosen.pack.hash}</p>
              </>
            ) : (
              <p>No rule pack turned on.</p>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Uploads" description="Secure storage, virus scanning and the date reader." />
          <div className="p-5 text-sm">
            {setup.ready ? (
              <Notice tone="success">Uploads are switched on.{setup.dateReader ? ' The automatic date reader is on.' : ' The automatic date reader is off; reviewers type the dates.'}</Notice>
            ) : (
              <Notice tone="info">
                Uploads are switched off until these settings are added to the website host: {setup.missing.join(', ')}. You can still record trainings from your own files.
              </Notice>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Company reminder emails" description="These addresses hear about every renewal in the company (for example the office)." />
          <div className="space-y-3 p-5 text-sm">
            {(contacts.data ?? []).length === 0 ? <p className="text-slate-500">None yet.</p> : null}
            {(contacts.data ?? []).map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2">
                <span>{c.address}</span>
                {editable ? (
                  <form action={removeContact}>
                    <input type="hidden" name="contact_id" value={c.id} />
                    <button className="text-xs text-slate-400 hover:text-rose-600">Remove</button>
                  </form>
                ) : null}
              </div>
            ))}
            {editable ? (
              <ActionForm action={addContact} className="flex gap-2">
                <input type="email" name="email" required placeholder="office@example.com" className={inputClass} aria-label="Email" />
                <SubmitButton variant="quiet">Add</SubmitButton>
              </ActionForm>
            ) : null}
            <p className="text-xs text-slate-500">Reminders go out at 30, 14, 7 and 1 days before, and on the day something lapses, once the daily reminder job is switched on.</p>
          </div>
        </Card>

        <Card>
          <CardHeader title="People with access" description="Owners and admins can change things; viewers can only look." />
          {(members.data ?? []).length === 0 ? (
            <EmptyState title="Only you" />
          ) : (
            <ul className="divide-y divide-slate-900/5 text-sm">
              {(members.data ?? []).map((m) => (
                <li key={m.user_id} className="flex items-center justify-between px-5 py-2.5">
                  <span>{m.user_id === session.userId ? `You (${session.email})` : 'Team member'}</span>
                  <span className="capitalize text-slate-500">
                    {m.role} · since {formatMoment(m.created_at as string)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="px-5 pb-4 text-xs text-slate-500">Adding office staff as admins or viewers is coming next.</p>
        </Card>

        {session.memberships.length > 1 ? (
          <Card>
            <CardHeader title="Switch company" />
            <form action={switchCompany} className="flex gap-2 p-5">
              <select name="company_id" defaultValue={membership.company_id} className={inputClass} aria-label="Company">
                {session.memberships.map((m) => (
                  <option key={m.company_id} value={m.company_id}>
                    {m.company_name} ({m.role})
                  </option>
                ))}
              </select>
              <SubmitButton variant="quiet">Switch</SubmitButton>
            </form>
          </Card>
        ) : null}
      </div>
    </>
  );
}
