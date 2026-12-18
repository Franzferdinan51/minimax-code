import { afterEach, describe, expect, it } from "vitest";

import type { LocalConversationRuntimeConfig } from "../../../src/service/model-system/contracts.js";
import {
  applyDecisionToolPruning,
  chunkToolCandidates,
  clearDecisionCatalogCache,
  DECISION_TOOL_CANDIDATES,
  isLoopbackUrl,
  parseDecisionModelKey,
  parseToolScores,
  planToolGuidance,
  requestToolScores,
  selectDecisionModel,
  selectToolCandidates,
  type DecisionTarget,
  type DecisionToolCandidate,
} from "../../../src/service/turn-system/agent-host/preparation/decision-layer.js";

type RuntimeConfigSlice = Pick<LocalConversationRuntimeConfig, "custom_provider" | "decisionLayer">;

const CATALOG = [
  { id: "qwen4-35b-a3b-mlx-ad", type: "vlm" },
  { id: "d1-2b", type: "decision" },
  { id: "d1-omni-2b", type: "decision" },
  { id: "text-embedding-nomic-embed-text-v1.5", type: "embeddings" },
];

function configWith(model?: string): RuntimeConfigSlice {
  return {
    custom_provider: {
      lmstudio: {
        options: { baseURL: "http://127.0.0.1:1234/v1", apiKey: "test-key" },
        models: {},
      },
    },
    ...(model ? { decisionLayer: { enabled: true, model } } : { decisionLayer: { enabled: true } }),
  };
}

