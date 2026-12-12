import { randomUUID } from 'node:crypto';

import type { StreamFn } from '@earendil-works/pi-agent-core';
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  ToolCall,
} from '@earendil-works/pi-ai';

/**
 * Some models served through OpenAI-compatible endpoints (notably local
 * models in LM Studio) answer with tool calls written as JSON text —
 * `{"name": "...", "arguments": {...}}` in the message body — instead of
 * structured tool calls. The provider stream then carries no toolCall
 * blocks, so the agent loop ends the turn as a plain text reply and the
 * calls never run.
 *
 * This wrapper recovers those calls at the stream boundary: when the
 * final message of a response carries no toolCall block, its text blocks
 * are scanned for JSON tool-call objects and each match is appended as a
 * real toolCall block. Everything downstream is the agent loop's normal
 * path — execution, permission checks, argument validation — and a name
 * the session does not have produces the usual missing-tool error
 * result, which the model sees and can retry from. Responses that
 * already carry structured calls, and error/aborted responses, pass
 * through untouched.
 */
export function withTextToolCallRecovery(
  inner: StreamFn,
  onRecovered?: (toolNames: readonly string[]) => void,
): StreamFn {
  return ((model, context, options) => {
    const knownNames = new Set((context.tools ?? []).map((tool) => tool.name));
    const stream = inner(model, context, options);
    return stream instanceof Promise
      ? stream.then((resolved) => recoverStream(resolved, knownNames, onRecovered))
      : recoverStream(stream, knownNames, onRecovered);
  }) as StreamFn;
}

function recoverStream(
  stream: AssistantMessageEventStream,
  knownNames: ReadonlySet<string>,
  onRecovered: ((toolNames: readonly string[]) => void) | undefined,
): AssistantMessageEventStream {
  let recovered: Promise<AssistantMessage> | undefined;
  const result = (): Promise<AssistantMessage> => {
    recovered ??= Promise.resolve()
      .then(() => stream.result())
      .then((message) => {
        const transformed = recoverTextToolCalls(message, knownNames);
        if (transformed !== message) {
          onRecovered?.(
            transformed.content.flatMap((block) => (block.type === 'toolCall' ? [block.name] : [])),
          );
        }
        return transformed;
      });
    return recovered;
  };
  return {
    [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
    result,
  } as AssistantMessageEventStream;
}

/**
 * Appends a toolCall block for every JSON tool call found in the text
 * blocks of `message`. Returns the message itself when there is nothing
 * to recover, so callers can use identity to detect a transformation.
 */
export function recoverTextToolCalls(
  message: AssistantMessage,
  knownNames?: ReadonlySet<string>,
): AssistantMessage {
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return message;
  if (message.content.some((block) => block.type === 'toolCall')) return message;
  const calls: ToolCall[] = [];
  for (const block of message.content) {
    if (block.type !== 'text') continue;
    for (const candidate of extractTextToolCalls(block.text, knownNames)) {
      calls.push({
        type: 'toolCall',
        // Canonical history requires tool call identities to be unique
        // across the whole session, and a model can repeat the same JSON
        // in a later message — so the id cannot be a per-message counter.
        id: `text-tool-call-${randomUUID()}`,
        name: candidate.name,
        arguments: candidate.arguments,
      });
    }
  }
  if (calls.length === 0) return message;
  return { ...message, content: [...message.content, ...calls], stopReason: 'toolUse' };
}

export interface TextToolCallCandidate {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

/**
 * Finds every balanced `{...}` span in `text` that parses as a tool-call
 * object, in order. Two shapes occur in the wild:
 *
 * - `{"name": string, "arguments": object}` — the arguments are nested.
 *   Any name is recovered, known or not: an unknown name gets the agent
 *   loop's missing-tool error, which is the feedback the model needs.
 * - `{"name": string, ...argumentFields}` — the arguments sit next to
 *   the name (some models flatten the envelope). This shape is only
 *   recovered when `knownNames` contains the name: without an explicit
 *   `arguments` object it is indistinguishable from ordinary JSON data,
 *   so an unlisted name is treated as data, not a call.
 *
 * Bare lines, fenced code blocks and prose around the objects are all
 * fine: anything that is not a well-formed call is skipped, never an
 * error.
 */
export function extractTextToolCalls(
  text: string,
  knownNames?: ReadonlySet<string>,
): TextToolCallCandidate[] {
  const candidates: TextToolCallCandidate[] = [];
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf('{', index);
    if (start === -1) break;
    const end = matchingBraceEnd(text, start);
    if (end === -1) {
      index = start + 1;
      continue;
    }
    const candidate = parseTextToolCall(text.slice(start, end + 1), knownNames);
    if (candidate) {
      candidates.push(candidate);
      index = end + 1;
    } else {
      index = start + 1;
    }
  }
  return candidates;
}

/** Index of the `}` closing the `{` at `start`, honouring JSON strings; -1 when unbalanced. */
function matchingBraceEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parseTextToolCall(
  source: string,
  knownNames: ReadonlySet<string> | undefined,
): TextToolCallCandidate | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (typeof record.name !== 'string' || record.name.length === 0) return undefined;
  if ('arguments' in record) {
    const args = toolCallArguments(record.arguments);
    return args ? { name: record.name, arguments: args } : undefined;
  }
  if (knownNames?.has(record.name)) {
    const fields: Record<string, unknown> = { ...record };
    delete fields.name;
    if (Object.keys(fields).length > 0) return { name: record.name, arguments: fields };
  }
  return undefined;
}

/**
 * The arguments of a call: the object itself, or the object a JSON string
 * encodes. The field must be present — a bare `{"name": ...}` in prose is
 * not a call. Anything else means the span is not a tool call.
 */
function toolCallArguments(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      return toolCallArguments(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}
