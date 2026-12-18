import { isModelKey } from './advisor-config.js';

/**
 * The decision layer (local-fork port of grok-local's SystemOne decision
 * layer): before a turn, a purpose-built decision model rates the task
 * against the candidate work tools, and the runtime holds the tools it
 * confidently judges unneeded out of that turn's offered surface. The
 * verdict never touches the turn's reasoning effort or its model
 * (Duckets, 2026-12-18: decisions are "for tool calls and stuff", not
 * thinking).
 *
 * The decision model is a role, not a product. Duckets' rule for the port:
 * "it should be able to use any decision model i want" — any model the
 * provider catalog tags as a decision model (LM Studio's `type: "decision"`:
 * the d1 family today, any peer build tomorrow) may serve, selectable among
 * themselves. No model id is hardcoded anywhere in this feature and no model
 * name is ever checked; catalog type membership is the only test.
 */
export interface DecisionLayerConfig {
  /**
   * The user's own switch for the layer, written by settings /
   * `mcode decision on|off`. Absent means never chosen; the layer ships off
   * and stays off until the user turns it on. While off the layer is fully
   * inert: no decision-model call is ever made.
   */
  enabled?: boolean;
  /**
   * The decision model, as a model key ("providerID/modelID", the grammar
   * `defaultModel` uses). Absent means auto: the first decision-typed model
   * in the configured providers' catalogs serves.
   */
  model?: string;
  /** Per-call timeout for the decision request; a turn never waits longer. */
  timeoutMs?: number;
}

/** The `Config` fields this file owns, so `config.ts` does not grow for them. */
export interface DecisionConfigFields {
  /** Decision-layer settings; set only through the decision settings API. */
  decisionLayer?: DecisionLayerConfig;
}

export function parseDecisionConfigFields(raw: Record<string, unknown>): DecisionConfigFields {
  return { decisionLayer: parseDecisionLayerConfig(raw.decisionLayer) };
}

/**
 * Lenient, like the advisor parse: each field is kept only when it is valid,
 * so a bad model key or timeout falls back on its own without dropping the
 * switch.
 */
function parseDecisionLayerConfig(raw: unknown): DecisionLayerConfig | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const model = typeof record.model === 'string' ? record.model.trim() : undefined;
  const parsed: DecisionLayerConfig = {
    ...(typeof record.enabled === 'boolean' ? { enabled: record.enabled } : {}),
    ...(model && isModelKey(model) ? { model } : {}),
    ...(isDecisionTimeoutMs(record.timeoutMs) ? { timeoutMs: record.timeoutMs } : {}),
  };
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/** A timeout that fits a turn: long enough for a small local model, never a hang. */
export function isDecisionTimeoutMs(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 250 && (value as number) <= 120_000;
}

/** Built-in per-call decision timeout when the config names none. */
export const DECISION_LAYER_DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The effective switch. Only an explicit `enabled: true` turns the layer on;
 * an unset or false switch means the layer makes no calls at all.
 */
export function resolveDecisionLayerEnabled(config: {
  decisionLayer?: DecisionLayerConfig;
}): boolean {
  return config.decisionLayer?.enabled === true;
}

/** The effective per-call timeout: the configured value or the built-in default. */
export function resolveDecisionTimeoutMs(config: { decisionLayer?: DecisionLayerConfig }): number {
  return config.decisionLayer?.timeoutMs ?? DECISION_LAYER_DEFAULT_TIMEOUT_MS;
}