function fakeFetch(catalog: readonly { id: string; type?: string }[] | undefined) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (catalog === undefined) throw new Error("connection refused");
    return new Response(JSON.stringify({ data: catalog }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

afterEach(() => {
  clearDecisionCatalogCache();
});

describe("isLoopbackUrl", () => {
  it("accepts loopback http only", () => {
    expect(isLoopbackUrl("http://127.0.0.1:1234/v1")).toBe(true);
    expect(isLoopbackUrl("http://localhost:1234/v1")).toBe(true);
    expect(isLoopbackUrl("https://127.0.0.1:1234/v1")).toBe(false);
    expect(isLoopbackUrl("http://192.0.2.10:1234/v1")).toBe(false);
    expect(isLoopbackUrl("not a url")).toBe(false);
  });
});

describe("parseDecisionModelKey", () => {
  it("splits provider and model at the first slash", () => {
    expect(parseDecisionModelKey("custom_provider:lmstudio/d1-2b")).toEqual({
      providerName: "lmstudio",
      modelId: "d1-2b",
    });
    expect(parseDecisionModelKey("lmstudio/some/decision-model")).toEqual({
      providerName: "lmstudio",
      modelId: "some/decision-model",
    });
    expect(parseDecisionModelKey("d1-2b")).toBeUndefined();
  });
});

describe("selectDecisionModel", () => {
  it("accepts the configured decision model", async () => {
    const { fetchFn } = fakeFetch(CATALOG);
    const selection = await selectDecisionModel(configWith("custom_provider:lmstudio/d1-2b"), fetchFn);
    expect(selection).toEqual({
      target: {
        providerName: "lmstudio",
        modelId: "d1-2b",
        origin: "http://127.0.0.1:1234",
        apiKey: "test-key",
      },
    });
  });

  it("accepts any decision-typed model — membership is the catalog tag, never the name", async () => {
    const catalog = [...CATALOG, { id: "some-future-decision-9b", type: "decision" }];
    const { fetchFn } = fakeFetch(catalog);
    const selection = await selectDecisionModel(
      configWith("custom_provider:lmstudio/some-future-decision-9b"),
      fetchFn,
    );
    expect("target" in selection && selection.target.modelId).toBe("some-future-decision-9b");
  });

  it("rejects a configured chat model: the pool is decision models only", async () => {
    const { fetchFn } = fakeFetch(CATALOG);
    const selection = await selectDecisionModel(
      configWith("custom_provider:lmstudio/qwen4-35b-a3b-mlx-ad"),
      fetchFn,
    );
    expect(selection).toEqual({ error: "not-a-decision-model" });
  });

  it("auto-selects the first decision-typed model when none is configured", async () => {
    const { fetchFn } = fakeFetch(CATALOG);
    const selection = await selectDecisionModel(configWith(), fetchFn);
    expect("target" in selection && selection.target.modelId).toBe("d1-2b");
  });

  it("fails open when the catalog is unreachable", async () => {
    const { fetchFn } = fakeFetch(undefined);
    const selection = await selectDecisionModel(configWith("custom_provider:lmstudio/d1-2b"), fetchFn);
    expect(selection).toEqual({ error: "catalog-unavailable" });
  });

  it("fails open when the configured provider does not exist", async () => {
    const { fetchFn } = fakeFetch(CATALOG);
    const selection = await selectDecisionModel(configWith("custom_provider:elsewhere/d1-2b"), fetchFn);
    expect(selection).toEqual({ error: "provider-not-found" });
  });

  it("ignores non-loopback providers entirely", async () => {
    const { fetchFn } = fakeFetch(CATALOG);
    const selection = await selectDecisionModel(
      {
        custom_provider: {
          remote: { options: { baseURL: "http://192.0.2.10:1234/v1" }, models: {} },
        },
        decisionLayer: { enabled: true },
      },
      fetchFn,
    );
    expect(selection).toEqual({ error: "no-loopback-provider" });
  });
});

const CANDIDATES: readonly DecisionToolCandidate[] = [
  { name: "read", description: "Read the contents of a file." },
  { name: "bash", description: "Run a shell command." },
  { name: "website_deploy", description: "Deploy a website to hosting." },
];

describe("parseToolScores", () => {
  it("reads P(needed) from each noul answer, keyed in candidate order", () => {
    const scores = parseToolScores(
      {
        model: "d1-2b",
        answers: {
          tool_0: { type: "noul", noul: 0.98 },
          tool_1: { type: "noul", noul: 0.77 },
          tool_2: { type: "noul", noul: 0.03 },
        },
      },
      CANDIDATES,
    );
    expect(scores?.get("read")).toBeCloseTo(0.98);
    expect(scores?.get("bash")).toBeCloseTo(0.77);
    expect(scores?.get("website_deploy")).toBeCloseTo(0.03);
  });

  it("falls back to probabilities.yes when the noul field is absent", () => {
    const scores = parseToolScores(
      { answers: { tool_0: { type: "noul", probabilities: { yes: 0.6, no: 0.4 } } } },
      CANDIDATES,
    );
    expect(scores?.get("read")).toBeCloseTo(0.6);
    expect(scores?.size).toBe(1);
  });

  it("leaves a tool without a readable verdict out of the map — it is never pruned", () => {
    const scores = parseToolScores(
      { answers: { tool_1: { type: "noul", noul: 0.9 } } },
      CANDIDATES,
    );
    expect(scores?.size).toBe(1);
    expect(scores?.has("read")).toBe(false);
    expect(scores?.has("website_deploy")).toBe(false);
  });

  it("rejects malformed payloads and empty answer sets", () => {
    expect(parseToolScores(null, CANDIDATES)).toBeUndefined();
    expect(parseToolScores("answers", CANDIDATES)).toBeUndefined();
    expect(parseToolScores({ answers: {} }, CANDIDATES)).toBeUndefined();
    expect(parseToolScores({ answers: { tool_0: { type: "noul" } } }, CANDIDATES)).toBeUndefined();
  });

  it("clamps out-of-range probabilities into [0, 1]", () => {
    const scores = parseToolScores(
      { answers: { tool_0: { noul: 1.4 }, tool_1: { noul: -0.2 } } },
      CANDIDATES,
    );
    expect(scores?.get("read")).toBe(1);
    expect(scores?.get("bash")).toBe(0);
  });
});

describe("requestToolScores", () => {
  const target: DecisionTarget = {
    providerName: "lmstudio",
    modelId: "d1-2b",
    origin: "http://127.0.0.1:1234",
    apiKey: "test-key",
  };

  it("posts one batched noul question per tool and returns the scores", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          answers: {
            tool_0: { type: "noul", noul: 0.98 },
            tool_1: { type: "noul", noul: 0.77 },
            tool_2: { type: "noul", noul: 0.03 },
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const scores = await requestToolScores(
      target,
      "Read README.md and summarize the project",
      CANDIDATES,
      5_000,
      fetchFn,
    );
    expect(scores?.get("read")).toBeCloseTo(0.98);
    expect(scores?.get("website_deploy")).toBeCloseTo(0.03);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:1234/v1/systemone");
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      model: string;
      state: string;
      questions: Record<string, { type: string; instructions: string }>;
    };
    expect(body.model).toBe("d1-2b");
    expect(body.state).toBe("Read README.md and summarize the project");
    expect(Object.keys(body.questions)).toEqual(["tool_0", "tool_1", "tool_2"]);
    expect(body.questions.tool_0?.type).toBe("noul");
    expect(body.questions.tool_0?.instructions).toContain("Tool: read");
    expect(body.questions.tool_0?.instructions).toContain("This tool is needed to complete the task.");
    expect(body.questions.tool_2?.instructions).toContain("Tool: website_deploy");
  });

  it("fails open on HTTP errors, network errors and malformed answers", async () => {
    const httpError = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    expect(await requestToolScores(target, "task", CANDIDATES, 5_000, httpError)).toBeUndefined();
    const networkError = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect(await requestToolScores(target, "task", CANDIDATES, 5_000, networkError)).toBeUndefined();
    const malformed = (async () =>
      new Response(JSON.stringify({ answers: { route: { choice: "heavy" } } }), {
        status: 200,
      })) as unknown as typeof fetch;
    expect(await requestToolScores(target, "task", CANDIDATES, 5_000, malformed)).toBeUndefined();
  });

  it("makes no call at all for an empty candidate list", async () => {
    let called = false;
    const fetchFn = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await requestToolScores(target, "task", [], 5_000, fetchFn)).toBeUndefined();
    expect(called).toBe(false);
  });
});

