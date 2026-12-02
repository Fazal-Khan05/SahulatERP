import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { depreciationTarget, monthlyDepreciation, monthsInUse, readAsset, readCategory, readDisposal, register, takesDepreciationBefore } from "./rules";

const d = (value: string) => new Decimal(value);
const ID = "4f7b1f6e-2b0a-4c8e-9a51-0d6c1b2a3e4f";
const ID2 = "5f7b1f6e-2b0a-4c8e-9a51-0d6c1b2a3e4f";
const ID3 = "6f7b1f6e-2b0a-4c8e-9a51-0d6c1b2a3e4f";
const TODAY = "2026-12-03";

describe("reading the forms", () => {
  it("reads a category with three different accounts", () => {
    expect(readCategory({ name: "  Generators ", costAccountId: ID, accumulatedAccountId: ID2, expenseAccountId: ID3 })).toEqual({
      ok: true,
      value: { name: "Generators", costAccountId: ID, accumulatedAccountId: ID2, expenseAccountId: ID3 },
    });
    expect(readCategory({ name: "G", costAccountId: ID, accumulatedAccountId: ID2, expenseAccountId: ID3 }).ok).toBe(false);
    expect(readCategory({ name: "Generators", costAccountId: ID, accumulatedAccountId: ID, expenseAccountId: ID3 })).toEqual({ ok: false, reason: "Cost and accumulated depreciation are two different accounts." });
  });

  it("reads an asset: cost in rupees and paisa, life in months, residual and depreciation before that may be blank", () => {
    const read = readAsset({ sourceJournalId: ID, categoryId: ID2, name: "Suzuki  Bolan", branchId: "", boughtOn: "2026-07-10", cost: "12,00,000", lifeMonths: "60", residual: "", depreciationBefore: "" }, TODAY);
    expect(read.ok && [read.value.name, read.value.cost.toFixed(2), read.value.lifeMonths, read.value.residual.toFixed(0), read.value.depreciationBefore.toFixed(0), read.value.branchId]).toEqual(["Suzuki Bolan", "1200000.00", 60, "0", "0", null]);
    const base = { sourceJournalId: ID, categoryId: ID2, name: "Van", boughtOn: "2026-07-10", cost: "1000", lifeMonths: "12" };
    expect(readAsset({ ...base, boughtOn: "2026-12-04" }, TODAY)).toEqual({ ok: false, reason: "The day it was bought has not come yet." });
    expect(readAsset({ ...base, lifeMonths: "0" }, TODAY).ok).toBe(false);
    expect(readAsset({ ...base, lifeMonths: "5.5" }, TODAY).ok).toBe(false);
    expect(readAsset({ ...base, residual: "1000" }, TODAY)).toEqual({ ok: false, reason: "What it will be worth at the end must be less than its cost." });
    expect(readAsset({ ...base, residual: "100", depreciationBefore: "900.01" }, TODAY).ok).toBe(false);
    expect(readAsset({ ...base, cost: "1000.005" }, TODAY).ok).toBe(false);
    expect(readAsset({ ...base, sourceJournalId: "x" }, TODAY).ok).toBe(false);
  });

  it("reads a disposal: sold for an amount into an account, or written off for nothing", () => {
    expect(readDisposal({ date: "2026-11-20", kind: "sold", proceeds: "1,100,000", moneyAccountId: ID }, TODAY)).toEqual({
      ok: true,
      value: { date: "2026-11-20", kind: "sold", proceeds: d("1100000"), moneyAccountId: ID, memo: null },
    });
    expect(readDisposal({ date: "2026-11-20", kind: "written_off", proceeds: "500", moneyAccountId: ID, memo: " Stolen " }, TODAY)).toEqual({
      ok: true,
      value: { date: "2026-11-20", kind: "written_off", proceeds: d("0"), moneyAccountId: null, memo: "Stolen" },
    });
    expect(readDisposal({ date: "2026-11-20", kind: "sold", proceeds: "", moneyAccountId: ID }, TODAY).ok).toBe(false);
    expect(readDisposal({ date: "2026-11-20", kind: "sold", proceeds: "10", moneyAccountId: "" }, TODAY).ok).toBe(false);
    expect(readDisposal({ date: "2026-12-31", kind: "written_off" }, TODAY).ok).toBe(false);
    expect(readDisposal({ date: "2026-11-20", kind: "given away" }, TODAY).ok).toBe(false);
  });
});

describe("straight-line depreciation", () => {
  const van = { cost: d("1200000"), residual: d("120000"), lifeMonths: 60, depreciationBefore: d("0"), startsOn: "2026-07-01" };

  it("counts the months in use, both ends included", () => {
    expect(monthsInUse("2026-07-01", "2026-07-01")).toBe(1);
    expect(monthsInUse("2026-07-01", "2027-06-01")).toBe(12);
    expect(monthsInUse("2026-07-01", "2026-06-01")).toBe(0);
  });

  it("builds up (cost - residual) x months / life, to the paisa, and never past cost less residual", () => {
    expect(monthlyDepreciation(van).toFixed(2)).toBe("18000.00");
    expect(depreciationTarget(van, "2026-09-01").toFixed(2)).toBe("54000.00");
    expect(depreciationTarget(van, "2031-06-01").toFixed(2)).toBe("1080000.00");
    expect(depreciationTarget(van, "2040-01-01").toFixed(2)).toBe("1080000.00");
    // A third of a rupee a month rounds each month's total, never drifting.
    const odd = { cost: d("100"), residual: d("0"), lifeMonths: 3, depreciationBefore: d("0"), startsOn: "2026-07-01" };
    expect(["2026-07-01", "2026-08-01", "2026-09-01"].map((m) => depreciationTarget(odd, m).toFixed(2))).toEqual(["33.33", "66.67", "100.00"]);
    // Depreciation brought in counts first.
    expect(depreciationTarget({ ...van, depreciationBefore: d("1070000") }, "2026-07-01").toFixed(2)).toBe("1080000.00");
  });

  it("takes depreciation before only with the opening balances or a journal by hand", () => {
    expect(["opening_balance", "manual_journal", "supplier_bill", "money_in_out"].map(takesDepreciationBefore)).toEqual([true, true, false, false]);
  });
});

describe("the register report", () => {
  it("adds up by category and shows the ledger less the register", () => {
    const report = register(
      [
        { id: "1", name: "Van", category: "Vehicles", branch: null, boughtOn: "2026-07-10", cost: d("1200000"), accumulated: d("72000") },
        { id: "2", name: "Desk", category: "Furniture", branch: "City", boughtOn: "2026-08-01", cost: d("50000"), accumulated: d("1000") },
        { id: "3", name: "Chair", category: "Furniture", branch: null, boughtOn: "2026-07-01", cost: d("5000"), accumulated: d("0") },
      ],
      d("1260000"),
      d("73000"),
    );
    expect(report.categories.map((c) => [c.category, c.assets.map((a) => a.name).join(","), c.cost.toFixed(0), c.bookValue.toFixed(0)])).toEqual([
      ["Furniture", "Chair,Desk", "55000", "54000"],
      ["Vehicles", "Van", "1200000", "1128000"],
    ]);
    expect([report.cost, report.accumulated, report.bookValue, report.costDifference, report.accumulatedDifference].map((v) => v.toFixed(0))).toEqual(["1255000", "73000", "1182000", "5000", "0"]);
  });
});
