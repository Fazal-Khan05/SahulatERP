import { describe, expect, it } from "vitest";
import { checklist, defaultMonth, monthEnd, readReason, yearEnd, yearStates, type PeriodState, type YearClose } from "./rules";

const months = (yearStart: string, locked: number): PeriodState[] =>
  Array.from({ length: 12 }, (_, i) => {
    const [y, m] = yearStart.split("-").map(Number);
    const start = new Date(Date.UTC(y, m - 1 + i, 1));
    const startsOn = start.toISOString().slice(0, 10);
    return { id: `${yearStart}-${i}`, yearStart, startsOn, endsOn: monthEnd(startsOn), locked: i < locked };
  });

describe("the month-end checklist", () => {
  it("words each line by what waits, links it, and leaves out what the database did not give", () => {
    const lines = checklist(
      [
        { item: "drafts", part: "sales", waiting: 2 },
        { item: "banks", part: "banks", waiting: 1 },
        { item: "payroll", part: "payroll", waiting: 0 },
        { item: "unbalanced", part: "books", waiting: 0 },
      ],
      "2026-02-01",
    );
    expect(lines.map((l) => [l.key, l.label, l.done])).toEqual([
      ["drafts:sales", "2 sales drafts dated in the month", false],
      ["payroll:payroll", "Payroll approved, or nobody employed", true],
      ["banks:banks", "1 bank account not reconciled to the month's end", false],
      ["unbalanced:books", "The trial balance balances", true],
    ]);
    expect(lines.find((l) => l.key === "unbalanced:books")!.href).toBe("/reports/trial-balance?from=2026-02-01&to=2026-02-28");
    expect(lines.find((l) => l.key === "banks:banks")!.href).toBe("/cash-bank/reconcile");
  });
});

describe("months and years", () => {
  it("knows the last day of a month and of a fiscal year, leap years included", () => {
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
    expect(monthEnd("2026-12-15")).toBe("2026-12-31");
    expect(yearEnd("2026-07-01")).toBe("2027-06-30");
    expect(yearEnd("2027-01-01")).toBe("2027-12-31");
    expect(yearEnd("2027-03-01")).toBe("2028-02-29");
  });

  it("opens the checklist on the first month that has ended and is still open", () => {
    const periods = months("2026-07-01", 3);
    expect(defaultMonth(periods, "2026-12-03")).toBe("2026-10-01");
    expect(defaultMonth(months("2026-07-01", 12), "2026-12-03")).toBe("2026-11-01");
    expect(defaultMonth(periods, "2026-07-15")).toBe("2026-07-01");
    expect(defaultMonth([], "2026-07-15")).toBeNull();
  });

  it("says where each year stands for its close", () => {
    const closes: YearClose[] = [{ id: "c", yearStart: "2024-07-01", number: "YC-2425-00001", profit: "1", status: "posted", journalId: "j", reverseReason: null }];
    const states = yearStates([...months("2024-07-01", 12), ...months("2025-07-01", 10), ...months("2026-07-01", 0)], closes, "2026-12-03");
    expect(states.map((s) => [s.yearStart, s.yearEnd, s.lockedMonths, s.ended, s.close?.number ?? null, s.blocked])).toEqual([
      ["2024-07-01", "2025-06-30", 12, true, "YC-2425-00001", "The year is closed."],
      ["2025-07-01", "2026-06-30", 10, true, null, "Lock every month first: 2 still open."],
      ["2026-07-01", "2027-06-30", 0, false, null, "The year has not ended yet."],
    ]);
    // An undone close leaves the year open to close again.
    const undone = yearStates(months("2024-07-01", 12), [{ ...closes[0], status: "reversed" }], "2026-12-03");
    expect([undone[0].close, undone[0].blocked]).toEqual([null, null]);
  });

  it("reads a reason of 3 to 300 characters", () => {
    expect(readReason("  A   bill was missed ")).toEqual({ ok: true, reason: "A bill was missed" });
    expect(readReason("no").ok).toBe(false);
    expect(readReason("x".repeat(301)).ok).toBe(false);
    expect(readReason(undefined).ok).toBe(false);
  });
});
