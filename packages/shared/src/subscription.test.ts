import { describe, expect, it } from "vitest";
import { nextBillingDay, periodEnd, retainerFrom } from "./subscription";

describe("retainer billing days", () => {
  it("steps a month or a quarter", () => {
    expect(nextBillingDay("2027-01-01", "monthly", "2026-12-01")).toBe("2027-02-01");
    expect(nextBillingDay("2027-01-01", "quarterly", "2026-10-01")).toBe("2027-04-01");
    expect(periodEnd("2027-01-01", "monthly")).toBe("2027-01-31");
  });
  it("keeps the start's day through short months", () => {
    expect(nextBillingDay("2027-01-31", "monthly", "2027-01-31")).toBe("2027-02-28");
    expect(nextBillingDay("2027-02-28", "monthly", "2027-01-31")).toBe("2027-03-31");
  });
});

it("starts the retainer after the months an accepted quotation already bills", () => {
  const line = { desc: "Social Growth — 20 posts + 8 reels (per month)", qty: 1, ratePaise: 75_000_00, monthly: true };
  const shoot = { desc: "Brand shoot", qty: 1, ratePaise: 60_000_00 };
  expect(retainerFrom([line, shoot], "2027-01-31")).toMatchObject({ services: ["Social Growth"], retainerPaise: 75_000_00, startDate: "2027-01-31", renewalDate: "2027-02-28", autoInvoice: true });
  expect(retainerFrom([{ ...line, qty: 3 }, { ...line, desc: "Ads", ratePaise: 50_000_00 }], "2027-01-15")).toMatchObject({ services: ["Social Growth", "Ads"], retainerPaise: 1_25_000_00, renewalDate: "2027-04-15" });
  expect(retainerFrom([shoot], "2027-01-15")).toBeUndefined();
});
