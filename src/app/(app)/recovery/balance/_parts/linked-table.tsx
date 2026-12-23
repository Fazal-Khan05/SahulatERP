import Link from "next/link";
import { formatAmount } from "@/lib/money";
import type { LinkedTable, RowLink } from "@/modules/recovery/balance-rules";
import type { Cell, ReportRow } from "@/modules/reports/rules";

/** How the table is shown on a phone: the columns left out, and what is written under a row's name instead. */
export type OnPhone = { hide: readonly number[]; under?: (cells: readonly Cell[], kind: ReportRow["kind"]) => string };

const DATE = /^\d{2}-\d{2}-\d{4}$/;

/**
 * A report as ReportTableView shows it, with rows that lead somewhere: a customer to their
 * statement, an invoice to itself, a due date to its invoices. The file and the printed page carry
 * the same rows without the links.
 */
export function LinkedTableView({ report, nameAt = 0, hrefOf, onPhone = { hide: [] } }: { report: LinkedTable; nameAt?: number; hrefOf: (link: RowLink) => string | null; onPhone?: OnPhone }) {
  const { table, links } = report;
  const shown = (at: number) => (onPhone.hide.includes(at) ? "max-md:hidden" : "");
  const tone = (kind: ReportRow["kind"]) => (kind === "grand" ? "border-y-2 border-foreground/60 font-bold" : kind === "total" ? "border-t font-semibold" : kind === "heading" ? "font-bold" : "border-t border-border/60");
  return (
    <div className="overflow-x-auto">
      <table aria-label={table.title} className="w-full text-left text-sm">
        <thead className="border-b text-muted-foreground">
          <tr>
            {table.columns.map((column, at) => (
              <th key={column.label} scope="col" className={`py-2 pr-4 align-bottom font-medium last:pr-0 ${column.numeric ? "text-right" : ""} ${shown(at)}`}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => {
            const link = links[index];
            const href = link ? hrefOf(link) : null;
            const under = onPhone.under?.(row.cells, row.kind);
            // The name of a total may run on over the empty cells beside it, so that it does not stand as a tall sliver.
            const runsOn = nameAt > 0 && row.kind !== "line";
            return (
              <tr key={index} data-row={row.kind} className={tone(row.kind)}>
                {row.cells.map((cell, at) => {
                  const text = cell === null ? "" : typeof cell === "string" ? cell : formatAmount(cell);
                  return (
                    <td
                      key={at}
                      className={`py-1.5 pr-4 align-top last:pr-0 ${table.columns[at]?.numeric ? "text-right whitespace-nowrap tabular-nums" : ["Code", "Phone"].includes(table.columns[at]?.label) || DATE.test(text) ? "whitespace-nowrap" : ""} ${row.kind === "heading" ? "pt-4" : ""} ${shown(at)}`}
                      style={at === 0 && row.depth > 1 ? { paddingLeft: (row.depth - 1) * 18 } : undefined}
                    >
                      {at === nameAt && href ? (
                        <Link href={href} prefetch={false} className="font-medium text-primary underline-offset-4 hover:underline">
                          {text}
                        </Link>
                      ) : at === nameAt && runsOn ? (
                        <span className="md:block md:w-0">
                          <span className="md:block md:w-64">{text}</span>
                        </span>
                      ) : (
                        text
                      )}
                      {at === nameAt && under ? <span className="block text-xs font-normal text-muted-foreground md:hidden">{under}</span> : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {table.notes.map((note) => (
        <p key={note} data-testid="report-note" className="mt-3 text-sm text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}
