import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { MEMBER_ROLES, resolveModules } from "@/modules/tenant/rules";
import { alertKeysFor, lineFor } from "./rules";

const all = resolveModules({});

describe("alertKeysFor", () => {
  it("shows a role only what it can already read", () => {
    expect(alertKeysFor({ role: "owner" }, all)).toEqual(["reorder", "overdue", "cheques", "promises", "bills", "orders", "draft-invoices", "draft-bills", "draft-counts"]);
    expect(alertKeysFor({ role: "warehouse_manager" }, all)).toEqual(["reorder", "draft-counts"]);
    expect(alertKeysFor({ role: "salesperson" }, all)).toEqual(["orders", "draft-invoices"]);
    expect(alertKeysFor({ role: "recovery_officer" }, all)).toEqual(["overdue", "cheques", "promises"]);
    expect(alertKeysFor({ role: "sales_manager" }, all)).toEqual(["reorder", "overdue", "promises", "orders", "draft-invoices"]);
  });

  it("shows nothing to the payroll administrator", () => {
    expect(alertKeysFor({ role: "payroll_administrator" }, all)).toEqual([]);
  });

  it("drops the lines of a module that is switched off", () => {
    const noStock = resolveModules({ sales: false, collections: false, commissions: false, inventory: false, imports: false, purchasing: false });
    expect(alertKeysFor({ role: "owner" }, noStock)).toEqual([]);
    expect(alertKeysFor({ role: "owner" }, resolveModules({ collections: false, commissions: false }))).not.toContain("overdue");
  });

  it("never offers a line to a role the database would refuse", () => {
    for (const role of MEMBER_ROLES) {
      const keys = alertKeysFor({ role }, all);
      expect(keys.includes("overdue")).toBe(["owner", "accountant", "auditor", "recovery_officer", "sales_manager"].includes(role));
      expect(keys.includes("bills")).toBe(["owner", "accountant", "auditor"].includes(role));
    }
  });
});

describe("lineFor", () => {
  it("leaves out a line with nothing to show", () => {
    expect(lineFor("reorder", { count: 0 })).toBeNull();
    expect(lineFor("overdue", { count: 0, amount: new Decimal(0) })).toBeNull();
    expect(lineFor("promises", { dueToday: 0, broken: 0 })).toBeNull();
    expect(lineFor("bills", { overdue: 0, soon: 0, amount: new Decimal(0) })).toBeNull();
  });

  it("gives each line a count, a link and its figures", () => {
    expect(lineFor("overdue", { count: 3, amount: new Decimal("125000") })).toMatchObject({ count: 3, href: "/recovery/overdue", detail: "1,25,000.00 overdue", urgent: true });
    expect(lineFor("overdue", { count: 1, amount: new Decimal(10) })?.title).toBe("1 customer is past due");
    expect(lineFor("promises", { dueToday: 2, broken: 1 })).toMatchObject({ count: 3, detail: "2 due today, 1 broken", href: "/recovery/follow-ups" });
    expect(lineFor("bills", { overdue: 1, soon: 2, amount: new Decimal(900) })).toMatchObject({ count: 3, detail: "1 overdue, 2 due within 7 days; 900.00 to pay" });
    expect(lineFor("draft-counts", { count: 2 })?.title).toBe("2 draft inventory counts are over 7 days old");
    expect(lineFor("cheques", { count: 1, amount: new Decimal(5000) })?.href).toBe("/receipts/cheques");
  });
});
