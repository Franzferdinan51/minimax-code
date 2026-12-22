import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isRewindScope,
  readRewindScopePreference,
  type RewindScope,
} from "../src/rewind-config.js";
import { loadConfigFromFile } from "../src/file-loader.js";
import { resetConfig } from "../src/config.js";
import { updateLocalRewindScope } from "../src/local-model-provider-write.js";

describe("rewind config parsing", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function loadWith(yamlText: string) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-rewind-config-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    vi.stubEnv("MINIMAX_DATA_DIR", root);
    return loadConfigFromFile(file, { dataDir: root });
  }

  it("is absent (ask every time) when the section is missing", () => {
    const config = loadWith("logLevel: info\n");
    expect(config.rewind).toBeUndefined();
  });

  it.each(["conversation", "conversation_and_files", "files"] as const)(
    "keeps the pinned scope %s",
    (scope) => {
      const config = loadWith(`rewind:\n  defaultScope: ${scope}\n`);
      expect(config.rewind).toEqual({ defaultScope: scope });
    },
  );

  it("drops an unknown scope instead of failing the load", () => {
    const config = loadWith("rewind:\n  defaultScope: everything\n");
    expect(config.rewind).toBeUndefined();
  });

  it("drops a malformed section", () => {
    const config = loadWith("rewind: nope\n");
    expect(config.rewind).toBeUndefined();
  });

  it("recognizes exactly the three scopes", () => {
    expect(isRewindScope("conversation")).toBe(true);
    expect(isRewindScope("conversation_and_files")).toBe(true);
    expect(isRewindScope("files")).toBe(true);
    expect(isRewindScope("both")).toBe(false);
    expect(isRewindScope("")).toBe(false);
    expect(isRewindScope(undefined)).toBe(false);
  });
});

describe("readRewindScopePreference", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function seed(yamlText: string): string {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-rewind-read-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    return file;
  }

  it("reads a pinned scope from a raw config file", () => {
    const file = seed("rewind:\n  defaultScope: files\n");
    expect(readRewindScopePreference(file)).toBe("files");
  });

  it("returns undefined for an invalid scope, a missing section and a missing file", () => {
    expect(readRewindScopePreference(seed("rewind:\n  defaultScope: nope\n"))).toBeUndefined();
    expect(readRewindScopePreference(seed("logLevel: info\n"))).toBeUndefined();
    expect(readRewindScopePreference(path.join(os.tmpdir(), "mcode-no-such-config.yaml"))).toBeUndefined();
  });
});

describe("updateLocalRewindScope", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function seed(yamlText: string): string {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-rewind-write-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    vi.stubEnv("MINIMAX_DATA_DIR", root);
    resetConfig();
    return file;
  }

  it("pins a scope and the preference reader sees it", async () => {
    const file = seed("logLevel: info\n");
    await updateLocalRewindScope("files");
    const config = loadConfigFromFile(file, { dataDir: root });
    expect(config.rewind).toEqual({ defaultScope: "files" });
    expect(readRewindScopePreference(file)).toBe("files");
    expect(fs.readFileSync(file, "utf8")).toContain("rewind:");
  });

  it("clears the pin, dropping the emptied section but keeping siblings", async () => {
    const file = seed("rewind:\n  defaultScope: files\n  other: keep-me\nlogLevel: info\n");
    await updateLocalRewindScope(undefined);
    expect(readRewindScopePreference(file)).toBeUndefined();
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).toContain("other: keep-me");
    expect(raw).not.toContain("defaultScope");

    const onlyFile = seed("rewind:\n  defaultScope: conversation\n");
    await updateLocalRewindScope(undefined);
    expect(fs.readFileSync(onlyFile, "utf8")).not.toContain("rewind:");
  });

  it("rejects a value that is not a rewind scope", async () => {
    seed("logLevel: info\n");
    await expect(
      updateLocalRewindScope("everything" as unknown as RewindScope),
    ).rejects.toThrow(/Invalid rewind scope/);
  });
});
