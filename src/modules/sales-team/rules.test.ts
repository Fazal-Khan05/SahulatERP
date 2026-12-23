import { describe, expect, it } from "vitest";
import { canonicalId, findPeople, namer, onSalesTeam, readSalesPerson, type SalesPerson } from "./rules";

const person = (over: Partial<SalesPerson>): SalesPerson => ({ id: "x", code: "S-001", name: "Someone", sameAs: null, onPayroll: false, hasLeft: false, active: true, offered: true, signsIn: false, role: null, email: null, ...over });

describe("the sales team's words", () => {
  const people = [person({ id: "a", code: "E-012", name: "Ali Raza" }), person({ id: "login", code: "S-004", name: "Ali Raza92", sameAs: "a", role: "salesperson" }), person({ id: "b", code: "E-120", name: "Sana Khan" })];

  it("names everyone by code and name, a second login by the person it was given to", () => {
    const nameOf = namer(people);
    expect(nameOf("a")).toBe("E-012 Ali Raza");
    expect(nameOf("login")).toBe("E-012 Ali Raza");
    expect(nameOf("gone")).toBe("Someone who has left");
    expect(canonicalId(people, "login")).toBe("a");
    expect(canonicalId(people, "b")).toBe("b");
  });

  it("finds by any part of the code or the name, in any order", () => {
    const labels = [{ label: "E-012 Ali Raza" }, { label: "E-120 Sana Khan" }];
    expect(findPeople(labels, "raza ali").map((p) => p.label)).toEqual(["E-012 Ali Raza"]);
    expect(findPeople(labels, "e-12").map((p) => p.label)).toEqual(["E-120 Sana Khan"]);
    expect(findPeople(labels, "").length).toBe(2);
    expect(findPeople(labels, "zz")).toEqual([]);
  });

  it("lists those who sell: not a second login, nor a member who does something else", () => {
    expect(onSalesTeam(people[1])).toBe(false);
    expect(onSalesTeam(person({ role: "warehouse_manager" }))).toBe(false);
    expect(onSalesTeam(person({ role: "warehouse_manager", onPayroll: true }))).toBe(true);
    expect(onSalesTeam(person({ role: "salesperson" }))).toBe(true);
    expect(onSalesTeam(person({}))).toBe(true);
  });

  it("reads a typed code and name", () => {
    expect(readSalesPerson({ code: " S-9 ", name: "  Bilal   Ahmed " })).toEqual({ ok: true, code: "S-9", name: "Bilal Ahmed" });
    expect(readSalesPerson({ code: "", name: "Bilal" })).toEqual({ ok: true, code: null, name: "Bilal" });
    expect(readSalesPerson({ name: "B" })).toMatchObject({ ok: false });
    expect(readSalesPerson({ code: "S 9", name: "Bilal" })).toMatchObject({ ok: false });
    expect(readSalesPerson({ code: "-9", name: "Bilal" })).toMatchObject({ ok: false });
  });
});
