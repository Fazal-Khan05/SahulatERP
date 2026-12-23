import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { PageLoading } from "@/components/page-loading";
import { Card, Empty } from "@/components/page-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireTenant } from "@/lib/auth/session";
import { listSalesTeam } from "@/modules/sales-team/queries";
import { onSalesTeam, personLabel, type SalesPerson } from "@/modules/sales-team/rules";
import { ROLE_LABELS, can } from "@/modules/tenant/rules";
import { addSalesPersonAction, offerSalesPersonAction, renameSalesPersonAction } from "./actions";

export const metadata: Metadata = { title: "Sales team" };

export default function SalesTeamPage({ searchParams }: PageProps<"/settings/sales-team">) {
  return (
    <Suspense fallback={<PageLoading />}>
      <SalesTeam searchParams={searchParams} />
    </Suspense>
  );
}

function status(person: SalesPerson): string {
  if (person.hasLeft) return "Has left";
  if (!person.active) return "Not offered";
  return person.offered ? "Offered" : "No longer signs in";
}

async function SalesTeam({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenant();
  if (!can(session.role, "sales_team.read")) return <p className="text-muted-foreground">Your role does not include the sales team.</p>;
  const [people, query] = await Promise.all([listSalesTeam(session), searchParams]);
  const manage = can(session.role, "sales_team.manage");
  const typed = typeof query.q === "string" ? query.q.trim() : "";
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const team = people.filter(onSalesTeam);
  const shown = team.filter((person) => words.every((word) => personLabel(person).toLowerCase().includes(word)));
  return (
    <div className="flex max-w-5xl flex-col gap-5">
      {manage ? (
        <Card title="Add a salesperson">
          <p className="mb-4 text-sm text-muted-foreground">
            They need no login and nothing here puts them on the payroll.
            {session.modules.payroll ? (
              <>
                {" "}
                Someone you pay is added on the{" "}
                <Link href="/payroll/employees" className="font-semibold text-primary hover:underline">
                  employee list
                </Link>{" "}
                instead, and appears here by themselves.
              </>
            ) : null}
          </p>
          <ActionForm action={addSalesPersonAction} submitLabel="Add salesperson">
            <div className="grid gap-4 sm:max-w-xl sm:grid-cols-[1fr_10rem]">
              <Field label="Name" name="name" required minLength={2} maxLength={120} autoComplete="off" />
              <Field label="Code" name="code" maxLength={20} autoComplete="off" placeholder="S-012" hint="Empty: the next number." />
            </div>
          </ActionForm>
        </Card>
      ) : null}
      <Card title="Sales team">
        <p className="mb-3 text-sm text-muted-foreground">Everyone a sale can be credited to, by code and name. Whoever has left stays on their old sales and keeps what they earned.</p>
        {team.length > 15 ? (
          <form method="get" className="mb-3 flex max-w-sm gap-2">
            <Input name="q" aria-label="Find a salesperson" placeholder="Name or code" defaultValue={typed} autoComplete="off" />
            <Button type="submit" variant="outline">
              Find
            </Button>
          </form>
        ) : null}
        {shown.length === 0 ? (
          <Empty>{typed === "" ? "Nobody yet." : "Nobody has that name or code."}</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table aria-label="Sales team" className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Code</th>
                  <th className="py-2 pr-4 font-medium">Name</th>
                  <th className="py-2 pr-4 font-medium">Signs in</th>
                  <th className="py-2 pr-4 font-medium">New sales</th>
                  {manage ? <th className="py-2 font-medium">Change</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y">
                {shown.map((person) => (
                  <tr key={person.id} data-testid={`salesperson-${person.code}`} className="align-top">
                    <td className="py-2 pr-4 whitespace-nowrap">{person.code}</td>
                    <td className="py-2 pr-4 font-medium">
                      {person.name}
                      {person.onPayroll ? <span className="block text-xs font-normal text-muted-foreground">On the employee list</span> : null}
                    </td>
                    <td className="py-2 pr-4">
                      {person.signsIn && person.role ? ROLE_LABELS[person.role] : <span className="text-muted-foreground">No</span>}
                      {person.signsIn && person.email ? <span className="block text-xs text-muted-foreground">{person.email}</span> : null}
                    </td>
                    <td className="py-2 pr-4" data-testid="salesperson-status">
                      {status(person)}
                    </td>
                    {manage ? (
                      <td className="py-2">
                        <div className="flex flex-wrap items-start gap-2">
                          {person.onPayroll ? null : (
                            <details>
                              <summary className="cursor-pointer py-1 text-sm underline-offset-4 hover:underline">Code and name</summary>
                              <div className="mt-2 w-56">
                                <ActionForm key={personLabel(person)} action={renameSalesPersonAction.bind(null, person.id)} submitLabel="Save">
                                  <Field id={`code-${person.id}`} label="New code" name="code" defaultValue={person.code} required maxLength={20} autoComplete="off" />
                                  <Field id={`name-${person.id}`} label="New name" name="name" defaultValue={person.name} required maxLength={120} autoComplete="off" />
                                </ActionForm>
                              </div>
                            </details>
                          )}
                          {person.hasLeft ? null : <ActionForm action={offerSalesPersonAction.bind(null, person.id, !person.active)} submitLabel={person.active ? "Stop offering" : "Offer again"} compact />}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
