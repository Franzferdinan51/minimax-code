import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { LocalConversationRuntimeConfig } from '../../../model-system/contracts.js';

/**
 * The decision layer client (local-fork port of grok-local's SystemOne
 * decision layer). Before a turn, the configured decision model rates the
 * task on the route contract the SystemOne shim uses with LM Studio's
 * decision endpoint (`POST /v1/systemone`: a state text plus one typed
 * "choice" question over the compute tiers), and the verdict is applied as
 * the turn's reasoning effort.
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
 * error, timeout, malformed answer) resolves to "no guidance" and the turn
 * proceeds exactly as it would without the layer. Nothing in this module
 * may throw into a turn.
 */

/** The compute tiers the route question offers, cheapest first. */
export const DECISION_TIERS = ['edge', 'economy', 'balanced', 'heavy'] as const;
export type DecisionTier = (typeof DECISION_TIERS)[number];

/** The route instructions, carried over from the SystemOne route contract. */
export const DECISION_ROUTE_INSTRUCTIONS =
  'Route the task to the compute tier that fits it best: the cheapest tier that can do the job well, escalating only when the work genuinely needs the capability.';

/** What each tier means, as the decision model reads them. */
export const DECISION_TIER_CRITERIA: Readonly<Record<DecisionTier, string>> = {
  edge: 'Trivial or mechanical work: a lookup, a rename, a one-line change, a direct answer. No real reasoning needed.',
  economy:
    'Simple, routine work: a small, well-understood change or question that needs only light reasoning.',
  balanced:
    'Ordinary engineering work: multi-file changes, debugging, and design choices that need solid reasoning.',
  heavy:
    'Hard work: deep multi-step reasoning, tricky debugging, architecture, or a high cost of being wrong.',
};

/**
 * Tier to reasoning effort, mirroring grok-local's tier mapping (tiers only
 * ever map to low/medium/high; higher levels stay the user's own choice).
 */
export function tierToEffort(tier: DecisionTier): string {
  switch (tier) {
    case 'edge':
    case 'economy':
      return 'low';
    case 'balanced':
      return 'medium';
    case 'heavy':
      return 'high';
  }
}

export interface DecisionVerdict {
  readonly tier: DecisionTier;
  readonly effort: string;
  readonly confidence: number;
  readonly probabilities: Readonly<Partial<Record<DecisionTier, number>>>;
}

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

/** Parse a `/v1/systemone` route answer; undefined when the shape is not one. */
export function parseRouteAnswer(payload: unknown): Omit<DecisionVerdict, 'effort'> | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const answers = (payload as { answers?: unknown }).answers;
  if (!answers || typeof answers !== 'object') return undefined;
  const route = (answers as { route?: unknown }).route;
  if (!route || typeof route !== 'object') return undefined;
  const choice = (route as { choice?: unknown }).choice;
  if (typeof choice !== 'string' || !(DECISION_TIERS as readonly string[]).includes(choice)) {
    return undefined;
  }
  const tier = choice as DecisionTier;
  const rawProbabilities = (route as { probabilities?: unknown }).probabilities;
  const probabilities: Partial<Record<DecisionTier, number>> = {};
  if (rawProbabilities && typeof rawProbabilities === 'object') {
    for (const candidate of DECISION_TIERS) {
      const value = (rawProbabilities as Record<string, unknown>)[candidate];
      if (typeof value === 'number' && Number.isFinite(value)) {
        probabilities[candidate] = Math.max(0, Math.min(1, value));
      }
    }
  }
  const rawConfidence = (route as { confidence?: unknown }).confidence;
  const confidence =
    typeof rawConfidence === 'number' && Number.isFinite(rawConfidence)
      ? Math.max(0, Math.min(1, rawConfidence))
      : (probabilities[tier] ?? 0);
  return { tier, confidence, probabilities };
}

/**
 * Ask the decision model for the route verdict on one task. Bounded by the
 * timeout; any failure is undefined (fail-open), never a throw.
 */
export async function requestRouteDecision(
  target: DecisionTarget,
  taskText: string,
  timeoutMs: number,
  fetchFn: DecisionFetch = fetch,
): Promise<DecisionVerdict | undefined> {
  try {
    const response = await fetchFn(`${target.origin}/v1/systemone`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: target.modelId,
        state: taskText.slice(0, 4_000),
        questions: {
          route: {
            type: 'choice',
            instructions: DECISION_ROUTE_INSTRUCTIONS,
            criteria: DECISION_TIER_CRITERIA,
          },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    const parsed = parseRouteAnswer(await response.json());
    if (!parsed) return undefined;
    return { ...parsed, effort: tierToEffort(parsed.tier) };
  } catch {
    return undefined;
  }
}

/** One line in the decision record: what the layer did with a turn, and why. */
export interface DecisionRecord {
  readonly ts: string;
  readonly kind: 'decision' | 'skipped' | 'fail-open';
  readonly sessionId: string;
  readonly turnId: string;
  readonly model?: string;
  readonly tier?: DecisionTier;
  readonly effort?: string;
  readonly confidence?: number;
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
