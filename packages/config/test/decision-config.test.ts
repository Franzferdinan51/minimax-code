import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DECISION_LAYER_DEFAULT_TIMEOUT_MS,
  resolveDecisionLayerEnabled,
  resolveDecisionTimeoutMs,
} from "../src/decision-config.js";
import { loadConfigFromFile } from "../src/file-loader.js";
import { resetConfig } from "../src/config.js";
import { updateLocalDecisionLayer } from "../src/local-model-provider-write.js";

describe("decisionLayer config parsing", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function loadWith(yamlText: string) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-decision-config-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    vi.stubEnv("MINIMAX_DATA_DIR", root);
    return loadConfigFromFile(file, { dataDir: root });
  }

  it("is absent (layer off) when the section is missing", () => {
    const config = loadWith("logLevel: info\n");
    expect(config.decisionLayer).toBeUndefined();
    expect(resolveDecisionLayerEnabled(config)).toBe(false);
    expect(resolveDecisionTimeoutMs(config)).toBe(DECISION_LAYER_DEFAULT_TIMEOUT_MS);
  });

  it("keeps a valid switch, model key and timeout", () => {
    const config = loadWith(
      "decisionLayer:\n  enabled: true\n  model: custom_provider:lmstudio/d1-2b\n  timeoutMs: 5000\n",
    );
    expect(config.decisionLayer).toEqual({
      enabled: true,
      model: "custom_provider:lmstudio/d1-2b",
      timeoutMs: 5000,
    });
    expect(resolveDecisionLayerEnabled(config)).toBe(true);
    expect(resolveDecisionTimeoutMs(config)).toBe(5000);
  });

  it("accepts any decision model key — the model is a role, never a name", () => {
    const config = loadWith(
      "decisionLayer:\n  enabled: true\n  model: custom_provider:lmstudio/some-future-decision-9b\n",
    );
    expect(config.decisionLayer?.model).toBe("custom_provider:lmstudio/some-future-decision-9b");
  });

  it("drops invalid fields one by one without dropping the switch", () => {
    const config = loadWith(
      "decisionLayer:\n  enabled: true\n  model: not-a-model-key\n  timeoutMs: 10\n",
    );
    expect(config.decisionLayer).toEqual({ enabled: true });
  });

  it("drops a non-boolean switch", () => {
    const config = loadWith("decisionLayer:\n  enabled: yes-please\n");
    expect(config.decisionLayer?.enabled).toBeUndefined();
    expect(resolveDecisionLayerEnabled(config)).toBe(false);
  });
});

describe("updateLocalDecisionLayer", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function seed(yamlText: string): string {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-decision-write-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    vi.stubEnv("MINIMAX_DATA_DIR", root);
    resetConfig();
    return file;
  }

  it("writes the switch and the model into the decisionLayer section", async () => {
    const file = seed("logLevel: info\n");
    await updateLocalDecisionLayer({ enabled: true });
    await updateLocalDecisionLayer({ model: "custom_provider:lmstudio/d1-omni-2b" });
    const config = loadConfigFromFile(file, { dataDir: root });
    expect(config.decisionLayer).toEqual({
      enabled: true,
      model: "custom_provider:lmstudio/d1-omni-2b",
    });
    expect(fs.readFileSync(file, "utf8")).toContain("decisionLayer:");
  });

  it("clears the model on an empty string (back to auto)", async () => {
    const file = seed("decisionLayer:\n  enabled: true\n  model: custom_provider:lmstudio/d1-2b\n");
    await updateLocalDecisionLayer({ model: "" });
    const config = loadConfigFromFile(file, { dataDir: root });
    expect(config.decisionLayer).toEqual({ enabled: true });
  });

  it("rejects a model value that is not a model key", async () => {
    seed("logLevel: info\n");
    await expect(updateLocalDecisionLayer({ model: "d1-2b" })).rejects.toThrow(/Invalid decision model/);
  });

  it("rejects an out-of-range timeout", async () => {
    seed("logLevel: info\n");
    await expect(updateLocalDecisionLayer({ timeoutMs: 5 })).rejects.toThrow(/Invalid decision timeout/);
  });
});
