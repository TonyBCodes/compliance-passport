/**
 * page.tsx (/app/settings) — company settings: the company's name (owners
 * can change it), who is in the company (owners invite admins and viewers
 * by a link they must accept, change their role, or remove them),
 * company-wide reminder emails, which rule pack is on, and whether
 * uploads are switched on (and if not, which settings are missing).
 */
import { requireMembership, canEdit } from '@/lib/data/workspace';
import { companyPack } from '@/lib/data/compliance';
import { formatMoment } from '@/lib/format';
import { documentSetup } from '@/lib/server/documents';
import { ActionForm } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/app/SubmitButton';
import { Card, CardHeader, inputClass, Notice, PageHeader } from '@/components/app/ui';
import { getBrand } from '@/config/brand';
import { COMPANY_DETAIL_COLUMNS, type CompanyDetails } from '@/lib/company-details';
import { CompanyDetailsFields } from '@/components/app/CompanyDetailsFields';
import {
  addContact,
  cancelTeamInvite,
  changeMemberRole,
  createTeamInvite,
  removeMember,
  renameCompany,
  saveCompanyDetails,
  switchCompany,
} from '../actions';
import { ContactList } from '@/components/app/ContactList';
import { TeamInviteForm } from '@/components/app/TeamInviteForm';
import { roleSentence } from '@engine-src/invites/team-invite-email';

/** One member as list_company_members returns it (owners only). */
interface TeamMember {
  user_id: string;
  email: string | null;
  role: 'owner' | 'admin' | 'viewer';
  joined_at: string;
  is_me: boolean;
}

/** One unaccepted team invite. */
interface PendingInvite {
  id: string;
  email: string;
  role: 'admin' | 'viewer';
  expires_at: string;
}

/** SettingsPage — takes nothing, returns the settings page for the active company. */
export default async function SettingsPage() {
  const { session, membership } = await requireMembership();
  const editable = canEdit(membership.role);
  // Renaming is owners only (the database's companies_update policy).
  const isOwner = membership.role === 'owner';
  const chosen = await companyPack(session, membership.company_id);
  const setup = documentSetup();

  const [members, contacts, detailsRow, team, pending] = await Promise.all([
    session.supabase.from('company_members').select('user_id, role, created_at').eq('company_id', membership.company_id).order('created_at'),
    session.supabase.from('notification_contacts').select('id, address, channel, confirmed_at, opted_out_at').eq('company_id', membership.company_id).is('subject_id', null),
    // The optional company details (legal name, phone, mailing address...).
    session.supabase.from('companies').select(COMPANY_DETAIL_COLUMNS).eq('id', membership.company_id).maybeSingle(),
    // Owners only: the team with emails, and invites not yet accepted. The
    // database refuses both for anyone else, so others skip the calls.
    isOwner ? session.supabase.rpc('list_company_members', { p_company: membership.company_id }) : Promise.resolve({ data: null }),
    isOwner
      ? session.supabase
          .from('company_invites')
          .select('id, email, role, expires_at')
          .eq('company_id', membership.company_id)
          .is('accepted_at', null)
          .gt('expires_at', new Date().toISOString())
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: null }),
  ]);
  const teamMembers = (team.data ?? []) as TeamMember[];
  const pendingInvites = (pending.data ?? []) as PendingInvite[];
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
            <ContactList contacts={contacts.data ?? []} editable={editable} />
            {editable ? (
              <ActionForm action={addContact} className="flex gap-2">
                <input type="email" name="email" required placeholder="office@example.com" className={inputClass} aria-label="Email" />
                <SubmitButton variant="quiet">Add</SubmitButton>
              </ActionForm>
            ) : null}
            <p className="text-xs text-slate-500">
              Each address gets one email a day listing what is due: 30, 14, 7 and 1 days before, and on the day something lapses, sent in the
              morning in each home&rsquo;s time zone. An address that is not one of your company&rsquo;s logins must confirm first; we email it a link.
            </p>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Team"
            description="People who can open this company's dashboard. Owners and admins can change things; viewers can only look."
          />
          {isOwner ? (
            <div className="grid gap-6 p-5 text-sm lg:grid-cols-2">
              <div className="space-y-4">
                <ul className="divide-y divide-slate-900/5">
                  {teamMembers.map((m) => (
                    <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <span className="min-w-0">
                        <span className="block truncate">{m.is_me ? `You (${m.email ?? session.email})` : (m.email ?? 'Team member')}</span>
                        <span className="text-xs text-slate-500">since {formatMoment(m.joined_at)}</span>
                      </span>
                      {m.role === 'owner' ? (
                        <span className="text-slate-500">Owner</span>
                      ) : (
                        <span className="flex items-center gap-3">
                          {/* Switch admin <-> viewer. */}
                          <ActionForm action={changeMemberRole} className="flex items-center gap-2">
                            <input type="hidden" name="user_id" value={m.user_id} />
                            <input type="hidden" name="role" value={m.role === 'admin' ? 'viewer' : 'admin'} />
                            <span className="capitalize text-slate-500">{m.role}</span>
                            <SubmitButton variant="quiet" busy="Saving…">
                              Make {m.role === 'admin' ? 'viewer' : 'admin'}
                            </SubmitButton>
                          </ActionForm>
                          <form action={removeMember}>
                            <input type="hidden" name="user_id" value={m.user_id} />
                            <button className="text-xs text-slate-400 hover:text-rose-600">Remove</button>
                          </form>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {pendingInvites.length > 0 ? (
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Invited, not accepted yet</p>
                    <ul className="divide-y divide-slate-900/5">
                      {pendingInvites.map((i) => (
                        <li key={i.id} className="flex items-center justify-between gap-2 py-2">
                          <span className="min-w-0">
                            <span className="block truncate">{i.email}</span>
                            <span className="text-xs text-slate-500">
                              <span className="capitalize">{i.role}</span> · link works until {formatMoment(i.expires_at)}
                            </span>
                          </span>
                          <form action={cancelTeamInvite}>
                            <input type="hidden" name="invite_id" value={i.id} />
                            <button className="text-xs text-slate-400 hover:text-rose-600">Cancel</button>
                          </form>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              <div>
                <p className="mb-3 font-medium text-slate-800">Invite someone</p>
                <TeamInviteForm action={createTeamInvite} roleHints={{ admin: roleSentence('admin'), viewer: roleSentence('viewer') }} />
              </div>
            </div>
          ) : (
            <>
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
              <p className="px-5 pb-4 text-xs text-slate-500">Only an owner can invite people or change who has access.</p>
            </>
          )}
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
