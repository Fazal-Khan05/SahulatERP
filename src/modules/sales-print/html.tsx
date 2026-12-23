import { cn } from "@/lib/utils";
import { LetterheadHtml, type PictureUrls } from "@/modules/letterhead/html";
import { contactLines, numberLines, paletteFor, type Letterhead, type Palette } from "@/modules/letterhead/rules";
import type { PrintedColumn } from "./rules";
import type { PrintView } from "./view";

// The printed page of a sales document in each of the four templates. The PDF draws the same view
// (./pdf.tsx). Plain markup with no server code in it: the live preview in Settings draws it in the
// browser. It answers to its own width (a container), not the screen's, so a preview made small
// looks like the page it stands for.

type Props = { view: PrintView; letterhead: Letterhead; pictures: PictureUrls };

const KEEP_COLOUR = { printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" } as const;

function Title({ view, className, colour }: { view: PrintView; className?: string; colour?: string }) {
  return (
    <h1 className={cn("font-bold", className)} style={{ color: colour }} data-testid="print-title">
      {view.title}
    </h1>
  );
}

function Cancelled({ view }: { view: PrintView }) {
  return view.cancelled === null ? null : (
    <p className="mt-3 border border-destructive px-3 py-2 font-bold text-destructive" data-testid="print-cancelled">
      Cancelled{view.cancelled ? `: ${view.cancelled}` : ""}
    </p>
  );
}

function Buyer({ view }: { view: PrintView }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="mb-1 text-xs text-[#555] uppercase">{view.buyerHeading}</p>
      {view.buyer.map((line, index) => (
        <p key={index} className={cn("whitespace-pre-line [overflow-wrap:anywhere]", index === 0 && "text-base font-bold")} data-testid={index === 0 ? "print-buyer" : undefined}>
          {line}
        </p>
      ))}
      {view.contacts.length > 0 ? <p data-testid="print-contacts">Phone {view.contacts.join(", ")}</p> : null}
      {view.salesperson ? (
        <p className="mt-1" data-testid="print-salesperson">
          Salesperson: {view.salesperson}
        </p>
      ) : null}
    </div>
  );
}

