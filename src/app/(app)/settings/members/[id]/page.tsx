import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { PageLoading } from "@/components/page-loading";
import { Card } from "@/components/page-parts";
import { requireTenant } from "@/lib/auth/session";
import { listMembers } from "@/modules/tenant/queries";
import { ROLE_LABELS, areaChoices, can, mayBeInviter } from "@/modules/tenant/rules";
import { setMemberAccessAction } from "../../actions";
import { AreaFields } from "../area-fields";

export const metadata: Metadata = { title: "Permissions" };

export default function PermissionsPage({ params }: PageProps<"/settings/members/[id]">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <Permissions params={params} />
    </Suspense>
  );
}

async function Permissions({ params }: Pick<PageProps<"/settings/members/[id]">, "params">) {
  const [session, { id }] = await Promise.all([requireTenant(), params]);
  if (!can(session, "member.manage")) {
    return <p className="text-muted-foreground">Only an owner can change what a person may see and do.</p>;
  }
  const member = (await listMembers(session)).find((m) => m.userId === id);
  if (!member) notFound();
  const stored = JSON.stringify([member.role, member.limits, member.mayInvite]);

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <Link href="/settings/members" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        Back to members
      </Link>
      <Card title={`Permissions of ${member.email}`} className="[overflow-wrap:anywhere]">
        {member.role === "owner" ? (
          <p className="text-sm text-muted-foreground">An owner can always do everything. To limit this person, first give them another role.</p>
        ) : (
          <>
            <p className="mb-4 text-sm text-muted-foreground">
              Their role is {ROLE_LABELS[member.role]}, and these are the areas it has. You can take an area away or make it view only. To give more, choose a wider role first.
            </p>
            <ActionForm action={setMemberAccessAction.bind(null, member.userId, member.role)} submitLabel="Save">
              {/* Drawn again after every change, so that the fields always show what is stored. */}
              <AreaFields key={`areas-${stored}`} idPrefix="area" choices={areaChoices(member.role, member.limits)} />
              {mayBeInviter(member.role) ? (
                <label key={`invite-${stored}`} className="flex items-start gap-2.5 text-sm">
                  <input type="checkbox" name="mayInvite" defaultChecked={member.mayInvite} className="mt-0.5 size-4" />
                  <span>
                    <span className="font-medium">May invite people</span>
                    <span className="mt-0.5 block text-[13px] text-muted-foreground">Only to a role that does no more than theirs, in their own branches, and never with more access than they have.</span>
                  </span>
                </label>
              ) : null}
            </ActionForm>
          </>
        )}
      </Card>
    </div>
  );
}
