import { describe, expect, it } from "vitest";
import { builderCodeSuffix } from "../src/chain/builderCode";

describe("builderCodeSuffix", () => {
  it("matches the suffix Base Dashboard gives for the code", () => {
    // From dashboard.base.org for bc_m7fdd2pe.
    expect(builderCodeSuffix("bc_m7fdd2pe")).toBe("0x62635f6d376664643270650b0080218021802180218021802180218021");
  });

  it("rejects an empty code", () => {
    expect(() => builderCodeSuffix("")).toThrow();
  });
});
