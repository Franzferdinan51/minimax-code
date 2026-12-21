import { describe, expect, it } from "vitest";

import {
  noEffectCompletionError,
  type PtcCompletionActivity,
} from "./outer-result-text.js";

const NOTHING: PtcCompletionActivity = {
  hasReturnValue: false,
  childCalls: 0,
  consoleBytes: 0,
  storeWriteKeys: 0,
  storeLoads: 0,
  mediaCount: 0,
};

describe("noEffectCompletionError", () => {
  it("flags a program that did nothing and names the function-wrap cause", () => {
    const note = noEffectCompletionError(NOTHING);
    expect(note).toContain('<ptc_error code="PTC_NO_EFFECT">');
    expect(note).toContain("called no tools");
    expect(note).toContain("never calls a function defined inside it");
    expect(note).toContain("await tools.bash");
  });

  it("stays silent when the program returned a value", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, hasReturnValue: true }),
    ).toBeUndefined();
  });

  it("stays silent when the program called a tool", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, childCalls: 1 }),
    ).toBeUndefined();
  });

  it("stays silent when the program printed console output", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, consoleBytes: 5 }),
    ).toBeUndefined();
  });

  it("stays silent when the program stored state", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, storeWriteKeys: 1 }),
    ).toBeUndefined();
  });

  it("stays silent when the program loaded state", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, storeLoads: 1 }),
    ).toBeUndefined();
  });

  it("stays silent when the program delivered media", () => {
    expect(
      noEffectCompletionError({ ...NOTHING, mediaCount: 1 }),
    ).toBeUndefined();
  });
});
