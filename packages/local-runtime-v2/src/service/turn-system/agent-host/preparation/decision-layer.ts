import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { LocalConversationRuntimeConfig } from '../../../model-system/contracts.js';

/**
 * The decision layer client (local-fork port of grok-local's SystemOne
 * decision layer). Before a turn, the configured decision model rates the
 * task against the candidate work tools — one typed "noul" question per
 * tool, chunked to the serving batch budget, to the provider's decision endpoint
 * (`POST /v1/systemone`), the same shape the SystemOne fleet uses to rank
 * plans — and the tools it confidently judges unneeded are held out of
 * the turn's offered tool surface.
 *
 * What the verdict controls is turn mechanics, never cognition (Duckets,
 * 2026-12-18: "Decisions shouldn't be modified thinking it should be for
 * tool calls and stuff"). This module computes no tier and no effort, and
 * nothing downstream of it may set, override, or influence the turn's
 * reasoning effort or its model: both stay exactly what the user, the
 * client, or the config chose. The first slice wired the verdict into
 * reasoning effort; that wiring was removed on his correction.
 *
 * The decision model is a role, not a product (Duckets: "it should be able
 * to use any decision model i want"). Membership in the role is decided by
 * the provider catalog alone: a model serves when LM Studio's catalog tags
 * it `type: "decision"`. No model id is hardcoded and no model name is ever
 * checked, so any decision build the catalog carries — the d1 family today,
 * a peer build tomorrow — is selectable on equal footing.
 *
 * Fail-open throughout: every failure mode (layer off, no decision model in
 * the catalog, catalog unreachable, model not decision-typed, endpoint
 * error, timeout, malformed answer, an uncertain verdict) resolves to "no
 * guidance" and the turn proceeds with its full tool surface, exactly as it
 * would without the layer. Nothing in this module may throw into a turn.
 */

/** A decision model resolved to the loopback provider that serves it. */
export interface DecisionTarget {
  readonly providerName: string;
  readonly modelId: string;
  /** Provider origin (scheme + host + port); decision endpoints hang off it. */
  readonly origin: string;
  readonly apiKey?: string;
}

export type DecisionSelectionError =
  | 'no-loopback-provider'
  | 'provider-not-found'
  | 'catalog-unavailable'
  | 'not-a-decision-model'
  | 'no-decision-model-in-catalog';

export type DecisionSelection =
  | { readonly target: DecisionTarget }
  | { readonly error: DecisionSelectionError };

type DecisionFetch = typeof fetch;

const CATALOG_CACHE_TTL_MS = 60_000;
const catalogCache = new Map<
  string,
  { readonly at: number; readonly entries: readonly { id: string; type?: string }[] }
>();

/** Test hook: forget every cached catalog. */
export function clearDecisionCatalogCache(): void {
  catalogCache.clear();
}

/** Loopback only: the decision layer never calls a remote endpoint. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

interface DecisionProvider {
  readonly name: string;
  readonly origin: string;
  readonly apiKey?: string;
}

/** The configured custom providers a decision call may go to: enabled + loopback. */
export function decisionProviders(
  config: Pick<LocalConversationRuntimeConfig, 'custom_provider'>,
): DecisionProvider[] {
  const providers: DecisionProvider[] = [];
  for (const [name, provider] of Object.entries(config.custom_provider ?? {})) {
    if (!provider || provider.enabled === false) continue;
    const rawBaseUrl = provider.options?.baseURL ?? provider.options?.baseUrl;
    const baseURL = typeof rawBaseUrl === 'string' ? rawBaseUrl : undefined;
    if (!baseURL || !isLoopbackUrl(baseURL)) continue;
    providers.push({
      name,
      origin: new URL(baseURL).origin,
      ...(provider.options?.apiKey ? { apiKey: provider.options.apiKey } : {}),
    });
  }
  return providers;
}

/**
 * Split a model key ("providerID/modelID", the `defaultModel` grammar) at its
 * first slash. A custom provider's id is `custom_provider:<name>`; a bare
 * provider name is accepted as the same reference.
 */
