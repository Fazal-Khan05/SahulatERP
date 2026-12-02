import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { invoiceMessage, normalizePhone, reminderMessage, statementMessage, whatsappLink } from "./rules";

describe("normalizePhone", () => {
  it.each([
    ["0300-1234567", "923001234567"],
    ["0300 1234567", "923001234567"],
    ["(0300) 123 4567", "923001234567"],
    ["+92 300 1234567", "923001234567"],
    ["+92-300-1234567", "923001234567"],
    ["0092 300 1234567", "923001234567"],
    ["3001234567", "923001234567"],
    ["923001234567", "923001234567"],
    ["042-35761234", "924235761234"],
    ["021 3456789", "92213456789"],
    ["+44 20 7946 0958", "442079460958"],
    ["+971 50 123 4567", "971501234567"],
  ])("reads %s as %s", (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });

  it.each([null, undefined, "", "  ", "abc", "0300-ABC4567", "123", "0300", "+92 300 12", "+92 300 123456789012", "0300 1234567 ext 5", "+0 300 1234567"])("refuses %s", (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });

  it("assumes another country when told", () => {
    expect(normalizePhone("0501234567", "971")).toBe("971501234567");
  });
});

describe("whatsappLink", () => {
  it("puts the number and the encoded message in a wa.me link", () => {
    const { href, hasNumber } = whatsappLink("0300-1234567", "Invoice INV-1 & thanks");
    expect(hasNumber).toBe(true);
    expect(href).toBe("https://wa.me/923001234567?text=Invoice%20INV-1%20%26%20thanks");
  });

  it("opens WhatsApp without a number when the customer has none, or it cannot be read", () => {
    for (const phone of [null, "", "12"]) {
      const { href, hasNumber } = whatsappLink(phone, "Hello");
      expect(hasNumber).toBe(false);
      expect(href).toBe("https://wa.me/?text=Hello");
    }
  });
});

describe("messages", () => {
  const common = { company: "Sahulat Traders", customer: "Khan Autos" };

  it("names who it is from, the number, the amount, the due date, and says the PDF follows", () => {
    const text = invoiceMessage({ ...common, number: "INV-0012", currency: "PKR", total: new Decimal("1234567.5"), dueDate: "2026-12-15" });
    expect(text).toContain("Sahulat Traders");
    expect(text).toContain("Khan Autos");
    expect(text).toContain("INV-0012");
    expect(text).toContain("PKR 12,34,567.50");
    expect(text).toContain("due 15 Dec 2026");
    expect(text).toContain("The PDF follows.");
  });

  it("leaves the due date out when the invoice has none", () => {
    const text = invoiceMessage({ ...common, number: "INV-1", currency: "PKR", total: new Decimal(500), dueDate: null });
    expect(text).not.toContain("due");
  });

  it("says what a statement shows at its end: owing, nothing, or paid ahead", () => {
    const base = { ...common, from: "2026-11-01", to: "2026-11-30", currency: "PKR" };
    expect(statementMessage({ ...base, closing: new Decimal(7000) })).toContain("the balance is PKR 7,000.00");
    expect(statementMessage({ ...base, closing: new Decimal(0) })).toContain("nothing is owing");
    expect(statementMessage({ ...base, closing: new Decimal(-250) })).toContain("you are PKR 250.00 ahead");
    expect(statementMessage({ ...base, closing: new Decimal(1) })).toContain("1 Nov 2026 to 30 Nov 2026");
    expect(statementMessage({ ...base, closing: new Decimal(1) })).toContain("The PDF follows.");
  });

  it("reminds politely, naming the oldest overdue invoice", () => {
    const text = reminderMessage({ ...common, currency: "PKR", overdue: new Decimal(6000), oldestNumber: "INV-0003", oldestDueDate: "2026-09-09" });
    expect(text).toContain("PKR 6,000.00");
    expect(text).toContain("INV-0003");
    expect(text).toContain("9 Sep 2026");
    expect(text).toContain("please ignore this");
    const opening = reminderMessage({ ...common, currency: "PKR", overdue: new Decimal(10), oldestNumber: null, oldestDueDate: "2026-09-09" });
    expect(opening).toContain("The oldest was due 9 Sep 2026.");
  });
});