function Facts({ facts }: { facts: React.ReactNode[][] }) {
  return (
    <dl className="grid w-64 flex-none grid-cols-[auto_1fr] content-start gap-x-4 gap-y-0.5 @max-lg:w-full">
      {facts.map(([label, value], index) => (
        <div key={index} className="contents">
          <dt className="text-[#555]">{label}</dt>
          <dd className="text-right tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Lines({ columns, rows, total, colours, bordered }: { columns: PrintedColumn[]; rows: string[][]; total: string[] | null; colours: Palette; bordered: boolean }) {
  const cell = (at: number) => cn("px-2 py-1.5 align-top", columns[at].numeric && "text-right whitespace-nowrap tabular-nums", bordered && "border border-[#777]");
  const many = columns.length > 8;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table aria-label="Lines" className={cn("w-full border-collapse text-left", many ? "text-[11px]" : "text-sm")}>
        <thead style={{ background: colours.fill, color: colours.on, ...KEEP_COLOUR }}>
          <tr className={bordered ? undefined : "border-b-2"} style={{ borderColor: colours.ink }}>
            {columns.map((column, at) => (
              <th key={column.label} className={cn(cell(at), "font-semibold", many && "whitespace-normal")}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className={bordered ? undefined : "divide-y divide-[#d5d5d5]"}>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="break-inside-avoid">
              {row.map((text, at) => (
                <td key={at} className={cn(cell(at), !columns[at].numeric && (at === 0 ? "whitespace-nowrap" : "min-w-36 [overflow-wrap:anywhere]"))}>
                  {text}
                </td>
              ))}
            </tr>
          ))}
          {/* In the body, not a table foot: a browser prints a foot again on every page. */}
          {total ? (
            <tr className="break-inside-avoid font-bold" style={{ background: colours.soft, ...KEEP_COLOUR }} data-testid="print-total-row">
              {total.map((text, at) => (
                <td key={at} className={cell(at)}>
                  {text}
                </td>
              ))}
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function Pair({ label, amount, testId, className, style }: { label: string; amount: string; testId?: string; className?: string; style?: React.CSSProperties }) {
  return (
    <div className={cn("flex justify-between gap-4 py-0.5", className)} style={style}>
      <dt>{label}</dt>
      <dd className="tabular-nums" data-testid={testId}>
        {amount}
      </dd>
    </div>
  );
}

function Words({ view, className }: { view: PrintView; className?: string }) {
  return view.words ? (
    <p className={cn("mt-3 italic", className)} data-testid="print-words">
      {view.words}
    </p>
  ) : null;
}

function Block({ heading, children, testId, className }: { heading: string; children: string | null; testId?: string; className?: string }) {
  return children === null ? null : (
    <div className={cn("mt-5 break-inside-avoid", className)} data-testid={testId}>
      <p className="mb-1 text-xs text-[#555] uppercase">{heading}</p>
      <p className="whitespace-pre-line [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}

function Signatures({ view }: { view: PrintView }) {
  return view.signatures.length > 0 ? (
    <div className="mt-14 flex justify-between gap-8 text-center break-inside-avoid @max-lg:gap-4" data-testid="print-signatures">
      {view.signatures.map((signature, index) => (
        <div key={index} className="flex max-w-64 min-w-0 flex-1 flex-col justify-end">
          <p className="min-h-5 [overflow-wrap:anywhere]">{signature.name}</p>
          <p className="border-t border-[#111] pt-1 text-xs text-[#555]">{signature.label}</p>
        </div>
      ))}
    </div>
  ) : null;
}

function Classic({ view, letterhead, pictures }: Props) {
  const colours = paletteFor("classic", letterhead.accent);
  const { totals } = view.table;
  return (
    <>
      <LetterheadHtml letterhead={letterhead} pictures={pictures} />
      <Title view={view} className="mt-4 text-center text-3xl" colour={colours.ink} />
      <Cancelled view={view} />
      <div className="mt-4 mb-4 flex justify-between gap-8 @max-lg:flex-col @max-lg:gap-4">
        <Buyer view={view} />
        <Facts
          facts={[
            [
              `${view.title.includes("nvoice") ? "Invoice" : view.title} no.`,
              <strong key="number" data-testid="print-number">
                {view.number}
              </strong>,
            ],
            ...view.facts,
          ]}
        />
      </div>
      <Lines {...view.classic} colours={colours} bordered />
      <div className="mt-4 flex justify-between gap-8 break-inside-avoid @max-lg:flex-col-reverse @max-lg:gap-0">
        <div className="min-w-0 flex-1">
          <Block heading="Bank details" testId="print-bank" className="mt-0 @max-lg:mt-4">
            {view.bankDetails}
          </Block>
        </div>
        {totals.length > 0 ? (
          <dl className="w-72 flex-none border px-3 py-2 @max-lg:w-full" style={{ background: colours.soft, borderColor: colours.line, ...KEEP_COLOUR }}>
            {totals.map((total) => (
              <Pair key={total.label} label={total.strong && view.balance ? "Net subtotal" : total.label} amount={total.amount} testId={total.strong ? "print-total" : undefined} className={total.strong ? "font-bold" : undefined} />
            ))}
            {view.balance ? (
              <>
                <Pair label="Previous amount" amount={view.balance.previous} testId="print-previous" />
                <Pair label="Total balance" amount={view.balance.total} testId="print-balance" className="mt-1 border-t-2 pt-1.5 text-base font-bold" style={{ borderColor: colours.ink }} />
              </>
            ) : null}
          </dl>
        ) : null}
      </div>
      <Words view={view} />
      <Block heading="Notes">{view.notes}</Block>
      <Signatures view={view} />
      {view.terms ? (
        <div className="mt-8 px-3 py-2 text-xs break-inside-avoid" style={{ background: colours.fill, color: colours.on, ...KEEP_COLOUR }} data-testid="print-terms">
          <p className="mb-1 font-bold">Terms and conditions</p>
          <p className="whitespace-pre-line [overflow-wrap:anywhere]">{view.terms}</p>
        </div>
      ) : null}
    </>
  );
}

/** Modern, and Plain with no colour and nothing filled: the same arrangement. */
function Modern({ view, letterhead, pictures, plain }: Props & { plain: boolean }) {
  const colours = paletteFor(plain ? "plain" : "modern", letterhead.accent);
  const { totals } = view.table;
  return (
    <>
      {plain ? null : <div className="mb-5 h-1.5 rounded-full" style={{ background: colours.fill, ...KEEP_COLOUR }} />}
      <LetterheadHtml letterhead={letterhead} pictures={pictures} />
      <div className="mt-5 flex items-end justify-between gap-4">
        <Title view={view} className={plain ? "text-xl" : "text-2xl"} colour={colours.ink} />
        <p className="text-base font-bold tabular-nums" data-testid="print-number">
          {view.number}
        </p>
      </div>
      <Cancelled view={view} />
      <div className={cn("mt-4 mb-5 flex justify-between gap-8 @max-lg:flex-col @max-lg:gap-4", !plain && "rounded-xl px-4 py-3")} style={{ background: colours.soft, ...KEEP_COLOUR }}>
        <Buyer view={view} />
        <Facts facts={view.facts} />
      </div>
      <Lines columns={view.table.columns} rows={view.table.rows} total={null} colours={colours} bordered={false} />
      {totals.length > 0 ? (
        <dl className="mt-3 ml-auto w-80 break-inside-avoid @max-lg:w-full">
          {totals.map((total) =>
            total.strong ? (
              <Pair
                key={total.label}
                label={total.label}
                amount={total.amount}
                testId="print-total"
                className={cn("mt-1 text-base font-bold", plain ? "border-t-2 border-black px-0 pt-1" : "rounded-lg px-3 py-1.5")}
                style={plain ? undefined : { background: colours.fill, color: colours.on, ...KEEP_COLOUR }}
              />
            ) : (
              <Pair key={total.label} label={total.label} amount={total.amount} className={plain ? undefined : "px-3"} />
            ),
          )}
          {view.balance ? (
            <>
              <Pair label="Previous amount" amount={view.balance.previous} testId="print-previous" className={cn("mt-1", !plain && "px-3")} />
              <Pair label="Total balance" amount={view.balance.total} testId="print-balance" className={cn("border-t pt-1 font-bold", !plain && "px-3")} style={{ borderColor: colours.line }} />
            </>
          ) : null}
        </dl>
      ) : null}
      <Words view={view} />
      <Block heading="Notes">{view.notes}</Block>
      <Block heading="Bank details" testId="print-bank">
        {view.bankDetails}
      </Block>
      <Block heading="Terms and conditions" testId="print-terms" className="text-xs">
        {view.terms}
      </Block>
      <Signatures view={view} />
    </>
  );
}

const RULE = "mt-2 border-t border-dashed border-black pt-2";

function Receipt({ view, letterhead, pictures }: Props) {
  const { totals } = view.table;
  return (
    <div className="mx-auto w-[272px] text-[11.5px] leading-[1.35] text-black" data-testid="print-receipt">
      <header className="text-center" data-testid="print-header">
        {/* eslint-disable-next-line @next/next/no-img-element -- served per session by /branding, not a static asset */}
        {pictures.logoUrl ? <img src={pictures.logoUrl} alt="" className="mx-auto mb-1 h-14 w-auto max-w-44 object-contain" /> : null}
        <p className={cn("font-bold [overflow-wrap:anywhere]", letterhead.companyName.length > 36 ? "text-sm" : "text-lg leading-tight")}>{letterhead.companyName}</p>
        {[...contactLines(letterhead), ...numberLines(letterhead)].map((line, index) => (
          <p key={index} className="[overflow-wrap:anywhere]">
            {line}
          </p>
        ))}
      </header>
      <Title view={view} className="mt-2 text-center text-base" />
      <p className="text-center font-bold tabular-nums" data-testid="print-number">
        {view.number}
      </p>
      <Cancelled view={view} />
      <div className={RULE}>
        <p className="font-bold [overflow-wrap:anywhere]" data-testid="print-buyer">
          {view.buyer[0]}
        </p>
        {view.buyer.slice(1).map((line, index) => (
          <p key={index} className="[overflow-wrap:anywhere]">
            {line}
          </p>
        ))}
        {view.contacts.length > 0 ? <p>{view.contacts.join(", ")}</p> : null}
        <dl>
          {view.facts.map(([label, value]) => (
            <Pair key={label} label={label} amount={value} className="py-0" />
          ))}
          {view.salesperson ? <Pair label="Salesperson" amount={view.salesperson} className="py-0" /> : null}
        </dl>
      </div>
      <ul aria-label="Lines" className={RULE}>
        {view.receipt.map((line, index) => (
          <li key={index} className="mb-1.5 break-inside-avoid">
            <p className="font-bold [overflow-wrap:anywhere]">{line.name}</p>
            <p className="flex justify-between gap-2 tabular-nums">
              <span>{line.detail}</span>
              {line.amount ? <span className="whitespace-nowrap">{line.amount}</span> : null}
            </p>
            {line.tax ? <p className="text-[10px]">{line.tax}</p> : null}
          </li>
        ))}
      </ul>
      {totals.length > 0 ? (
        <dl className={RULE}>
          {totals.map((total) => (
            <Pair key={total.label} label={total.label} amount={total.amount} testId={total.strong ? "print-total" : undefined} className={total.strong ? "text-sm font-bold" : "py-0"} />
          ))}
          {view.balance ? (
            <>
              <Pair label="Previous amount" amount={view.balance.previous} testId="print-previous" className="py-0" />
              <Pair label="Total balance" amount={view.balance.total} testId="print-balance" className="font-bold" />
            </>
          ) : null}
        </dl>
      ) : null}
      <Words view={view} className="mt-1" />
      <Block heading="Notes" className="mt-2">
        {view.notes}
      </Block>
      <Block heading="Bank details" testId="print-bank" className="mt-2">
        {view.bankDetails}
      </Block>
      {view.signatures.map((signature, index) => (
        <div key={index} className="mt-8 break-inside-avoid">
          <p>{signature.name}</p>
          <p className="border-t border-black pt-0.5">{signature.label}</p>
        </div>
      ))}
      <Block heading="Terms and conditions" testId="print-terms" className="mt-3">
        {view.terms}
      </Block>
      {/* eslint-disable-next-line @next/next/no-img-element -- served per session by /branding, not a static asset */}
      {pictures.pictureUrl ? <img src={pictures.pictureUrl} alt="" data-testid="print-picture" className="mx-auto mt-3 size-28 object-contain" /> : null}
    </div>
  );
}

/** A sales document in the company's template. */
export function SalesPrintSheet(props: Props) {
  const { template } = props.letterhead;
  if (template === "receipt") return <Receipt {...props} />;
  return <div className="@container text-sm text-[#111]">{template === "classic" ? <Classic {...props} /> : <Modern {...props} plain={template === "plain"} />}</div>;
}