describe("planToolGuidance", () => {
  it("ranks most-needed first and prunes the confidently unneeded", () => {
    const guidance = planToolGuidance(
      new Map([
        ["website_deploy", 0.03],
        ["read", 0.98],
        ["bash", 0.77],
        ["web_search", 0.15],
      ]),
    );
    expect(guidance.uncertain).toBe(false);
    expect(guidance.scores.map((score) => score.name)).toEqual([
      "read",
      "bash",
      "web_search",
      "website_deploy",
    ]);
    expect(guidance.pruned).toEqual(["web_search", "website_deploy"]);
  });

  it("prunes nothing when the verdict cannot discriminate (uncertain)", () => {
    const guidance = planToolGuidance(
      new Map([
        ["read", 0.55],
        ["bash", 0.4],
        ["website_deploy", 0.02],
      ]),
    );
    expect(guidance.uncertain).toBe(true);
    expect(guidance.pruned).toEqual([]);
  });

  it("treats a top score of exactly 0.70 as discriminating and exactly 0.20 as prunable", () => {
    const guidance = planToolGuidance(
      new Map([
        ["read", 0.7],
        ["website_deploy", 0.2],
        ["bash", 0.21],
      ]),
    );
    expect(guidance.uncertain).toBe(false);
    expect(guidance.pruned).toEqual(["website_deploy"]);
  });

  it("never prunes a protected tool, however low it scores", () => {
    const guidance = planToolGuidance(
      new Map([
        ["read", 0.95],
        ["website_deploy", 0.01],
      ]),
      new Set(["website_deploy"]),
    );
    expect(guidance.pruned).toEqual([]);
  });

  it("never empties the scored surface", () => {
    const guidance = planToolGuidance(new Map([["read", 0.9]]));
    expect(guidance.pruned).toEqual([]);
    const empty = planToolGuidance(new Map());
    expect(empty.uncertain).toBe(true);
    expect(empty.pruned).toEqual([]);
  });
});

describe("selectToolCandidates", () => {
  it("offers the full candidate table when the profile selects nothing", () => {
    const { candidates, protectedNames } = selectToolCandidates(undefined);
    expect(candidates.map((candidate) => candidate.name)).toContain("read");
    expect(candidates.map((candidate) => candidate.name)).toContain("website_deploy");
    expect(protectedNames.size).toBe(0);
  });

  it("excludes tools the profile already disallows and protects its explicit picks", () => {
    const { candidates, protectedNames } = selectToolCandidates({
      tools: ["bash", "grep"],
      disallowedTools: ["website_deploy"],
    });
    const names = candidates.map((candidate) => candidate.name);
    expect(names).not.toContain("website_deploy");
    expect(names).toContain("bash");
    expect(protectedNames).toEqual(new Set(["bash", "grep"]));
  });

  it("a disallowed pick is not protected — the profile's own ban wins", () => {
    const { protectedNames } = selectToolCandidates({
      tools: ["bash"],
      disallowedTools: ["bash"],
    });
    expect(protectedNames.size).toBe(0);
  });
});

