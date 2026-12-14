import { describe, expect, it } from "vitest";

import { resolveBetaFeature, resolveConfigFromRaw } from "../src/config.js";

// Local fork (offline-first): the bundled mcode-tools CLI is a MiniMax
// managed-service client (Matrix media/generation + connector tools over an
// account auth lease). Its beta flag is hard-off: no build default, no
// explicit opt-in, not even the published-resource dev mode.
describe("mcodeTools beta flag (offline fork hard-off)", () => {
  it("stays off when explicitly enabled in config", () => {
    expect(resolveBetaFeature("mcodeTools", true, { buildEnv: "prod" })).toBe(false);
    const config = resolveConfigFromRaw({ beta: { mcodeTools: true } }, "/tmp/mcode-tools-off");
    expect(config.beta.mcodeTools).toBe(false);
  });

  it("stays off by default in a prod build", () => {
    expect(resolveBetaFeature("mcodeTools", undefined, { buildEnv: "prod" })).toBe(false);
  });

  it("stays off in the published-resource dev mode", () => {
    expect(
      resolveBetaFeature("mcodeTools", true, {
        buildEnv: "dev",
        mcodeToolsDevMode: "published",
      }),
    ).toBe(false);
  });

  it("leaves other beta flags resolving normally", () => {
    expect(resolveBetaFeature("advisor", true, { buildEnv: "prod" })).toBe(true);
    expect(resolveBetaFeature("advisor", false, { buildEnv: "prod" })).toBe(false);
  });
});
