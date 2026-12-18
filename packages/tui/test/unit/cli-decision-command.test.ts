import { describe, expect, it, vi } from "vitest";

import type { Config } from "@mavis/config";

import {
  runMcodeDecisionCommand,
  type RunMcodeDecisionCommandDependencies,
} from "../../src/cli/decision-command.js";

const CATALOG = [
  { id: "qwen4-35b-a3b-mlx-ad", type: "vlm" },
  { id: "d1-2b", type: "decision" },
  { id: "d1-omni-2b", type: "decision" },
];

function fakeConfig(decisionLayer?: Config["decisionLayer"]): Config {
  return {
    custom_provider: {
      lmstudio: {
        name: "lmstudio",
        kind: "custom",
        enabled: true,
        api: "openai-completions",
        options: { baseURL: "http://127.0.0.1:1234/v1", apiKey: "test-key" },
        models: {},
      },
    },
    ...(decisionLayer ? { decisionLayer } : {}),
  } as unknown as Config;
}

function fakeFetch(catalog: readonly { id: string; type?: string }[] | null) {
  return (async () => {
    if (catalog === null) throw new Error("connection refused");
    return new Response(JSON.stringify({ data: catalog }), { status: 200 });
  }) as unknown as typeof fetch;
}

function deps(
  config: Config,
  catalog: readonly { id: string; type?: string }[] | null = CATALOG,
): RunMcodeDecisionCommandDependencies & {
  writes: { enabled?: boolean; model?: string; timeoutMs?: number }[];
} {
  const writes: { enabled?: boolean; model?: string; timeoutMs?: number }[] = [];
  return {
    writes,
    readConfig: () => config,
    readConfigPath: () => "/tmp/mcode-test/config.yaml",
    writeDecisionLayer: (async (input: { enabled?: boolean; model?: string; timeoutMs?: number }) => {
      writes.push(input);
      return { config };
    }) as RunMcodeDecisionCommandDependencies["writeDecisionLayer"],
    fetchFn: fakeFetch(catalog),
  };
}

describe("mcode decision command", () => {
  it("status reports the layer off and the model on auto by default", async () => {
    const output = await runMcodeDecisionCommand({ action: "status" }, deps(fakeConfig()));
    expect(output).toContain("Decision layer: off");
    expect(output).toContain("Decision model: auto");
    expect(output).toContain("Config: /tmp/mcode-test/config.yaml");
  });

  it("status reports a verified decision model when one is set", async () => {
    const output = await runMcodeDecisionCommand(
      { action: "status" },
      deps(fakeConfig({ enabled: true, model: "custom_provider:lmstudio/d1-omni-2b" })),
    );
    expect(output).toContain("Decision layer: on");
    expect(output).toContain("custom_provider:lmstudio/d1-omni-2b (decision model)");
  });

  it("status warns when the configured model is not a decision model", async () => {
    const output = await runMcodeDecisionCommand(
      { action: "status" },
      deps(fakeConfig({ enabled: true, model: "custom_provider:lmstudio/qwen4-35b-a3b-mlx-ad" })),
    );
    expect(output).toContain("WARNING");
    expect(output).toContain("will not call it");
  });

  it("on and off write only the switch", async () => {
    const onDeps = deps(fakeConfig());
    const onOutput = await runMcodeDecisionCommand({ action: "on" }, onDeps);
    expect(onDeps.writes).toEqual([{ enabled: true }]);
    expect(onOutput).toContain("Decision layer on");
    const offDeps = deps(fakeConfig({ enabled: true }));
    const offOutput = await runMcodeDecisionCommand({ action: "off" }, offDeps);
    expect(offDeps.writes).toEqual([{ enabled: false }]);
    expect(offOutput).toContain("No decision-model calls will be made");
  });

  it("models lists only the decision-typed catalog entries", async () => {
    const output = await runMcodeDecisionCommand({ action: "models" }, deps(fakeConfig()));
    expect(output.split("\n")).toEqual([
      "custom_provider:lmstudio/d1-2b",
      "custom_provider:lmstudio/d1-omni-2b",
    ]);
  });

  it("model accepts a decision model and writes it", async () => {
    const d = deps(fakeConfig());
    const output = await runMcodeDecisionCommand(
      { action: "model", model: "custom_provider:lmstudio/d1-2b" },
      d,
    );
    expect(d.writes).toEqual([{ model: "custom_provider:lmstudio/d1-2b" }]);
    expect(output).toContain("verified decision model");
  });

  it("model refuses a chat model — the pool is decision models only", async () => {
    const d = deps(fakeConfig());
    await expect(
      runMcodeDecisionCommand(
        { action: "model", model: "custom_provider:lmstudio/qwen4-35b-a3b-mlx-ad" },
        d,
      ),
    ).rejects.toThrow(/not a decision model/);
    expect(d.writes).toEqual([]);
  });

  it("model writes unverified when the catalog is unreachable", async () => {
    const d = deps(fakeConfig(), null);
    const output = await runMcodeDecisionCommand(
      { action: "model", model: "custom_provider:lmstudio/d1-2b" },
      d,
    );
    expect(d.writes).toEqual([{ model: "custom_provider:lmstudio/d1-2b" }]);
    expect(output).toContain("not verified");
  });

  it("model auto clears the selection", async () => {
    const d = deps(fakeConfig({ enabled: true, model: "custom_provider:lmstudio/d1-2b" }));
    await runMcodeDecisionCommand({ action: "model", model: "auto" }, d);
    expect(d.writes).toEqual([{ model: "" }]);
  });

  it("model rejects an unconfigured provider", async () => {
    const d = deps(fakeConfig());
    await expect(
      runMcodeDecisionCommand({ action: "model", model: "custom_provider:elsewhere/d1-2b" }, d),
    ).rejects.toThrow(/not a configured loopback provider/);
    expect(d.writes).toEqual([]);
  });
});
