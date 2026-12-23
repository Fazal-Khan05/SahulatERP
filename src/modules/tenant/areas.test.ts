import { describe, expect, it } from "vitest";
import {
  AREAS,
  LEVELS,
  MEMBER_ROLES,
  MODULES,
  areaChoices,
  areaLevel,
  can,
  levelOf,
  limitsInWords,
  mayBeInviter,
  navFor,
  readLimits,
  rolesToGive,
  type Access,
  type AreaLimits,
  type ModuleState,
} from "./rules";

// What one person may see and do, area by area (docs/later/permissions.md). The same rules in the
// database are compared with these in areas.db.test.ts.

const on = Object.fromEntries(MODULES.map((key) => [key, true])) as ModuleState;
const nothing = Object.fromEntries(AREAS.map((area) => [area, "none"])) as AreaLimits;

describe("a person's own permissions", () => {
  it("leave a person with no choices exactly what their role has", () => {
    for (const role of MEMBER_ROLES) {
      expect(navFor({ role, limits: null }, on)).toEqual(navFor({ role }, on));
      for (const area of AREAS) expect(levelOf({ role, limits: null }, area)).toBe(areaLevel(role, area));
    }
  });

  it("only ever take away", () => {
    // A level above the role's own, however it got there, changes nothing.
    const all = Object.fromEntries(AREAS.map((area) => [area, "edit"])) as AreaLimits;
    for (const role of MEMBER_ROLES) for (const area of AREAS) expect(levelOf({ role, limits: all }, area)).toBe(areaLevel(role, area));
    expect(can({ role: "auditor", limits: all }, "sales.manage")).toBe(false);
    expect(can({ role: "salesperson", limits: all }, "payroll.read")).toBe(false);
  });

  it("hide an area, or leave it to look at", () => {
    const clerk: Access = { role: "accountant", limits: { payroll: "none", sales: "view" } };
    expect([can(clerk, "payroll.read"), can(clerk, "sales.read"), can(clerk, "sales.manage"), can(clerk, "supplier.manage")]).toEqual([false, true, false, true]);
    // A counter sale sells and takes the money: both areas to edit.
    expect(can({ role: "accountant", limits: { receipts: "view" } }, "counter_sale.manage")).toBe(false);
    const labels = navFor(clerk, on).map((entry) => entry.label);
    expect(labels).not.toContain("Payroll");
    expect(labels).toContain("Sales invoices");
  });

  it("never touch an owner", () => {
    const owner: Access = { role: "owner", limits: nothing };
    expect([can(owner, "payroll.read"), can(owner, "member.manage"), levelOf(owner, "sales")]).toEqual([true, true, "edit"]);
    expect(readLimits("owner", { sales: "none" })).toEqual({ ok: true, limits: null });
    expect(areaChoices("owner", null)).toEqual([]);
  });

  it("are stored as what is lower than the role, and refused when higher or unknown", () => {
    expect(readLimits("accountant", {})).toEqual({ ok: true, limits: null });
    expect(readLimits("accountant", { sales: "edit", payroll: "none" })).toEqual({ ok: true, limits: { payroll: "none" } });
    expect(readLimits("auditor", { sales: "view", accounts: "none" })).toEqual({ ok: true, limits: { accounts: "none" } });
    expect(readLimits("auditor", { sales: "edit" })).toEqual({ ok: false, reason: 'Auditor has at most "View only" in Sales. Give a wider role instead.' });
    expect(readLimits("accountant", { sales: "all" })).toEqual({ ok: false, reason: "Choose what this person may do in Sales." });
  });

  it("ask for the areas another cannot work without, only of a role that has them", () => {
    expect(readLimits("accountant", { customers: "none" })).toMatchObject({ ok: false, reason: expect.stringContaining("Sales needs Customers.") });
    expect(readLimits("accountant", { customers: "none", sales: "none", receipts: "none", commissions: "none" })).toMatchObject({ ok: true });
    // A warehouse manager delivers without the customer list, as the role always has.
    expect(readLimits("warehouse_manager", { purchases: "none" })).toEqual({ ok: true, limits: { purchases: "none" } });
  });

  it("offer a form only the levels that can be given", () => {
    const [sales] = areaChoices("auditor", null);
    expect(sales).toMatchObject({ area: "sales", levels: ["view", "none"], level: "view" });
    expect(areaChoices("accountant", { sales: "view" }).find((c) => c.area === "sales")).toMatchObject({ levels: ["edit", "view", "none"], level: "view" });
    expect(areaChoices("salesperson", null).map((c) => c.area)).toEqual(["sales", "customers", "items", "commissions"]);
    const giver: Access = { role: "sales_manager", limits: { items: "view", receipts: "none" } };
    const offered = areaChoices("sales_manager", null, giver);
    expect(offered.find((c) => c.area === "items")).toMatchObject({ levels: ["view", "none"], level: "view" });
    expect(offered.find((c) => c.area === "receipts")).toMatchObject({ levels: ["none"], level: "none" });
    expect(limitsInWords("accountant", { payroll: "none", sales: "view" })).toEqual(["Sales: view only", "Payroll: no access"]);
  });
});

describe("the tick to invite people", () => {
  it("adds inviting and nothing else, and never to an auditor", () => {
    for (const role of MEMBER_ROLES) {
      expect(can({ role, mayInvite: true }, "member.invite"), role).toBe(role !== "auditor");
      expect(can({ role, mayInvite: true }, "member.manage"), role).toBe(role === "owner");
      expect(can({ role, mayInvite: true }, "member.read"), role).toBe(role === "owner" || role === "auditor");
      expect(navFor({ role, mayInvite: true }, on).some((entry) => entry.label === "Invite people"), role).toBe(mayBeInviter(role));
    }
  });

  it("never gives a wider role, nor an owner's or an auditor's", () => {
    expect(rolesToGive("owner")).toEqual([...MEMBER_ROLES]);
    for (const role of MEMBER_ROLES.filter((r) => r !== "owner")) {
      expect(rolesToGive(role)).not.toContain("owner");
      expect(rolesToGive(role)).not.toContain("auditor");
      for (const given of rolesToGive(role)) {
        for (const area of AREAS) expect(LEVELS.indexOf(areaLevel(given, area)), `${role} gives ${given}: ${area}`).toBeLessThanOrEqual(LEVELS.indexOf(areaLevel(role, area)));
      }
    }
    expect(rolesToGive("auditor")).toEqual([]);
  });

  it("cuts what is given to what the person inviting has", () => {
    const giver: Access = { role: "sales_manager", limits: { receipts: "none", items: "view" } };
    expect(readLimits("sales_manager", { receipts: "edit" }, giver)).toEqual({ ok: true, limits: { items: "view", receipts: "none" } });
    expect(readLimits("salesperson", {}, giver)).toEqual({ ok: true, limits: null });
  });
});