describe("applyDecisionToolPruning", () => {
  const configWith = (selection?: Record<string, unknown>) => ({
    system_prompt: "prompt",
    agent_profile: {
      exact_owner_name: "agent",
      ...(selection ? { config_selection: selection } : {}),
    },
  });

  it("merges pruned names into config_selection.disallowedTools", () => {
    const next = applyDecisionToolPruning(
      configWith({ tools: ["read"] }),
      ["website_deploy", "web_search"],
    );
    const profile = next?.agent_profile as { config_selection: { disallowedTools: string[] } };
    expect(profile.config_selection.disallowedTools).toEqual(["website_deploy", "web_search"]);
  });

  it("creates config_selection when the profile carries none, keeping existing bans", () => {
    const created = applyDecisionToolPruning(configWith(), ["bash"]);
    const createdProfile = created?.agent_profile as {
      config_selection: { disallowedTools: string[] };
    };
    expect(createdProfile.config_selection.disallowedTools).toEqual(["bash"]);
    const merged = applyDecisionToolPruning(
      configWith({ disallowedTools: ["bash"] }),
      ["web_search"],
    );
    const mergedProfile = merged?.agent_profile as {
      config_selection: { disallowedTools: string[] };
    };
    expect(mergedProfile.config_selection.disallowedTools).toEqual(["bash", "web_search"]);
  });

  it("never mutates the input config", () => {
    const input = configWith({ disallowedTools: ["bash"] });
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    applyDecisionToolPruning(input, ["web_search"]);
    expect(input).toEqual(snapshot);
  });

  it("is undefined when there is nothing to apply or nowhere to apply it", () => {
    expect(applyDecisionToolPruning(configWith(), [])).toBeUndefined();
    expect(applyDecisionToolPruning({ system_prompt: "prompt" }, ["bash"])).toBeUndefined();
    expect(
      applyDecisionToolPruning(configWith({ disallowedTools: ["bash"] }), ["bash"]),
    ).toBeUndefined();
  });
});

describe("chunkToolCandidates", () => {
  it("keeps every chunk inside the token budget and covers each candidate once", () => {
    const chunks = chunkToolCandidates(600, DECISION_TOOL_CANDIDATES);
    expect(chunks.length).toBeGreaterThan(1);
    const seen = chunks.flatMap((chunk) => chunk.map((candidate) => candidate.name));
    expect(seen).toEqual(DECISION_TOOL_CANDIDATES.map((candidate) => candidate.name));
  });

  it("fits a short state and few tools in one chunk", () => {
    const chunks = chunkToolCandidates(40, CANDIDATES);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toHaveLength(3);
  });
});

describe("requestToolScores chunking", () => {
  const target: DecisionTarget = {
    providerName: "lmstudio",
    modelId: "d1-2b",
    origin: "http://127.0.0.1:1234",
    apiKey: "test-key",
  };

  function answeringFetch(failFirstCall = false) {
    const answered: string[] = [];
    let calls = 0;
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (failFirstCall && calls === 1) return new Response("too large", { status: 500 });
      const body = JSON.parse(String(init?.body)) as {
        questions: Record<string, { instructions: string }>;
      };
      const answers: Record<string, { type: string; noul: number }> = {};
      for (const [key, question] of Object.entries(body.questions)) {
        const name = /Tool: (\S+) —/.exec(question.instructions)?.[1] ?? key;
        answered.push(name);
        answers[key] = { type: "noul", noul: 0.9 };
      }
      return new Response(JSON.stringify({ answers }), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchFn, answered, calls: () => calls };
  }

  it("chunks the full candidate table and merges every verdict", async () => {
    const { fetchFn, answered, calls } = answeringFetch();
    const scores = await requestToolScores(
      target,
      "x".repeat(600),
      DECISION_TOOL_CANDIDATES,
      5_000,
      fetchFn,
    );
    expect(calls()).toBeGreaterThan(1);
    expect(scores?.size).toBe(DECISION_TOOL_CANDIDATES.length);
    expect(new Set(answered).size).toBe(DECISION_TOOL_CANDIDATES.length);
  });

  it("a refused chunk costs only its own tools their verdict", async () => {
    const { fetchFn, calls } = answeringFetch(true);
    const scores = await requestToolScores(
      target,
      "x".repeat(600),
      DECISION_TOOL_CANDIDATES,
      5_000,
      fetchFn,
    );
    expect(calls()).toBeGreaterThan(1);
    expect(scores).toBeDefined();
    expect(scores!.size).toBeLessThan(DECISION_TOOL_CANDIDATES.length);
    expect(scores!.size).toBeGreaterThan(0);
  });
});