export function parseDecisionModelKey(
  key: string,
): { providerName: string; modelId: string } | undefined {
  const slash = key.indexOf('/');
  if (slash <= 0 || slash === key.length - 1) return undefined;
  const providerId = key.slice(0, slash);
  const providerName = providerId.startsWith('custom_provider:')
    ? providerId.slice('custom_provider:'.length)
    : providerId;
  if (!providerName) return undefined;
  return { providerName, modelId: key.slice(slash + 1) };
}

/**
 * The provider's catalog with LM Studio's type tags (`GET /api/v0/models`),
 * in catalog order. Cached briefly per origin so a turn does not pay a
 * catalog fetch for every decision. Undefined when unreachable (fail-open).
 */
export async function fetchCatalogTypes(
  provider: DecisionProvider,
  fetchFn: DecisionFetch = fetch,
  now: number = Date.now(),
): Promise<readonly { id: string; type?: string }[] | undefined> {
  const cached = catalogCache.get(provider.origin);
  if (cached && now - cached.at < CATALOG_CACHE_TTL_MS) return cached.entries;
  try {
    const response = await fetchFn(`${provider.origin}/api/v0/models`, {
      headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {},
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as { data?: unknown };
    const entries = (Array.isArray(payload.data) ? payload.data : [])
      .filter(
        (entry): entry is { id: string; type?: string } =>
          !!entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string',
      )
      .map((entry) => ({ id: entry.id, ...(typeof entry.type === 'string' ? { type: entry.type } : {}) }));
    catalogCache.set(provider.origin, { at: now, entries });
    return entries;
  } catch {
    return undefined;
  }
}

/**
 * Resolve which decision model serves: the configured one when it is a
 * decision-typed catalog model on a loopback provider, else (no model
 * configured) the first decision-typed model in the providers' catalogs.
 * Any other outcome is a named fail-open error, never a guess.
 */
export async function selectDecisionModel(
  config: Pick<LocalConversationRuntimeConfig, 'custom_provider' | 'decisionLayer'>,
  fetchFn: DecisionFetch = fetch,
): Promise<DecisionSelection> {
  const providers = decisionProviders(config);
  if (providers.length === 0) return { error: 'no-loopback-provider' };
  const configured = config.decisionLayer?.model;
  if (configured) {
    const parsed = parseDecisionModelKey(configured);
    if (!parsed) return { error: 'provider-not-found' };
    const provider = providers.find((candidate) => candidate.name === parsed.providerName);
    if (!provider) return { error: 'provider-not-found' };
    const entries = await fetchCatalogTypes(provider, fetchFn);
    if (!entries) return { error: 'catalog-unavailable' };
    const entry = entries.find((candidate) => candidate.id === parsed.modelId);
    if (!entry || entry.type !== 'decision') return { error: 'not-a-decision-model' };
    return {
      target: {
        providerName: provider.name,
        modelId: parsed.modelId,
        origin: provider.origin,
        ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
      },
    };
  }
  for (const provider of providers) {
    const entries = await fetchCatalogTypes(provider, fetchFn);
    if (!entries) continue;
    const entry = entries.find((candidate) => candidate.type === 'decision');
    if (entry) {
      return {
        target: {
          providerName: provider.name,
          modelId: entry.id,
          origin: provider.origin,
          ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
        },
      };
    }
  }
  return { error: 'no-decision-model-in-catalog' };
}

/** One work tool the decision layer may rank: a name and what it is for. */
export interface DecisionToolCandidate {
  readonly name: string;
  readonly description: string;
}

/**
 * The candidate work tools, with the one-line descriptions the decision
 * model reads. This table is the layer's whole reach: a tool that is not
 * listed here — MCP tools, plugin tools, namespaced tools, and the turn's
 * control tools (run_code, skill, task, tool_search, the advisor, the goal
 * tools) — is never ranked and never pruned, so the layer can only narrow
 * what it can name and everything else is fail-open by construction.
 */
export const DECISION_TOOL_CANDIDATES: readonly DecisionToolCandidate[] = [
  { name: 'read', description: 'Read the contents of a file.' },
  { name: 'write', description: 'Create a file, or overwrite a file with new contents.' },
  { name: 'edit', description: 'Make a targeted change inside an existing file.' },
  { name: 'bash', description: 'Run a shell command.' },
  { name: 'grep', description: 'Search file contents for a text pattern.' },
  { name: 'glob', description: 'Find files by name or path pattern.' },
  { name: 'todowrite', description: 'Write or update the working todo list for the task.' },
  { name: 'web_fetch', description: 'Fetch a web page and read its contents.' },
  { name: 'web_search', description: 'Search the web for information.' },
  { name: 'task_query', description: 'Check the status of background tasks.' },
  { name: 'task_output', description: 'Read the output of a background task.' },
  { name: 'task_stop', description: 'Stop a background task.' },
  { name: 'save_run_code_script', description: 'Save a run_code script for later reuse.' },
  { name: 'website_deploy', description: 'Deploy a website to hosting.' },
];

/**
 * Prune band: a tool leaves the surface only when the decision model puts
 * its P(needed) at or below this — the lower band in Liquid's documented
 * threshold practice (allow below 0.2, block above 0.8, escalate between).
 */
export const DECISION_TOOL_PRUNE_MAX_NEEDED = 0.2;

/**
 * Discrimination gate: pruning engages only when the best-scoring tool
 * reaches this P(needed). Below it the verdict is uncertain, and an
 * uncertain verdict never narrows the toolset (grok-local's wiring rule;
 * 0.70 is also the SystemOne loop's escalate-instead-of-guessing point).
 */
export const DECISION_TOOL_DISCRIMINATION_MIN_NEEDED = 0.7;

/**
 * The state budget for a tool-guidance call. LM Studio serves decision
 * models with a 512-token physical batch: one call's rows — each row is
 * the state plus one question — must fit inside it or the call is refused
 * (measured live: 14 rows over a short state totaled 554 tokens and the
 * endpoint answered HTTP 500). The state is therefore capped, and the
 * questions are chunked to a per-call token budget estimated at 3.5
 * chars/token (conservative), the same chunking the SystemOne shim's
 * batcher does with its batch_size.
 */
export const DECISION_TOOL_STATE_MAX_CHARS = 600;
export const DECISION_TOOL_CALL_TOKEN_BUDGET = 448;
const DECISION_TOOL_CHARS_PER_TOKEN = 3.5;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * The candidates for one turn, from the agent profile's own selection: a
 * tool the profile already disallows is not a candidate (it is already off
 * the surface), and a tool the profile explicitly selects is protected —
 * the agent's own pick always wins over the layer, so it is ranked for the
 * record but never pruned.
 */
export function selectToolCandidates(selection?: {
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
}): {
  readonly candidates: readonly DecisionToolCandidate[];
  readonly protectedNames: ReadonlySet<string>;
} {
  const disallowed = new Set(selection?.disallowedTools ?? []);
  const protectedNames = new Set(
    (selection?.tools ?? []).filter((name) => !disallowed.has(name)),
  );
  const candidates = DECISION_TOOL_CANDIDATES.filter((candidate) => !disallowed.has(candidate.name));
  return { candidates, protectedNames };
}

/**
 * Parse a `/v1/systemone` tool-guidance answer into P(needed) per tool.
 * Answers are keyed `tool_<index>` in candidate order; each carries the
 * probability as `noul` (the wire shape the fleet's rank-plans reads) or,
 * failing that, as `probabilities.yes`. A tool with no readable verdict is
 * simply absent from the map — it is never pruned. Undefined when the
 * payload is not an answers object or no tool got a verdict at all.
 */
export function parseToolScores(
  payload: unknown,
  candidates: readonly DecisionToolCandidate[],
): ReadonlyMap<string, number> | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const answers = (payload as { answers?: unknown }).answers;
  if (!answers || typeof answers !== 'object') return undefined;
  const scores = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    const answer = (answers as Record<string, unknown>)[`tool_${index}`];
    if (!answer || typeof answer !== 'object') return;
    const noul = (answer as { noul?: unknown }).noul;
    if (typeof noul === 'number' && Number.isFinite(noul)) {
      scores.set(candidate.name, clamp01(noul));
      return;
    }
    const probabilities = (answer as { probabilities?: unknown }).probabilities;
    if (probabilities && typeof probabilities === 'object') {
      const yes = (probabilities as Record<string, unknown>).yes;
      if (typeof yes === 'number' && Number.isFinite(yes)) {
        scores.set(candidate.name, clamp01(yes));
      }
    }
  });
  return scores.size > 0 ? scores : undefined;
}

