import { expect, it } from "vitest";
import { fromDmy, toDmy } from "./dates";

it("reads and writes dates as day/month/year", () => {
  expect(toDmy("2026-11-30")).toBe("30/11/2026");
  expect(toDmy("")).toBe("");
  expect(fromDmy("30/11/2026")).toBe("2026-11-30");
  expect(fromDmy("1/2/2027")).toBe("2027-02-01");
  expect(fromDmy("01-02-2027")).toBe("2027-02-01");
  expect(fromDmy("31/02/2027")).toBeUndefined(); // no 31 February
  expect(fromDmy("11/30/2026")).toBeUndefined(); // month first isn't accepted
  expect(fromDmy("30/11/26")).toBeUndefined();
});
