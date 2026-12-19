import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { PiBeforeLlmCallHookInput } from '@mavis/agent-core/pi-turn-runner';
import { describe, expect, it } from 'vitest';

import { validateCanonicalHistoryMessages } from '../../history/canonical-history-validation.js';
import {
  createContextMeterReminder,
  formatContextMeterLine,
} from './context-meter-reminder.js';

const SESSION_ID = 'ses_meter_1';
const MODEL = {
  id: 'test-model',
  name: 'test-model',
  api: 'anthropic-messages',
  provider: 'test-provider',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 8_192,
} as Model<Api>;

function message(value: Record<string, unknown>): AgentMessage {
  return value as unknown as AgentMessage;
}

function user(text: string, timestamp: number): AgentMessage {
  return message({ role: 'user', content: [{ type: 'text', text }], timestamp });
}

function assistant(
  usage: Record<string, number>,
  timestamp: number,
  stopReason = 'stop',
): AgentMessage {
  return message({
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    usage,
    stopReason,
    timestamp,
  });
}

function hookInput(messages: AgentMessage[]): PiBeforeLlmCallHookInput {
  return {
    sessionId: SESSION_ID,
    turnId: 'turn-2',
    phase: 'initial',
    messages,
    canonicalMessages: messages,
    model: MODEL,
    thinkingLevel: 'off',
  } as PiBeforeLlmCallHookInput;
}

describe('formatContextMeterLine', () => {
  it('reports usage and percent', () => {
    const line = formatContextMeterLine(41_203, 128_000, 0);
    expect(line).toContain('41203 of 128000 tokens used');
    expect(line).toContain('(32% of the context window)');
    expect(line).toContain('after the last turn.');
    expect(line).not.toContain('compacted');
  });

  it('mentions compactions when they happened', () => {
    const line = formatContextMeterLine(120_000, 128_000, 2);
    expect(line).toContain('(93%');
    expect(line).toContain('compacted this session 2 time(s)');
  });

  it('never exceeds 100 percent', () => {
    expect(formatContextMeterLine(200_000, 128_000, 0)).toContain('(100%');
  });
});

describe('createContextMeterReminder', () => {
  it('stays silent until a real usage report exists (turn one)', async () => {
    const hook = createContextMeterReminder();
    expect(await hook(hookInput([user('hello', 1)]))).toBeUndefined();
  });

  it('appends the meter once per turn from the last assistant usage', async () => {
    const hook = createContextMeterReminder();
    const history = [
      user('first', 1),
      assistant({ input: 40_000, output: 1_203, cacheRead: 0, cacheWrite: 0 }, 2),
      user('second', 3),
    ];
    const decision = await hook(hookInput(history));
    expect(decision?.type).toBe('appendMessage');
    if (decision?.type !== 'appendMessage') throw new Error('expected appendMessage');
    expect(decision.message.customType).toBe('context_meter_reminder');
    expect(decision.message.display).toBe(false);
    expect(decision.message.content).toContain('41203 of 128000 tokens used (32%');
    // The marker must survive canonical-history validation like the other
    // reminder markers do.
    expect(() => validateCanonicalHistoryMessages([decision.message])).not.toThrow();
    // Second call in the same turn: no duplicate, even with newer usage.
    const later = [
      ...history,
      decision.message,
      assistant({ input: 50_000, output: 10, cacheRead: 0, cacheWrite: 0 }, 4),
    ];
    expect(await hook(hookInput(later))).toBeUndefined();
  });

  it('prefers the provider contextTokens total when reported', async () => {
    const hook = createContextMeterReminder();
    const history = [
      assistant(
        { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, contextTokens: 64_000 },
        1,
      ),
      user('next', 2),
    ];
    const decision = await hook(hookInput(history));
    if (decision?.type !== 'appendMessage') throw new Error('expected appendMessage');
    expect(decision.message.content).toContain('64000 of 128000 tokens used (50%');
  });

  it('skips a failed assistant message and uses the last successful one', async () => {
    const hook = createContextMeterReminder();
    const history = [
      assistant({ input: 64_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 1),
      assistant({ input: 999_999, output: 0, cacheRead: 0, cacheWrite: 0 }, 2, 'error'),
      user('retry', 3),
    ];
    const decision = await hook(hookInput(history));
    if (decision?.type !== 'appendMessage') throw new Error('expected appendMessage');
    expect(decision.message.content).toContain('64000 of 128000 tokens used');
  });

  it('counts compactions carried in history', async () => {
    const hook = createContextMeterReminder();
    const history = [
      message({
        role: 'compactionSummary',
        summary: '## Goal\nKeep going',
        tokensBefore: 100,
        timestamp: 1,
      }),
      assistant({ input: 64_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 2),
      user('next', 3),
    ];
    const decision = await hook(hookInput(history));
    if (decision?.type !== 'appendMessage') throw new Error('expected appendMessage');
    expect(decision.message.content).toContain('compacted this session 1 time(s)');
  });

  it('does not repeat a reading history already carries', async () => {
    const content = formatContextMeterLine(64_000, 128_000, 0);
    const hook = createContextMeterReminder();
    const history = [
      assistant({ input: 64_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 1),
      message({
        role: 'custom',
        customType: 'context_meter_reminder',
        content,
        display: false,
        details: { tokensUsed: 64_000, contextWindow: 128_000, compactions: 0 },
        timestamp: 2,
      }),
      user('next', 3),
    ];
    expect(await hook(hookInput(history))).toBeUndefined();
  });

  it('respects the admission gate', async () => {
    const hook = createContextMeterReminder(() => false);
    const history = [
      assistant({ input: 64_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 1),
      user('next', 2),
    ];
    expect(await hook(hookInput(history))).toBeUndefined();
  });
});
