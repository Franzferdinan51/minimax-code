import { describe, expect, it, vi } from "vitest";
import { McodeProviderApplication } from "../../src/provider/application.js";
import { runMcodeProviderCommand } from "../../src/cli/provider-command.js";

function createPort(options: {
  readonly minimaxSource: "token_plan" | "minimax_api_key";
  readonly minimaxHasApiKey: boolean;
  readonly customSelected: boolean;
}) {
  return {
    discoverUserModelsCandidate: vi.fn(async () => []),
    listProviderPresets: vi.fn(async () => []),
    getCodexOAuthStatus: vi.fn(async () => ({
      state: "hidden" as const,
      providerId: "openai-codex" as const,
    })),
    cancelCodexOAuthLogin: vi.fn(async () => ({
      state: "disconnected" as const,
      providerId: "openai-codex" as const,
    })),
    startCodexOAuthLogin: vi.fn(async () => ({
      state: "pending" as const,
      providerId: "openai-codex" as const,
      authUrl: "https://auth.openai.example/authorize",
    })),
    listUserModelProviders: vi.fn(async () => [
      {
        providerId: "custom_provider:lmstudio",
        name: "lmstudio",
        kind: "custom" as const,
        enabled: true,
        apiFormat: "openai-completions" as const,
        baseUrl: "http://127.0.0.1:1234/v1",
        hasApiKey: true,
        configRevision: "rev-1",
        maskedApiKey: "loca****ummy",
        models: [
          {
            modelId: "qwen-local",
            ...(options.customSelected ? { selected: true } : {}),
          },
        ],
      },
    ]),
    getMiniMaxApiKeyStatus: vi.fn(async () => ({
      hasApiKey: options.minimaxHasApiKey,
      ...(options.minimaxHasApiKey ? { maskedApiKey: "sk-****5678" } : {}),
    })),
    getMiniMaxModelSource: vi.fn(async () => options.minimaxSource),
    setMiniMaxModelSource: vi.fn(
      async (source: "token_plan" | "minimax_api_key") => source,
    ),
    upsertMiniMaxApiKey: vi.fn(async () => undefined),
    createUserModelProvider: vi.fn(async () => undefined),
    saveUserModelProviderCandidate: vi.fn(async () => ({
      success: true,
      provider: { providerId: "custom_provider:lmstudio" },
    })),
    updateUserModelProvider: vi.fn(async () => undefined),
    deleteUserModelProvider: vi.fn(async () => undefined),
    testUserModelProvider: vi.fn(async () => ({
      success: true,
      status: { state: "available" },
    })),
    testUserModel: vi.fn(async () => ({
      success: true,
      status: { state: "available" },
    })),
  };
}

async function listOutput(options: Parameters<typeof createPort>[0]): Promise<string> {
  const application = new McodeProviderApplication(createPort(options) as never);
  return runMcodeProviderCommand({
    version: "0.0.0-test",
    request: { action: "list" },
    createContext: async () => ({ application, shutdown: async () => undefined }),
  });
}

describe("provider list active source (local fork)", () => {
  it("never marks MiniMax OAuth active on a fresh, unsigned-in snapshot", async () => {
    const output = await listOutput({
      minimaxSource: "token_plan",
      minimaxHasApiKey: false,
      customSelected: false,
    });

    const oauthLine = output.split("\n").find((line) => line.includes("minimax_oauth"));
    expect(oauthLine).toBeDefined();
    expect(oauthLine).not.toContain("*");
    expect(oauthLine).not.toContain("active");
  });

  it("marks only the selected custom provider active, not MiniMax OAuth", async () => {
    const output = await listOutput({
      minimaxSource: "token_plan",
      minimaxHasApiKey: false,
      customSelected: true,
    });

    const starred = output.split("\n").filter((line) => line.startsWith("*"));
    expect(starred).toHaveLength(1);
    expect(starred[0]).toContain("custom_provider:lmstudio");
  });

  it("keeps a credentialed MiniMax API source active when nothing custom is selected", async () => {
    const output = await listOutput({
      minimaxSource: "minimax_api_key",
      minimaxHasApiKey: true,
      customSelected: false,
    });

    const apiLine = output.split("\n").find((line) => line.includes("minimax_api"));
    expect(apiLine).toBeDefined();
    expect(apiLine).toContain("*");
    expect(apiLine).toContain("active");
  });

  it("does not mark the MiniMax API source active without a saved key", async () => {
    const output = await listOutput({
      minimaxSource: "minimax_api_key",
      minimaxHasApiKey: false,
      customSelected: false,
    });

    const apiLine = output.split("\n").find((line) => line.includes("minimax_api"));
    expect(apiLine).toBeDefined();
    expect(apiLine).not.toContain("*");
    expect(apiLine).not.toContain("active");
  });
});
