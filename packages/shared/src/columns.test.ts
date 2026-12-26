import { describe, expect, it } from "vitest";
import { readColumn, readFiles, renameOptions, splitList, writeFiles } from "./columns";

describe("content columns", () => {
  it("keeps only what fits the type; empty always fits", () => {
    expect(readColumn("date", "25/12/2026")).toBe("2026-12-25");
    expect(readColumn("number", "1,20,000")).toBe("1,20,000");
    expect(readColumn("number", "ten")).toBeUndefined();
    expect(readColumn("link", "javascript:alert(1)")).toBeUndefined();
    expect(readColumn("email", "dr.meera@clinic.in")).toBe("dr.meera@clinic.in");
    expect(readColumn("email", "dr.meera")).toBeUndefined();
    for (const t of ["date", "number", "link", "email", "select"] as const) expect(readColumn(t, " ")).toBe("");
  });
  it("renames options on posts, swaps included, and leaves the rest", () => {
    expect(renameOptions("select", "A", { A: "B", B: "A" })).toBe("B");
    expect(renameOptions("multi", "A, C, B", { A: "B", B: "A" })).toBe("B, C, A");
    expect(renameOptions("multi", "A, B", { A: "B" })).toBe("B");
    expect(renameOptions("select", "constructor", {})).toBe("constructor");
    expect(splitList(" Instagram,YouTube, Instagram ,")).toEqual(["Instagram", "YouTube"]);
  });
  it("reads back files and links, and never treats other text as a link", () => {
    const files = [{ name: "Brief | v2.pdf", file: "ab_C-1" }, { name: "https://drive.google.com/x", url: "https://drive.google.com/x" }];
    expect(readFiles(writeFiles(files))).toEqual(files);
    expect(readFiles("javascript:alert(1)")).toEqual([{ name: "javascript:alert(1)" }]);
    expect(readFiles("")).toEqual([]);
  });
});