/** The one question asked per tool, in the rank-plans shape. */
export function toolQuestionInstructions(candidate: DecisionToolCandidate): string {
  return (
    `Tool: ${candidate.name} — ${candidate.description}\n\n` +
    'This tool is needed to complete the task.'
  );
}

function estimatedRowTokens(stateChars: number, candidate: DecisionToolCandidate): number {
  return Math.ceil(
    (stateChars + toolQuestionInstructions(candidate).length) / DECISION_TOOL_CHARS_PER_TOKEN,
  );
}

/**
 * Group candidates into calls whose estimated rows fit the per-call token
 * budget. A candidate that alone exceeds the budget still forms its own
 * call — the endpoint may refuse it, and that tool then simply gets no
 * verdict (it is never pruned).
 */
export function chunkToolCandidates(
  stateChars: number,
  candidates: readonly DecisionToolCandidate[],
): readonly (readonly DecisionToolCandidate[])[] {
  const chunks: DecisionToolCandidate[][] = [];
  let current: DecisionToolCandidate[] = [];
  let currentTokens = 0;
  for (const candidate of candidates) {
    const rowTokens = estimatedRowTokens(stateChars, candidate);
    if (current.length > 0 && currentTokens + rowTokens > DECISION_TOOL_CALL_TOKEN_BUDGET) {
      chunks.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(candidate);
    currentTokens += rowTokens;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

async function requestToolScoreChunk(
  target: DecisionTarget,
  state: string,
  chunk: readonly DecisionToolCandidate[],
  timeoutMs: number,
  fetchFn: DecisionFetch,
): Promise<ReadonlyMap<string, number> | undefined> {
  try {
    const questions: Record<string, { type: 'noul'; instructions: string }> = {};
    chunk.forEach((candidate, index) => {
      questions[`tool_${index}`] = {
        type: 'noul',
        instructions: toolQuestionInstructions(candidate),
      };
    });
    const response = await fetchFn(`${target.origin}/v1/systemone`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: target.modelId,
        state,
        questions,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    return parseToolScores(await response.json(), chunk);
  } catch {
    return undefined;
  }
}

/**
 * Ask the decision model to rate the task against the candidate tools:
 * one "noul" question per tool in the rank-plans shape, chunked across
 * as many calls as the serving batch budget needs. The whole rating
 * shares the one timeout budget — a turn never waits longer for guidance
 * than the configured timeout. A chunk that fails costs only its own
 * tools their verdict; undefined when no tool got a verdict at all.
 * Never throws.
 */
export async function requestToolScores(
  target: DecisionTarget,
  taskText: string,
  candidates: readonly DecisionToolCandidate[],
  timeoutMs: number,
  fetchFn: DecisionFetch = fetch,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (candidates.length === 0) return undefined;
  const state = taskText.slice(0, DECISION_TOOL_STATE_MAX_CHARS);
  const deadline = Date.now() + timeoutMs;
  const merged = new Map<string, number>();
  for (const chunk of chunkToolCandidates(state.length, candidates)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const scores = await requestToolScoreChunk(target, state, chunk, remaining, fetchFn);
    if (scores) {
      for (const [name, value] of scores) merged.set(name, value);
    }
  }
  return merged.size > 0 ? merged : undefined;
}

/** One tool's verdict: its name and the decision model's P(it is needed). */
export interface DecisionToolScore {
  readonly name: string;
  readonly needed: number;
}

/** The guidance a turn acts on: the ranking, and what leaves the surface. */
export interface DecisionToolGuidance {
  /** Every scored tool, most-needed first (name order breaks ties). */
  readonly scores: readonly DecisionToolScore[];
  /** Tools held out of this turn's surface; empty whenever uncertain. */
  readonly pruned: readonly string[];
  /** True when no tool scored high enough for the verdict to discriminate. */
  readonly uncertain: boolean;
}

/**
 * Turn raw scores into guidance, under the conservative gates (see the
 * threshold constants): an uncertain verdict prunes nothing; a protected
 * tool (the agent profile's own selection) is never pruned; and the prune
 * band can never empty the scored surface — the top-scoring tool always
 * survives it, and the explicit guard below keeps that true by
 * construction even if the thresholds are ever retuned.
 */
export function planToolGuidance(
  scores: ReadonlyMap<string, number>,
  protectedNames: ReadonlySet<string> = new Set(),
): DecisionToolGuidance {
  const ranked = [...scores.entries()]
    .map(([name, needed]) => ({ name, needed }))
    .sort((a, b) => b.needed - a.needed || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const top = ranked[0]?.needed ?? 0;
  const uncertain = top < DECISION_TOOL_DISCRIMINATION_MIN_NEEDED;
  if (uncertain) return { scores: ranked, pruned: [], uncertain };
  const pruned = ranked
    .filter((score) => score.needed <= DECISION_TOOL_PRUNE_MAX_NEEDED && !protectedNames.has(score.name))
    .map((score) => score.name);
  if (pruned.length > 0 && pruned.length === ranked.length) {
    return { scores: ranked, pruned: [], uncertain };
  }
  return { scores: ranked, pruned, uncertain };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/**
 * Apply pruning to one turn's built AgentConfig: the pruned names merge
 * into `agent_profile.config_selection.disallowedTools`, the selector the
 * tool catalog already gates on ("disallowedTools removes any tool it
 * names"). Returns a NEW config object — the input is never mutated, and
 * nothing here is persisted: the narrowing lives for this turn only.
 * Undefined when there is nothing new to apply or the config carries no
 * agent profile to narrow (fail-open: the surface stands).
 */
export function applyDecisionToolPruning(
  agentConfig: Readonly<Record<string, unknown>>,
  pruned: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (pruned.length === 0) return undefined;
  const profile = asRecord(agentConfig.agent_profile);
  if (!profile) return undefined;
  const selection = asRecord(profile.config_selection) ?? {};
  const existing = asStringArray(selection.disallowedTools);
  const merged = [...existing];
  for (const name of pruned) {
    if (!merged.includes(name)) merged.push(name);
  }
  if (merged.length === existing.length) return undefined;
  return {
    ...agentConfig,
    agent_profile: {
      ...profile,
      config_selection: { ...selection, disallowedTools: merged },
    },
  };
}

/** One line in the decision record: what the layer did with a turn, and why. */
export interface DecisionRecord {
  readonly ts: string;
  readonly kind: 'decision' | 'skipped' | 'fail-open';
  readonly sessionId: string;
  readonly turnId: string;
  readonly model?: string;
  /** The tool ranking behind a `decision` record, most-needed first. */
  readonly tools?: readonly DecisionToolScore[];
  /** Tools held out of the turn's surface by a `decision` record. */
  readonly pruned?: readonly string[];
  readonly reason?: string;
}

/** Where decision records live: one JSONL file at the data dir root. */
export function decisionRecordsPath(dataDir: string): string {
  return join(dataDir, 'decision-layer.jsonl');
}

/**
 * Append one record, mirroring grok-local's route records: the layer's work
 * is auditable from disk. Best-effort — a record failure never reaches a turn.
 */
export function appendDecisionRecord(dataDir: string, record: DecisionRecord): void {
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(decisionRecordsPath(dataDir), `${JSON.stringify(record)}\n`);
  } catch {
    // A decision record is evidence, not a dependency.
  }
}
