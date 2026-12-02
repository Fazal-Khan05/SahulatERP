import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/field";
import { Card, Empty, PageHead } from "@/components/page-parts";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { requireTenant } from "@/lib/auth/session";
import { todayIso } from "@/lib/format";
import { formatAmount } from "@/lib/money";
import { listCashBankAccounts } from "@/modules/cash-bank/queries";
import { formatIsoDate, isIsoDate } from "@/modules/currencies/rules";
import { getAsset, getJournalLines, getRegister, getUnregistered, listAssets, listCategories, listCategoryAccounts, listRunnableMonths, listRuns, listUnregistered } from "@/modules/fixed-assets/queries";
import { monthlyDepreciation, sourceWord, takesDepreciationBefore } from "@/modules/fixed-assets/rules";
import { periodName } from "@/modules/numbering/rules";
import { can } from "@/modules/tenant/rules";
import { listBranches } from "@/modules/tenant/queries";
import { addCategoryAction, addUsualCategoriesAction, cancelRunAction, disposeAssetAction, registerAssetAction, removeAssetAction, runDepreciationAction } from "./actions";

// Fixed assets (batch G): the register, putting a purchase on it, the categories, the monthly
// depreciation, an asset's own page with its disposal, and the register report.

type Session = Awaited<ReturnType<typeof requireTenant>>;
type Search = Promise<Record<string, string | string[] | undefined>>;
const SELECT = "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const money = (value: Decimal) => formatAmount(value);

const closed = (session: Session) =>
  !can(session.role, "fixed_asset.read")
    ? "Only an owner, an accountant or an auditor can see the fixed assets."
    : session.branchIds !== null
      ? "The fixed assets are kept by someone who works in every branch."
      : null;

function Shut({ title, why }: { title: string; why: string }) {
  return (
    <>
      <PageHead title={title} />
      <p className="text-muted-foreground">{why}</p>
    </>
  );
}

