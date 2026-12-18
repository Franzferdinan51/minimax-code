import { afterEach, describe, expect, it } from "vitest";

import type { LocalConversationRuntimeConfig } from "../../../src/service/model-system/contracts.js";
import {
  clearDecisionCatalogCache,
  isLoopbackUrl,
  parseDecisionModelKey,
  parseRouteAnswer,
  requestRouteDecision,
  selectDecisionModel,
  tierToEffort,
  type DecisionTarget,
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

describe("tierToEffort", () => {
  it("maps tiers the way grok-local does (tiers only reach low/medium/high)", () => {
    expect(tierToEffort("edge")).toBe("low");
    expect(tierToEffort("economy")).toBe("low");
    expect(tierToEffort("balanced")).toBe("medium");
    expect(tierToEffort("heavy")).toBe("high");
  });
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

describe("parseRouteAnswer", () => {
  it("parses a well-formed route answer", () => {
    const parsed = parseRouteAnswer({
      model: "d1-2b",
      answers: {
        route: {
          type: "choice",
          choice: "economy",
          probabilities: { edge: 0.48, economy: 0.49, balanced: 0.02, heavy: 0.004 },
          confidence: 0.49,
        },
      },
    });
    expect(parsed?.tier).toBe("economy");
    expect(parsed?.confidence).toBeCloseTo(0.49);
    expect(parsed?.probabilities.economy).toBeCloseTo(0.49);
  });

  it("rejects a choice outside the tiers and malformed payloads", () => {
    expect(parseRouteAnswer({ answers: { route: { choice: "ultra" } } })).toBeUndefined();
    expect(parseRouteAnswer({ answers: {} })).toBeUndefined();
    expect(parseRouteAnswer(null)).toBeUndefined();
    expect(parseRouteAnswer("route")).toBeUndefined();
  });

  it("falls back to the chosen tier's probability when confidence is absent", () => {
    const parsed = parseRouteAnswer({
      answers: { route: { choice: "heavy", probabilities: { heavy: 0.8 } } },
    });
    expect(parsed?.confidence).toBeCloseTo(0.8);
  });
});

describe("requestRouteDecision", () => {
  const target: DecisionTarget = {
    providerName: "lmstudio",
    modelId: "d1-2b",
    origin: "http://127.0.0.1:1234",
    apiKey: "test-key",
  };

  it("posts the route contract to the decision endpoint and maps the verdict", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          answers: { route: { choice: "balanced", confidence: 0.7, probabilities: { balanced: 0.7 } } },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const verdict = await requestRouteDecision(target, "Fix the flaky test in the parser", 5_000, fetchFn);
    expect(verdict).toEqual({
      tier: "balanced",
      effort: "medium",
      confidence: 0.7,
      probabilities: { balanced: 0.7 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:1234/v1/systemone");
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      model: string;
      state: string;
      questions: { route: { type: string; criteria: Record<string, string> } };
    };
    expect(body.model).toBe("d1-2b");
    expect(body.state).toBe("Fix the flaky test in the parser");
    expect(body.questions.route.type).toBe("choice");
    expect(Object.keys(body.questions.route.criteria)).toEqual(["edge", "economy", "balanced", "heavy"]);
  });

  it("fails open on HTTP errors, network errors and malformed answers", async () => {
    const httpError = (async () =>
      new Response("nope", { status: 500 })) as unknown as typeof fetch;
    expect(await requestRouteDecision(target, "task", 5_000, httpError)).toBeUndefined();
    const networkError = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect(await requestRouteDecision(target, "task", 5_000, networkError)).toBeUndefined();
    const malformed = (async () =>
      new Response(JSON.stringify({ answers: { route: { choice: "whenever" } } }), {
        status: 200,
      })) as unknown as typeof fetch;
    expect(await requestRouteDecision(target, "task", 5_000, malformed)).toBeUndefined();
  });
});
