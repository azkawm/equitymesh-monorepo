import { describe, expect, it } from "vitest";
import { resolveAppUrl } from "./app-url";

describe("resolveAppUrl", () => {
  it("keeps Launch App inert until a URL is set", () => {
    expect(resolveAppUrl(undefined)).toBeNull();
    expect(resolveAppUrl("")).toBeNull();
  });

  it("accepts an absolute http(s) URL and fails the build on anything else", () => {
    expect(resolveAppUrl("https://app.example.org")).toBe("https://app.example.org/");
    expect(resolveAppUrl("https://example.org/dashboard")).toBe("https://example.org/dashboard");
    expect(() => resolveAppUrl("app.example.org")).toThrow("not a valid absolute URL");
    expect(() => resolveAppUrl("javascript:alert(1)")).toThrow("must be http(s)");
  });
});
