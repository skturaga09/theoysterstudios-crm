import { describe, expect, it } from "vitest";
import { nextBillingDay, periodEnd } from "./subscription";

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
