import type {
  PiBeforeLlmCallAppendMessage,
  PiBeforeLlmCallHook,
  PiBeforeLlmCallHookInput,
  PiTurnRunnerLogger,
} from '@mavis/agent-core/pi-turn-runner';
import type { ExecutionBudgetReminderAdmission } from '../../execution/contracts.js';

/**
 * Model-facing context meter (grok-local FreeHand port, phase 5).
 *
 * grok-local shows context usage to the USER in its pager; the model itself
 * was blind to it, so its FreeHand port pushes the previous turn's real usage
 * to the model once per turn as a system reminder. mcode already tracked the
 * same numbers internally (context-usage anchor, /context, compaction), but
 * nothing model-facing ever reported them: the only per-turn reminder was
 * the execution BUDGET reminder, which measures time, not tokens. This hook
 * closes that gap with the identical shape: a hidden durable marker appended
 * before the turn's first LLM call, derived statelessly from canonical
 * history (the latest successful assistant message's provider usage plus the
 * model's context window), so a repeated request does not duplicate it and a
 * compaction that summarized the last copy away announces the meter again.
 *
 * The factory is created per Turn (see prepareTurnReminders), so the closure
 * flag below is what makes the meter once-per-Turn rather than once per LLM
 * call: later calls in the same Turn already carry newer mid-Turn usage, and
 * the meter is defined as the state after the LAST Turn. Sessions that opt
 * out of execution reminders never reach this hook (prepareTurnReminders
 * returns early), and unlike grok-local there is no subagent skip: in mcode
 * every subagent runs in its own session with its own context window, so
 * the meter describes the context the model actually owns.
 */

const CONTEXT_METER_REMINDER_CUSTOM_TYPE = 'context_meter_reminder';

interface ContextMeterReminderDetails {
  readonly tokensUsed: number;
  readonly contextWindow: number;
  readonly compactions: number;
}

type HistoryMessage = PiBeforeLlmCallHookInput['canonicalMessages'][number];

/** The meter line itself. Pure for testability; wording follows grok-local's. */
export function formatContextMeterLine(
  tokensUsed: number,
  contextWindow: number,
  compactions: number,
): string {
  const pct = Math.min(100, Math.floor((tokensUsed * 100) / Math.max(1, contextWindow)));
  const compactionNote =
    compactions > 0
      ? ` The harness has compacted this session ${compactions} time(s).`
      : '';
  return (
    `<system-reminder>Context meter: ${tokensUsed} of ${contextWindow} tokens used ` +
    `(${pct}% of the context window) after the last turn.${compactionNote}</system-reminder>`
  );
}

export function createContextMeterReminder(
  canAppend?: ExecutionBudgetReminderAdmission,
  logger?: Pick<PiTurnRunnerLogger, 'info'>,
): PiBeforeLlmCallHook {
  let appended = false;
  return (input) => {
    try {
      if (appended || input.signal?.aborted) return undefined;
      const contextWindow = input.model.contextWindow;
      if (!Number.isFinite(contextWindow) || contextWindow <= 0) return undefined;
      const tokensUsed = readLastTurnContextTokens(input.canonicalMessages);
      if (tokensUsed === undefined || tokensUsed <= 0) return undefined;
      const compactions = countCompactions(input.canonicalMessages);
      const content = formatContextMeterLine(tokensUsed, contextWindow, compactions);
      if (latestMeterContent(input.canonicalMessages) === content) {
        // History already carries this exact reading (a Turn retry rebuilt
        // the hooks); there is nothing new to tell the model.
        appended = true;
        return undefined;
      }
      const marker = reminderMarker(
        content,
        { tokensUsed, contextWindow, compactions },
        Date.now(),
      );
      if (canAppend && !canAppend(input, marker)) return undefined;
      appended = true;
      try {
        logger?.info?.(
          {
            session_id: input.sessionId,
            turn_id: input.turnId,
            tokens_used: tokensUsed,
            context_window: contextWindow,
            compactions,
          },
          'context meter sampled',
        );
      } catch {
        // Diagnostics must not affect the request context.
      }
      return {
        type: 'appendMessage' as const,
        reason: CONTEXT_METER_REMINDER_CUSTOM_TYPE,
        message: marker,
      };
    } catch {
      return undefined;
    }
  };
}

function reminderMarker(
  content: string,
  details: ContextMeterReminderDetails,
  timestamp: number,
): PiBeforeLlmCallAppendMessage {
  return {
    role: 'custom',
    customType: CONTEXT_METER_REMINDER_CUSTOM_TYPE,
    content,
    display: false,
    details,
    timestamp,
  };
}

/**
 * Context occupied after the last completed call: the latest successful
 * assistant message's provider usage. `contextTokens`, when the provider
 * reports it, is already the single-turn prompt + output total; otherwise
 * the total is prompt (input + cacheRead + cacheWrite, the same quantity
 * the context-usage anchor anchors on) plus the reply's output tokens,
 * which stay in context. No usage report yet (turn one) yields undefined.
 */
function readLastTurnContextTokens(
  messages: readonly HistoryMessage[],
): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'assistant') continue;
    if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
    const usage = readUsage(message);
    if (!usage) continue;
    const total = readUsageTotal(usage);
    if (total !== undefined) return total;
  }
  return undefined;
}

function readUsageTotal(usage: Record<string, unknown>): number | undefined {
  const contextTokens = readUsageNumber(usage.contextTokens);
  if (isNonNegativeSafeInteger(contextTokens) && contextTokens > 0) return contextTokens;
  const input = readUsageNumber(usage.input);
  const cacheRead = readUsageNumber(usage.cacheRead);
  const cacheWrite = readUsageNumber(usage.cacheWrite);
  if (
    !isNonNegativeSafeInteger(input) ||
    !isNonNegativeSafeInteger(cacheRead) ||
    !isNonNegativeSafeInteger(cacheWrite)
  ) {
    return undefined;
  }
  const prompt = input + cacheRead + cacheWrite;
  const output = readUsageNumber(usage.output);
  const total = prompt + (isNonNegativeSafeInteger(output) ? output : 0);
  return Number.isSafeInteger(total) && total > 0 ? total : undefined;
}

function countCompactions(messages: readonly HistoryMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (!message) continue;
    if (message.role === 'compactionSummary' || Object.hasOwn(message, 'archonCompaction')) {
      count += 1;
    }
  }
  return count;
}

function latestMeterContent(messages: readonly HistoryMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message?.role === 'custom' &&
      message.customType === CONTEXT_METER_REMINDER_CUSTOM_TYPE &&
      typeof message.content === 'string'
    ) {
      return message.content;
    }
  }
  return undefined;
}

/** A persisted assistant can predate usage entirely; read it without throwing. */
function readUsage(message: HistoryMessage): Record<string, unknown> | undefined {
  const usage: unknown = (message as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined;
  return usage as Record<string, unknown>;
}

function readUsageNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function isNonNegativeSafeInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}
