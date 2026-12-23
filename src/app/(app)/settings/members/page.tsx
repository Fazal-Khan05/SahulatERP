import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card } from "@/components/page-parts";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { listBranches, listMembers, listPendingInvitations } from "@/modules/tenant/queries";
import { MEMBER_ROLES, ROLE_LABELS, areaChoices, can, limitsInWords, rolesToGive, type AreaLimits, type MemberRole } from "@/modules/tenant/rules";
import { changeMemberAction, inviteMemberAction, setMemberActiveAction } from "../actions";
import { InviteRole, SELECT } from "./area-fields";

export const metadata: Metadata = { title: "Members" };

export default function MembersPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Members />
    </Suspense>
  );
}

type Branch = { id: string; name: string };

/** The branches of a member. `everyBranch` is false for someone inviting from branches of their own. */
function BranchFields({ branchIds, branches, everyBranch = true }: { branchIds: string[] | null; branches: Branch[]; everyBranch?: boolean }) {
  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="mb-1.5 font-medium">Branches</legend>
      {everyBranch ? (
        <label className="flex items-center gap-2">
          <input type="radio" name="scope" value="all" defaultChecked={branchIds === null} />
          Every branch
        </label>
      ) : null}
      <label className="flex items-center gap-2">
        <input type="radio" name="scope" value="some" defaultChecked={branchIds !== null || !everyBranch} disabled={branches.length === 0} />
        Only these
      </label>
      {branches.map((branch) => (
        <label key={branch.id} className="ml-6 flex items-center gap-2">
          <input type="checkbox" name="branchIds" value={branch.id} defaultChecked={branchIds?.includes(branch.id) ?? false} />
          {branch.name}
        </label>
      ))}
      {everyBranch ? <span className="text-muted-foreground">An owner always has every branch.</span> : null}
    </fieldset>
  );
}

/** What the owner lowered for someone, under their role. */
function Limits({ role, limits }: { role: MemberRole; limits: AreaLimits | null }) {
  const words = limitsInWords(role, limits);
  return words.length > 0 ? <span className="block text-[13px] text-muted-foreground">{words.join(", ")}</span> : null;
}

async function Members() {
  const session = await requireTenant();
  const sees = can(session, "member.read");
  const invites = can(session, "member.invite");
  if (!sees && !invites) {
    return <p className="text-muted-foreground">Only an owner or an auditor can see the members.</p>;
  }

  // Changes belong to the owner; an auditor sees the members only; someone with the owner's tick sees only
  // the invitations they made.
  const manage = can(session, "member.manage");
  const [members, pending, branches] = await Promise.all([
    sees ? listMembers(session) : [],
    invites ? listPendingInvitations(session) : [],
    listBranches(session),
  ]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const scope = (ids: string[] | null) =>
    ids === null ? "Every branch" : ids.map((id) => branchName.get(id) ?? "Unknown branch").join(", ") || "No branch";
  const activeOwners = members.filter((m) => m.role === "owner" && m.active).length;

  return (
    <div className="flex flex-col gap-5">
      {sees ? (
        <Card title="Members">
          <p className="mb-2 text-sm text-muted-foreground">
            People who can sign in to {session.tenantName}.
            {manage ? " A change applies from the member's next click; a deactivated member can no longer open the company, and everything they did stays." : null}
          </p>
          <div className="overflow-x-auto">
            <table aria-label="Members" className="w-full text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Email</th>
                  <th className="py-2 pr-4 font-medium">Role</th>
                  <th className="py-2 pr-4 font-medium">Branches</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  {manage ? <th className="py-2 font-medium">Change</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y">
                {members.map((member) => {
                  const self = member.userId === session.userId;
                  const lastOwner = member.role === "owner" && member.active && activeOwners <= 1;
                  return (
                    <tr key={member.userId} data-testid={`member-${member.email}`} className="align-top">
                      <td className="py-2 pr-4">{member.email}</td>
                      <td className="py-2 pr-4" data-testid="member-role">
                        {ROLE_LABELS[member.role]}
                        <Limits role={member.role} limits={member.limits} />
                        {member.mayInvite ? <span className="block text-[13px] text-muted-foreground">May invite people</span> : null}
                      </td>
                      <td className="py-2 pr-4" data-testid="member-branches">{scope(member.branchIds)}</td>
                      <td className="py-2 pr-4" data-testid="member-status">{member.active ? "Active" : "Deactivated"}</td>
                      {manage ? (
                        <td className="py-2">
                          {self ? (
                            <span className="text-muted-foreground">You. Another owner can change you.</span>
                          ) : (
                            <div className="flex flex-col gap-2">
                              <details>
                                <summary className="cursor-pointer text-sm underline-offset-4 hover:underline">Role and branches</summary>
                                <div className="mt-2 max-w-sm">
                                  <ActionForm action={changeMemberAction.bind(null, member.userId)} submitLabel="Save">
                                    <div className="flex flex-col gap-1.5">
                                      <Label htmlFor={`m-${member.userId}-role`}>New role</Label>
                                      <select id={`m-${member.userId}-role`} name="role" required defaultValue={member.role} className={SELECT}>
                                        {MEMBER_ROLES.map((choice) => (
                                          <option key={choice} value={choice}>
                                            {ROLE_LABELS[choice]}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                    <BranchFields branchIds={member.branchIds} branches={branches} />
                                    {lastOwner ? <p className="text-sm text-muted-foreground">The only active owner stays an owner.</p> : null}
                                  </ActionForm>
                                </div>
                              </details>
                              {member.role === "owner" ? null : (
                                <Link href={`/settings/members/${member.userId}`} className="text-sm underline-offset-4 hover:underline">
                                  Permissions
                                </Link>
                              )}
                              {member.active ? (
                                lastOwner ? null : (
                                  <ActionForm action={setMemberActiveAction.bind(null, member.userId, false)} submitLabel="Deactivate" compact />
                                )
                              ) : (
                                <ActionForm action={setMemberActiveAction.bind(null, member.userId, true)} submitLabel="Let back in" compact />
                              )}
                            </div>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {pending.length > 0 ? (
        <Card title="Invitations waiting to be sent">
          <p className="mb-2 text-sm text-muted-foreground">Each is sent, by email from the sign-in service, the next time invitations are sent out.</p>
          <ul aria-label="Pending invitations" className="divide-y text-sm">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap gap-x-4 py-2.5">
                <span>{invitation.email}</span>
                <span className="text-muted-foreground">{[ROLE_LABELS[invitation.role], ...limitsInWords(invitation.role, invitation.limits)].join(", ")}</span>
                <span className="text-muted-foreground">{scope(invitation.branchIds)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {invites ? (
        <Card title={manage ? "Invite a member" : "Invite someone"} className="max-w-xl">
          {manage ? null : <p className="mb-4 text-sm text-muted-foreground">You can invite people to a role that does no more than yours. They never get more access than you have.</p>}
          <ActionForm action={inviteMemberAction} submitLabel="Invite">
            <Field label="Email" name="email" type="email" required />
            <InviteRole roles={rolesToGive(session.role).map((role) => ({ role, label: ROLE_LABELS[role], choices: areaChoices(role, null, session) }))} />
            <BranchFields branchIds={null} branches={branches} everyBranch={session.branchIds === null} />
          </ActionForm>
        </Card>
      ) : null}
    </div>
  );
}
