import { describe, expect, it } from "vitest";
import { DEFAULT_FINANCE } from "./domain";
import { profitAndLoss, scheduleFrom, unbilledLines } from "./finance";

describe("finance", () => {
  it("splits a booking across the plan; the parts add up and nothing is due before booking", () => {
    const s = scheduleFrom(DEFAULT_FINANCE.plans.photography, 3_00_001_00, { confirmedAt: "2026-10-20T06:00:00Z", eventDate: "2026-12-10" });
    expect(s.map((x) => [x.label, x.amountPaise, x.dueDate])).toEqual([
      ["Booking advance", 90_000_30, "2026-10-20"],
      ["Before the wedding", 1_50_000_50, "2026-12-03"],
      ["On delivery", 60_000_20, "2027-01-24"],
    ]);
    expect(s.reduce((a, x) => a + x.amountPaise, 0)).toBe(3_00_001_00);
    expect(scheduleFrom(DEFAULT_FINANCE.plans.photography, 100, { confirmedAt: "2026-12-08T06:00:00Z", eventDate: "2026-12-10" })[1]!.dueDate).toBe("2026-12-08");
  });

  it("adds up profit by IST month and business, before GST", () => {
    const line = (ratePaise: number) => [{ qty: 1, ratePaise }];
    const rows = profitAndLoss({
      invoices: [
        { business: "photography", supply: "intra", lines: line(1000), sent: true, issuedAt: "2026-09-30T20:00:00Z" }, // 1 Oct IST
        { business: "photography", supply: "intra", lines: line(500), sent: false, issuedAt: "2026-10-05T00:00:00Z" }, // draft
        { business: "marketing", supply: "inter", lines: line(700), sent: true, cancelled: true, issuedAt: "2026-10-05T00:00:00Z" },
      ],
      creditNotes: [{ business: "photography", supply: "intra", lines: line(100), issuedAt: "2026-10-09T00:00:00Z" }],
      expenses: [{ business: "photography", date: "2026-10-03", amountPaise: 300 }, { business: "marketing", date: "2026-09-12", amountPaise: 50 }],
    });
    expect(rows).toEqual([
      { month: "2026-10", business: "photography", revenuePaise: 900, expensesPaise: 300, profitPaise: 600 },
      { month: "2026-09", business: "marketing", revenuePaise: 0, expensesPaise: 50, profitPaise: -50 },
    ]);
  });

  it("works out what a project still has to be invoiced for", () => {
    const x = (name: string, amountPaise: number, id = name) => ({ id, name, amountPaise, date: "2026-12-26" });
    const inv = (...lines: [string, number][]) => ({ lines: lines.map(([desc, ratePaise]) => ({ desc, qty: 1, ratePaise })) });
    const deal = { title: "Event Photography", valuePaise: 130_00, extras: [x("Additional hours", 20_00), x("Travel", 10_00)] };
    const left = (invoices: Parameters<typeof unbilledLines>[1], monthly?: boolean) => unbilledLines(deal, invoices, monthly).map((l) => [l.desc, l.amountPaise]);

    expect(left([])).toEqual([["Event Photography", 100_00], ["Additional hours", 20_00], ["Travel", 10_00]]);
    // An advance comes off the booking; an added service already billed by name isn't billed again.
    expect(left([inv(["Advance", 40_00])])).toEqual([["Event Photography · balance", 60_00], ["Additional hours", 20_00], ["Travel", 10_00]]);
    expect(left([inv(["additional hours ", 20_00])])).toEqual([["Event Photography", 100_00], ["Travel", 10_00]]);
    // More than the booking billed under other words reaches the added services; everything billed leaves nothing.
    expect(left([inv(["Full shoot", 115_00])])).toEqual([["Additional hours", 5_00], ["Travel", 10_00]]);
    expect(left([inv(["Event Photography", 100_00], ["Additional hours", 20_00], ["Travel", 10_00])])).toEqual([]);
    // Cancelled invoices don't count, and a credit note gives its part back.
    expect(left([{ ...inv(["Advance", 40_00]), cancelled: true }])).toHaveLength(3);
    expect(left([{ ...inv(["Travel", 10_00]), credits: [{ taxablePaise: 10_00 }] }])).toHaveLength(3);
    // The same service twice, billed once.
    expect(unbilledLines({ title: "Wedding", valuePaise: 30_00, extras: [x("Hours", 10_00, "a"), x("Hours", 10_00, "b")] }, [inv(["Hours", 10_00])]).map((l) => l.amountPaise)).toEqual([10_00, 10_00]);
    expect(left([], true)).toEqual([["Additional hours", 20_00], ["Travel", 10_00]]);
  });
});
