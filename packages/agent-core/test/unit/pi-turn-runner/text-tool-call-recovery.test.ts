import type { StreamFn } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import {
  extractTextToolCalls,
  recoverTextToolCalls,
  withTextToolCallRecovery,
} from "../../../src/pi-turn-runner/text-tool-call-recovery.js";

// Models behind OpenAI-compatible endpoints (LM Studio locals) sometimes
// emit tool calls as JSON text instead of structured calls; without
// recovery the turn ends as a plain reply and nothing runs.

function assistantMessage(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "custom_provider:fixture",
    model: "fixture-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}

describe("extractTextToolCalls", () => {
  it("finds a bare one-line call", () => {
    expect(extractTextToolCalls('{"name": "bash", "arguments": {"command": "ls"}}')).toEqual([
      { name: "bash", arguments: { command: "ls" } },
    ]);
  });

  it("finds calls in fenced blocks and prose, in order", () => {
    const text = [
      "I'll check the directory, then read the file.",
      '```json\n{"name": "bash", "arguments": {"command": "ls /tmp"}}\n```',
      '{"name": "read", "arguments": {"path": "/tmp/a.txt"}}',
    ].join("\n");
    expect(extractTextToolCalls(text).map((call) => call.name)).toEqual(["bash", "read"]);
  });

  it("keeps braces inside argument strings intact", () => {
    const text = '{"name": "write", "arguments": {"content": "a {b} c"}}';
    expect(extractTextToolCalls(text)).toEqual([
      { name: "write", arguments: { content: "a {b} c" } },
    ]);
  });

  it("accepts arguments encoded as a JSON string", () => {
    const text = '{"name": "bash", "arguments": "{\\"command\\": \\"pwd\\"}"}';
    expect(extractTextToolCalls(text)).toEqual([{ name: "bash", arguments: { command: "pwd" } }]);
  });

  it("finds a call nested inside a non-call object", () => {
    const text = '{"wrapper": {"name": "bash", "arguments": {"command": "ls"}}}';
    expect(extractTextToolCalls(text).map((call) => call.name)).toEqual(["bash"]);
  });

  it("skips JSON that is not a call", () => {
    expect(extractTextToolCalls('{"name": "just-a-name"}')).toEqual([]);
    expect(extractTextToolCalls('{"name": 42, "arguments": {}}')).toEqual([]);
    expect(extractTextToolCalls('{"name": "bash", "arguments": [1, 2]}')).toEqual([]);
    expect(extractTextToolCalls('{"unrelated": true}')).toEqual([]);
    expect(extractTextToolCalls("no json at all {")).toEqual([]);
  });

  it("recovers the flattened shape only for known tool names", () => {
    const text = '{"name": "run_code", "code": "return 1;", "description": "demo"}';
    expect(extractTextToolCalls(text, new Set(["run_code"]))).toEqual([
      { name: "run_code", arguments: { code: "return 1;", description: "demo" } },
    ]);
    // Without a catalog the same span is ordinary data, and an unknown
    // name stays data too.
    expect(extractTextToolCalls(text)).toEqual([]);
    expect(extractTextToolCalls(text, new Set(["bash"]))).toEqual([]);
  });

  it("recovers an unknown name in the nested shape so it can be reported back", () => {
    const text = '{"name": "skill", "arguments": {"name": "browser-use"}}';
    expect(extractTextToolCalls(text)).toEqual([
      { name: "skill", arguments: { name: "browser-use" } },
    ]);
  });
});

describe("recoverTextToolCalls", () => {
  it("appends recovered calls and marks the message as tool use", () => {
    const message = assistantMessage([
      { type: "text", text: 'Working on it.\n{"name": "bash", "arguments": {"command": "ls"}}' },
    ]);
    const recovered = recoverTextToolCalls(message);
    expect(recovered).not.toBe(message);
    expect(recovered.stopReason).toBe("toolUse");
    expect(recovered.content.at(-1)).toMatchObject({
      type: "toolCall",
      name: "bash",
      arguments: { command: "ls" },
    });
    expect(recovered.content.at(-1)).toHaveProperty(
      "id",
      expect.stringMatching(/^text-tool-call-/),
    );
    // The original text stays: the transcript keeps what the model said.
    expect(recovered.content[0]).toEqual(message.content[0]);
  });

  it("gives distinct ids when the same call text appears in two messages", () => {
    // Canonical history rejects a tool call identity that repeats anywhere
    // in the session, and a model may well repeat the same JSON later.
    const text = '{"name": "frobnicate_widget", "arguments": {"widget_id": 7}}';
    const first = recoverTextToolCalls(assistantMessage([{ type: "text", text }]));
    const second = recoverTextToolCalls(assistantMessage([{ type: "text", text }]));
    const firstId = first.content.at(-1);
    const secondId = second.content.at(-1);
    expect(firstId).toMatchObject({ type: "toolCall" });
    expect(secondId).toMatchObject({ type: "toolCall" });
    expect(firstId).not.toEqual(secondId);
  });

  it("leaves a message with structured calls untouched", () => {
    const message = assistantMessage(
      [{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } }],
      "toolUse",
    );
    expect(recoverTextToolCalls(message)).toBe(message);
  });

  it("leaves plain text and failed responses untouched", () => {
    const plain = assistantMessage([{ type: "text", text: "All done." }]);
    expect(recoverTextToolCalls(plain)).toBe(plain);
    const failed = assistantMessage(
      [{ type: "text", text: '{"name": "bash", "arguments": {}}' }],
      "error",
    );
    expect(recoverTextToolCalls(failed)).toBe(failed);
  });
});

describe("withTextToolCallRecovery", () => {
  const MODEL = { id: "fixture-model" } as Model<any>;
  const CONTEXT: Context = { messages: [] };

  function streamOf(message: AssistantMessage): AssistantMessageEventStream {
    const events = [
      { type: "start", partial: message },
      { type: "done", reason: message.stopReason, message },
    ] as const;
    return {
      [Symbol.asyncIterator]() {
        let index = 0;
        return {
          async next() {
            const value = events[index];
            index += 1;
            return value ? { value, done: false } : { value: undefined, done: true };
          },
        };
      },
      result: async () => message,
    } as unknown as AssistantMessageEventStream;
  }

  it("recovers calls from the final message and reports their names", async () => {
    const message = assistantMessage([
      { type: "text", text: '{"name": "skill", "arguments": {"name": "x"}}' },
    ]);
    const inner = (() => streamOf(message)) as unknown as StreamFn;
    const reported: string[][] = [];
    const streamFn = withTextToolCallRecovery(inner, (names) => reported.push([...names]));
    const stream = await streamFn(MODEL, CONTEXT, {});
    for await (const event of stream) void event;
    const final = await stream.result();
    expect(final.content.at(-1)).toMatchObject({ type: "toolCall", name: "skill" });
    expect(reported).toEqual([["skill"]]);
  });

  it("passes structured responses through without reporting", async () => {
    const message = assistantMessage(
      [{ type: "toolCall", id: "call_1", name: "bash", arguments: {} }],
      "toolUse",
    );
    const inner = (() => streamOf(message)) as unknown as StreamFn;
    let reported = false;
    const streamFn = withTextToolCallRecovery(inner, () => {
      reported = true;
    });
    const stream = await streamFn(MODEL, CONTEXT, {});
    expect(await stream.result()).toBe(message);
    expect(reported).toBe(false);
  });
});
