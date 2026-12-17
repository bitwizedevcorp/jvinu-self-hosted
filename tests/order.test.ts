import { describe, expect, it } from "vitest";
import { codeUnitOrder } from "../app/lib/order";

describe("codeUnitOrder", () => {
  it("orders exactly as sort() does by default: by code unit, as stores list keys", () => {
    const keys = ["b.txt", "B.txt", "a/z.txt", "a-b.txt", "ä.txt", "10.txt", "9.txt", "a.txt"];
    expect([...keys].sort(codeUnitOrder)).toEqual([...keys].sort());
    expect([...keys].sort(codeUnitOrder)).toEqual(["10.txt", "9.txt", "B.txt", "a-b.txt", "a.txt", "a/z.txt", "b.txt", "ä.txt"]);
  });
});
