import type { Metadata } from "next";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card } from "@/components/page-parts";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { listBranches, listMembers, listPendingInvitations } from "@/modules/tenant/queries";
import { MEMBER_ROLES, ROLE_LABELS, can, type MemberRole } from "@/modules/tenant/rules";
import { changeMemberAction, inviteMemberAction, setMemberActiveAction } from "../actions";

export const metadata: Metadata = { title: "Members" };

const SELECT = "h-8 rounded-lg border border-input bg-card px-2 text-sm";

export default function MembersPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Members />
    </Suspense>
  );
}

/** The role and branch fields, shared by the invitation and by a change to a member. */
function RoleAndBranches({ idPrefix, role, branchIds, branches, roleLabel = "Role" }: { idPrefix: string; role: MemberRole | ""; branchIds: string[] | null; branches: { id: string; name: string }[]; roleLabel?: string }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idPrefix}-role`}>{roleLabel}</Label>
        <select id={`${idPrefix}-role`} name="role" required defaultValue={role} className={SELECT}>
          <option value="" disabled>
            Choose a role
          </option>
          {MEMBER_ROLES.map((choice) => (
            <option key={choice} value={choice}>
              {ROLE_LABELS[choice]}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1.5 font-medium">Branches</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="scope" value="all" defaultChecked={branchIds === null} />
          Every branch
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="scope" value="some" defaultChecked={branchIds !== null} disabled={branches.length === 0} />
          Only these
        </label>
        {branches.map((branch) => (
          <label key={branch.id} className="ml-6 flex items-center gap-2">
            <input type="checkbox" name="branchIds" value={branch.id} defaultChecked={branchIds?.includes(branch.id) ?? false} />
            {branch.name}
          </label>
        ))}
        <span className="text-muted-foreground">An owner always has every branch.</span>
      </fieldset>
    </>
  );
}

async function Members() {
  const session = await requireTenant();
  if (!can(session.role, "member.read")) {
    return <p className="text-muted-foreground">Only an owner or an auditor can see the members.</p>;
  }

  // Invitations and changes belong to the owner; an auditor sees the members only.
  const manage = can(session.role, "member.manage");
  const [members, pending, branches] = await Promise.all([
    listMembers(session),
    can(session.role, "member.invite") ? listPendingInvitations(session) : [],
    listBranches(session),
  ]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const scope = (ids: string[] | null) =>
    ids === null ? "Every branch" : ids.map((id) => branchName.get(id) ?? "Unknown branch").join(", ") || "No branch";
  const activeOwners = members.filter((m) => m.role === "owner" && m.active).length;

  return (
    <div className="flex flex-col gap-5">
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
                    <td className="py-2 pr-4" data-testid="member-role">{ROLE_LABELS[member.role]}</td>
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
                                  <RoleAndBranches idPrefix={`m-${member.userId}`} role={member.role} branchIds={member.branchIds} branches={branches} roleLabel="New role" />
                                  {lastOwner ? <p className="text-sm text-muted-foreground">The only active owner stays an owner.</p> : null}
                                </ActionForm>
                              </div>
                            </details>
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

      {pending.length > 0 ? (
        <Card title="Invitations waiting to be sent">
          <p className="mb-2 text-sm text-muted-foreground">Each is sent, by email from the sign-in service, the next time invitations are sent out.</p>
          <ul aria-label="Pending invitations" className="divide-y text-sm">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap gap-x-4 py-2.5">
                <span>{invitation.email}</span>
                <span className="text-muted-foreground">{ROLE_LABELS[invitation.role]}</span>
                <span className="text-muted-foreground">{scope(invitation.branchIds)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {can(session.role, "member.invite") ? (
        <Card title="Invite a member" className="max-w-xl">
          <ActionForm action={inviteMemberAction} submitLabel="Invite">
            <Field label="Email" name="email" type="email" required />
            <RoleAndBranches idPrefix="invite" role="" branchIds={null} branches={branches} />
          </ActionForm>
        </Card>
      ) : null}
    </div>
  );
}