function AssetNav({ here }: { here: "register" | "depreciation" | "categories" | "report" }) {
  const tab = (key: typeof here, href: string, label: string) => (
    <Link
      href={href}
      aria-current={key === here ? "page" : undefined}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium ${key === here ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"}`}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Fixed assets" className="mb-4 flex flex-wrap gap-1">
      {tab("register", "/fixed-assets", "Assets")}
      {tab("depreciation", "/fixed-assets/depreciation", "Depreciation")}
      {tab("categories", "/fixed-assets/categories", "Categories")}
      {tab("report", "/fixed-assets/register", "Register report")}
    </nav>
  );
}

const STATUS: Record<string, string> = { active: "In use", disposed: "Gone", removed: "Taken off" };

// ── The register ────────────────────────────────────────────────────────────────────────────────

export async function AssetsScreen() {
  const session = await requireTenant();
  const why = closed(session);
  if (why) return <Shut title="Fixed assets" why={why} />;
  const manager = can(session.role, "fixed_asset.manage");
  const [assets, waiting, categories] = await Promise.all([listAssets(session), listUnregistered(session), listCategories(session)]);
  return (
    <>
      <PageHead title="Fixed assets" sub="What the company owns and uses for years, each depreciated a little every month." />
      <AssetNav here="register" />
      <div className="flex max-w-5xl flex-col gap-5">
        {categories.length === 0 ? (
          <Card>
            <p className="text-sm">
              Start with the categories: each names where the assets&apos; cost stands and where their depreciation goes.{" "}
              <Link href="/fixed-assets/categories" className="font-medium underline-offset-4 hover:underline">
                Set up categories
              </Link>
            </p>
          </Card>
        ) : null}
        {categories.length > 0 ? (
          <Card title="Waiting for the register">
            <p className="mb-2 text-sm text-muted-foreground">
              Purchases whose cost is in the books on a category&apos;s cost account but not yet on the register: a supplier bill&apos;s line, money out,
              the opening balances, or a journal.
            </p>
            {waiting.length === 0 ? (
              <Empty>Nothing waiting.</Empty>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label="Waiting for the register" className="w-full min-w-[640px] text-left text-sm">
                  <thead className="border-b text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-4 font-medium">Date</th>
                      <th className="py-2 pr-4 font-medium">From</th>
                      <th className="py-2 pr-4 font-medium">Account</th>
                      <th className="py-2 pr-4 text-right font-medium">Not on the register</th>
                      <th className="py-2 font-medium" />
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {waiting.map((row) => (
                      <tr key={`${row.journalId}-${row.accountId}`}>
                        <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(row.date)}</td>
                        <td className="py-2 pr-4">
                          {sourceWord(row.sourceType)} {row.number ?? ""}
                          {row.memo ? <span className="text-muted-foreground"> · {row.memo}</span> : null}
                        </td>
                        <td className="py-2 pr-4">{row.account}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{money(row.left)}</td>
                        <td className="py-2 text-right">
                          {manager ? (
                            <Link href={`/fixed-assets/new?journal=${row.journalId}&account=${row.accountId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                              Put on the register
                            </Link>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        ) : null}
        <Card title="The register">
          {assets.length === 0 ? (
            <Empty>No asset on the register yet.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table aria-label="Fixed assets" className="w-full min-w-[760px] text-left text-sm">
                <thead className="border-b text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Asset</th>
                    <th className="py-2 pr-4 font-medium">Category</th>
                    <th className="py-2 pr-4 font-medium">Bought</th>
                    <th className="py-2 pr-4 text-right font-medium">Cost</th>
                    <th className="py-2 pr-4 text-right font-medium">Depreciation</th>
                    <th className="py-2 pr-4 text-right font-medium">Book value</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {assets.map((asset) => (
                    <tr key={asset.id} className={asset.status === "active" ? undefined : "text-muted-foreground"}>
                      <td className="py-2 pr-4">
                        <Link href={`/fixed-assets/${asset.id}`} className="font-medium underline-offset-4 hover:underline">
                          {asset.name}
                        </Link>
                        {asset.branch ? <span className="text-muted-foreground"> · {asset.branch}</span> : null}
                      </td>
                      <td className="py-2 pr-4">{asset.category}</td>
                      <td className="py-2 pr-4 whitespace-nowrap">{formatIsoDate(asset.boughtOn)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{money(asset.cost)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{money(asset.accumulated)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{asset.status === "active" ? money(asset.bookValue) : ""}</td>
                      <td className="py-2">{STATUS[asset.status]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

// ── Putting a purchase on the register ──────────────────────────────────────────────────────────

export async function NewAssetScreen({ searchParams }: { searchParams: Search }) {
  const session = await requireTenant();
  const why = closed(session) ?? (can(session.role, "fixed_asset.manage") ? null : "Only an owner or an accountant puts an asset on the register.");
  if (why) return <Shut title="Put an asset on the register" why={why} />;
  const raw = await searchParams;
  const source = await getUnregistered(session, one(raw.journal) ?? "", one(raw.account) ?? "");
  if (!source) notFound();
  const [categories, branches] = await Promise.all([listCategories(session), listBranches(session)]);
  const fitting = categories.filter((c) => c.costAccountId === source.accountId);
  const before = takesDepreciationBefore(source.sourceType);
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/fixed-assets" className="text-muted-foreground underline-offset-4 hover:underline">
          Fixed assets
        </Link>
      </p>
      <PageHead
        title="Put an asset on the register"
        sub={`From ${sourceWord(source.sourceType)} ${source.number ?? ""} of ${formatIsoDate(source.date)}: ${money(source.left)} on ${source.account} is not on the register yet.`}
      />
      <div className="flex max-w-3xl flex-col gap-5">
        <Card>
          <ActionForm action={registerAssetAction} submitLabel="Put on the register">
            <input type="hidden" name="clientKey" value={randomUUID()} />
            <input type="hidden" name="sourceJournalId" value={source.journalId} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" name="name" maxLength={120} autoComplete="off" required hint="Such as Suzuki Bolan LEA-1234 or Dell laptop for accounts." />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="categoryId">Category</Label>
                <select id="categoryId" name="categoryId" className={SELECT} required defaultValue={fitting.length === 1 ? fitting[0].id : ""}>
                  {fitting.length === 1 ? null : <option value="">Choose a category</option>}
                  {fitting.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Bought on" name="boughtOn" type="date" defaultValue={source.date} required />
              <Field label="Cost" name="cost" inputMode="decimal" autoComplete="off" defaultValue={source.left.toFixed(2)} required />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="branchId">Branch</Label>
                <select id="branchId" name="branchId" className={SELECT} defaultValue="">
                  <option value="">The whole company</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Useful life (months)" name="lifeMonths" inputMode="numeric" autoComplete="off" required hint="60 for five years." />
              <Field label="Worth at the end" name="residual" inputMode="decimal" autoComplete="off" hint="Residual value; blank for nothing." />
              {before ? <Field label="Depreciation already charged" name="depreciationBefore" inputMode="decimal" autoComplete="off" hint="In the books before it came here; blank for none." /> : null}
            </div>
            <p className="text-sm text-muted-foreground">
              Depreciated straight line every month, from the month it was bought or came into the books, whichever is later, down to what it will be worth at the end.
            </p>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}

// ── One asset ───────────────────────────────────────────────────────────────────────────────────

export async function AssetScreen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireTenant();
  const why = closed(session);
  if (why) return <Shut title="Fixed asset" why={why} />;
  const asset = await getAsset(session, (await params).id);
  if (!asset) notFound();
  const manager = can(session.role, "fixed_asset.manage");
  const accounts = manager && asset.status === "active" ? (await listCashBankAccounts(session)).filter((a) => !a.archived) : [];
  const monthly = monthlyDepreciation({ cost: asset.cost, residual: asset.residual, lifeMonths: asset.lifeMonths, depreciationBefore: asset.depreciationBefore, startsOn: asset.startsOn });
  const charged = asset.charges.some((c) => c.status === "posted");
  return (
    <>
      <p className="mb-2 text-sm">
        <Link href="/fixed-assets" className="text-muted-foreground underline-offset-4 hover:underline">
          Fixed assets
        </Link>
      </p>
      <PageHead title={asset.name} sub={`${asset.category}${asset.branch ? `, ${asset.branch}` : ""}. Bought ${formatIsoDate(asset.boughtOn)}.`} />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3" data-testid="asset-figures">
            <div>
              <dt className="text-muted-foreground">Cost</dt>
              <dd className="font-medium tabular-nums">{money(asset.cost)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Depreciation to date</dt>
              <dd className="font-medium tabular-nums" data-testid="asset-accumulated">
                {money(asset.accumulated)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Book value</dt>
              <dd className="font-medium tabular-nums">{asset.status === "active" ? money(asset.bookValue) : "Gone"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Useful life</dt>
              <dd>{asset.lifeMonths} months, worth {money(asset.residual)} at the end</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">A month&apos;s depreciation</dt>
              <dd className="tabular-nums">{money(monthly.toDecimalPlaces(2))}, from {periodName(asset.startsOn)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">In the books by</dt>
              <dd>
                {sourceWord(asset.source.sourceType)} {asset.source.number ?? ""} of {formatIsoDate(asset.source.date)}
                {asset.depreciationBefore.isZero() ? "" : `, with ${money(asset.depreciationBefore)} depreciation before`}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-sm" data-testid="asset-status">
            {STATUS[asset.status]}.{asset.removeReason ? ` ${asset.removeReason}` : ""}
          </p>
        </Card>

        <Card title="Depreciation charged">
          {asset.charges.length === 0 ? (
            <Empty>None yet.</Empty>
          ) : (
            <table aria-label="Depreciation charged" className="w-full max-w-xl text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Month</th>
                  <th className="py-2 pr-4 font-medium">Run</th>
                  <th className="py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {asset.charges.map((c) => (
                  <tr key={`${c.number}`} className={c.status === "posted" ? undefined : "text-muted-foreground line-through"}>
                    <td className="py-2 pr-4">{periodName(c.month)}</td>
                    <td className="py-2 pr-4">{c.number}</td>
                    <td className="py-2 text-right tabular-nums">{money(c.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        {asset.disposal ? (
          <Card title={asset.disposal.kind === "sold" ? "Sold" : "Written off"}>
            <p className="text-sm" data-testid="asset-disposal">
              {asset.disposal.number} on {formatIsoDate(asset.disposal.date)}: {asset.disposal.kind === "sold" ? `sold for ${money(asset.disposal.proceeds)}, ` : ""}
              depreciation to that day {money(asset.disposal.accumulated)}, {asset.disposal.gain.isNegative() ? "a loss of " : "a gain of "}
              {money(asset.disposal.gain.abs())}.{asset.disposal.memo ? ` ${asset.disposal.memo}` : ""}
            </p>
          </Card>
        ) : null}

        {manager && asset.status === "active" ? (
          <Card title="Sold or written off">
            <p className="mb-3 text-sm text-muted-foreground">
              Its cost and depreciation leave the books, and the difference from what it was sold for is a gain or a loss. It is not depreciated in the month
              it goes; depreciation due up to the month before and not yet charged is charged with it.
            </p>
            <ActionForm action={disposeAssetAction.bind(null, asset.id)} submitLabel="Record">
              <input type="hidden" name="clientKey" value={randomUUID()} />
              <fieldset className="flex flex-wrap gap-4 text-sm">
                <legend className="mb-1 font-medium">What happened</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" name="kind" value="sold" defaultChecked /> Sold
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="kind" value="written_off" /> Written off (scrapped, lost, stolen)
                </label>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Date" name="date" type="date" defaultValue={todayIso(new Date())} required />
                <Field label="Sold for" name="proceeds" inputMode="decimal" autoComplete="off" hint="Blank when written off." />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="moneyAccountId">Into</Label>
                  <select id="moneyAccountId" name="moneyAccountId" className={SELECT} defaultValue="">
                    <option value="">Choose a cash or bank account</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <Field label="Note" name="memo" maxLength={300} autoComplete="off" />
            </ActionForm>
          </Card>
        ) : null}

        {manager && asset.status === "active" && !charged ? (
          <Card title="Take off the register">
            <p className="mb-3 text-sm text-muted-foreground">For an asset put on the register by mistake, before any depreciation. Nothing is posted.</p>
            <ActionForm action={removeAssetAction.bind(null, asset.id)} submitLabel="Take off the register">
              <Field label="Why" name="reason" maxLength={300} autoComplete="off" required />
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}

// ── Depreciation ────────────────────────────────────────────────────────────────────────────────

export async function DepreciationScreen() {
  const session = await requireTenant();
  const why = closed(session);
  if (why) return <Shut title="Depreciation" why={why} />;
  const manager = can(session.role, "fixed_asset.manage");
  const today = todayIso(new Date());
  const [runs, months] = await Promise.all([listRuns(session), manager ? listRunnableMonths(session, today) : []]);
  const latest = runs.find((run) => run.status === "posted") ?? null;
  const latestLines = latest ? await getJournalLines(session, latest.journalId) : [];
  return (
    <>
      <PageHead title="Depreciation" sub="Once a month, one journal for every asset: the month's depreciation to expense, built up against each category's cost." />
      <AssetNav here="depreciation" />
      <div className="flex max-w-4xl flex-col gap-5">
        {manager ? (
          <Card title="Run a month">
            {months.length === 0 ? (
              <Empty>No month to run: each month that has ended and is open has been run.</Empty>
            ) : (
              <ActionForm action={runDepreciationAction} submitLabel="Run depreciation">
                <div className="flex max-w-xs flex-col gap-1.5">
                  <Label htmlFor="month">Month</Label>
                  <select id="month" name="month" className={SELECT} defaultValue={months[0]}>
                    {months.map((m) => (
                      <option key={m} value={m}>
                        {periodName(m)}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="text-sm text-muted-foreground">Run each month before it is locked. A month is run once; an asset put on the register late is caught up.</p>
              </ActionForm>
            )}
          </Card>
        ) : null}
        <Card title="Months run">
          {runs.length === 0 ? (
            <Empty>No month run yet.</Empty>
          ) : (
            <table aria-label="Depreciation runs" className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Month</th>
                  <th className="py-2 pr-4 font-medium">Number</th>
                  <th className="py-2 pr-4 text-right font-medium">Assets</th>
                  <th className="py-2 pr-4 text-right font-medium">Depreciation</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {runs.map((run) => (
                  <tr key={run.id} className={run.status === "posted" ? undefined : "text-muted-foreground"}>
                    <td className="py-2 pr-4">{periodName(run.month)}</td>
                    <td className="py-2 pr-4">{run.number}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{run.assets}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{money(run.total)}</td>
                    <td className="py-2">{run.status === "posted" ? "Posted" : `Cancelled: ${run.cancelReason}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {latest && latestLines.length > 0 ? (
          <Card title={`In the books: ${latest.number}`}>
            <table aria-label={`Journal ${latest.number}`} className="w-full max-w-2xl text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Account</th>
                  <th className="py-2 pr-4 text-right font-medium">Debit</th>
                  <th className="py-2 text-right font-medium">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {latestLines.map((line, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-4">{line.account}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{line.debit.isZero() ? "" : money(line.debit)}</td>
                    <td className="py-2 text-right tabular-nums">{line.credit.isZero() ? "" : money(line.credit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
        {manager && latest ? (
          <Card title={`Cancel ${periodName(latest.month)}`}>
            <p className="mb-3 text-sm text-muted-foreground">The latest month only, while it is open: its journal is reversed, and the month can be run again.</p>
            <ActionForm action={cancelRunAction.bind(null, latest.id)} submitLabel={`Cancel ${latest.number}`}>
              <Field label="Why" name="reason" maxLength={300} autoComplete="off" required />
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}

// ── Categories ──────────────────────────────────────────────────────────────────────────────────

export async function CategoriesScreen() {
  const session = await requireTenant();
  const why = closed(session);
  if (why) return <Shut title="Asset categories" why={why} />;
  const manager = can(session.role, "fixed_asset.manage");
  const [categories, accounts] = await Promise.all([listCategories(session), manager ? listCategoryAccounts(session) : { assets: [], expenses: [] }]);
  return (
    <>
      <PageHead title="Asset categories" sub="Each kind of asset names where its cost stands, where its depreciation builds up, and the expense depreciation is." />
      <AssetNav here="categories" />
      <div className="flex max-w-4xl flex-col gap-5">
        <Card>
          {categories.length === 0 ? (
            <Empty>No category yet.</Empty>
          ) : (
            <table aria-label="Asset categories" className="w-full min-w-[620px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Category</th>
                  <th className="py-2 pr-4 font-medium">Cost</th>
                  <th className="py-2 pr-4 font-medium">Accumulated depreciation</th>
                  <th className="py-2 font-medium">Depreciation expense</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {categories.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-4 font-medium">{c.name}</td>
                    <td className="py-2 pr-4">{c.cost}</td>
                    <td className="py-2 pr-4">{c.accumulated}</td>
                    <td className="py-2">{c.expense}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {manager ? (
            <div className="mt-4">
              <ActionForm action={addUsualCategoriesAction} submitLabel="Add the usual three" compact />
              <p className="mt-1 text-xs text-muted-foreground">Furniture and fixtures, Office equipment and computers, Vehicles: on 1510, 1520 and 1530, with 1590 and 5320.</p>
            </div>
          ) : null}
        </Card>
        {manager ? (
          <Card title="Add a category">
            <ActionForm action={addCategoryAction} submitLabel="Add category">
              <Field label="Name" name="name" maxLength={80} autoComplete="off" required />
              <div className="grid gap-4 sm:grid-cols-3">
                {(
                  [
                    ["costAccountId", "Cost account", accounts.assets],
                    ["accumulatedAccountId", "Accumulated depreciation", accounts.assets],
                    ["expenseAccountId", "Depreciation expense", accounts.expenses],
                  ] as const
                ).map(([name, label, options]) => (
                  <div key={name} className="flex flex-col gap-1.5">
                    <Label htmlFor={name}>{label}</Label>
                    <select id={name} name={name} className={SELECT} required defaultValue="">
                      <option value="">Choose</option>
                      {options.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}

// ── The register report ─────────────────────────────────────────────────────────────────────────

export async function RegisterReportScreen({ searchParams }: { searchParams: Search }) {
  const session = await requireTenant();
  const why = closed(session);
  if (why) return <Shut title="Fixed asset register" why={why} />;
  const asked = one((await searchParams).asAt);
  const asAt = isIsoDate(asked) ? asked : todayIso(new Date());
  const report = await getRegister(session, asAt);
  return (
    <>
      <PageHead title="Fixed asset register" sub={`Every asset in use at the end of ${formatIsoDate(asAt)}, by category, against the ledger.`} />
      <AssetNav here="report" />
      <div className="flex max-w-5xl flex-col gap-5">
        <form method="get" className="flex flex-wrap items-end gap-2">
          <Field label="As at" name="asAt" type="date" defaultValue={asAt} />
          <button type="submit" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Show
          </button>
        </form>
        <Card>
          <div className="overflow-x-auto">
            <table aria-label="Fixed asset register" className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Asset</th>
                  <th className="py-2 pr-4 font-medium">Bought</th>
                  <th className="py-2 pr-4 text-right font-medium">Cost</th>
                  <th className="py-2 pr-4 text-right font-medium">Depreciation</th>
                  <th className="py-2 text-right font-medium">Book value</th>
                </tr>
              </thead>
              {report.categories.length === 0 ? (
                <tbody>
                  <tr>
                    <td colSpan={5} className="py-3 text-muted-foreground">
                      No asset in use on that day.
                    </td>
                  </tr>
                </tbody>
              ) : null}
              {report.categories.map((category) => (
                <tbody key={category.category} className="border-b">
                  <tr>
                    <th colSpan={5} scope="rowgroup" className="pt-3 pb-1 text-left font-bold">
                      {category.category}
                    </th>
                  </tr>
                  {category.assets.map((asset) => (
                    <tr key={asset.id}>
                      <td className="py-1 pr-4">
                        <Link href={`/fixed-assets/${asset.id}`} className="underline-offset-4 hover:underline">
                          {asset.name}
                        </Link>
                        {asset.branch ? <span className="text-muted-foreground"> · {asset.branch}</span> : null}
                      </td>
                      <td className="py-1 pr-4 whitespace-nowrap">{formatIsoDate(asset.boughtOn)}</td>
                      <td className="py-1 pr-4 text-right tabular-nums">{money(asset.cost)}</td>
                      <td className="py-1 pr-4 text-right tabular-nums">{money(asset.accumulated)}</td>
                      <td className="py-1 text-right tabular-nums">{money(asset.bookValue)}</td>
                    </tr>
                  ))}
                  <tr className="font-medium">
                    <td className="py-1 pr-4" colSpan={2}>
                      Total {category.category}
                    </td>
                    <td className="py-1 pr-4 text-right tabular-nums">{money(category.cost)}</td>
                    <td className="py-1 pr-4 text-right tabular-nums">{money(category.accumulated)}</td>
                    <td className="py-1 text-right tabular-nums">{money(category.bookValue)}</td>
                  </tr>
                </tbody>
              ))}
              <tbody>
                <tr className="font-bold" data-testid="register-total">
                  <td className="py-2 pr-4" colSpan={2}>
                    The register
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">{money(report.cost)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{money(report.accumulated)}</td>
                  <td className="py-2 text-right tabular-nums">{money(report.bookValue)}</td>
                </tr>
                <tr data-testid="register-books">
                  <td className="py-1 pr-4" colSpan={2}>
                    In the ledger, on the categories&apos; accounts
                  </td>
                  <td className="py-1 pr-4 text-right tabular-nums">{money(report.booksCost)}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{money(report.booksAccumulated)}</td>
                  <td className="py-1 text-right tabular-nums">{money(report.booksCost.minus(report.booksAccumulated))}</td>
                </tr>
                <tr data-testid="register-difference" className={report.costDifference.isZero() && report.accumulatedDifference.isZero() ? "text-muted-foreground" : "font-bold text-destructive"}>
                  <td className="py-1 pr-4" colSpan={2}>
                    Difference (ledger less register)
                  </td>
                  <td className="py-1 pr-4 text-right tabular-nums">{money(report.costDifference)}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{money(report.accumulatedDifference)}</td>
                  <td className="py-1 text-right tabular-nums" />
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            A difference is cost or depreciation in the ledger that the register does not hold: a purchase not yet on the register, or a journal by hand on
            those accounts.
          </p>
        </Card>
      </div>
    </>
  );
}
