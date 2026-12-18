import {
  getConfig,
  getConfigPath,
  isModelKey,
  resolveDecisionLayerEnabled,
  resolveDecisionTimeoutMs,
  updateLocalDecisionLayer,
  type Config,
} from '@mavis/config';

/**
 * `mcode decision` — the settings surface for the decision layer (the local
 * fork's port of grok-local's SystemOne decision layer, including its
 * Settings toggle). The switch and the model live in the `decisionLayer`
 * config section; this command is the explicit-action writer for it.
 *
 * The decision model is a role, not a product (Duckets: "it should be able
 * to use any decision model i want"): any model the provider catalog tags
 * `type: "decision"` may serve. Setting a model verifies that tag against
 * the live catalog whenever the catalog is reachable, and refuses a model
 * the catalog tags as anything else — no model name is ever checked.
 */
export type McodeDecisionCliRequest =
  | { readonly action: 'status' }
  | { readonly action: 'on' }
  | { readonly action: 'off' }
  | { readonly action: 'models' }
  | { readonly action: 'model'; readonly model?: string };

export interface RunMcodeDecisionCommandDependencies {
  readonly readConfig?: () => Config;
  readonly readConfigPath?: () => string;
  readonly writeDecisionLayer?: typeof updateLocalDecisionLayer;
  readonly fetchFn?: typeof fetch;
}

interface DecisionProviderView {
  readonly name: string;
  readonly origin: string;
  readonly apiKey?: string;
}

/** The configured custom providers a decision call may go to: enabled + loopback. */
function decisionProviders(config: Config): DecisionProviderView[] {
  const providers: DecisionProviderView[] = [];
  for (const [name, provider] of Object.entries(config.custom_provider ?? {})) {
    if (!provider || provider.enabled === false) continue;
    const rawBaseUrl = provider.options?.baseURL ?? provider.options?.baseUrl;
    if (typeof rawBaseUrl !== 'string' || !isLoopbackUrl(rawBaseUrl)) continue;
    providers.push({
      name,
      origin: new URL(rawBaseUrl).origin,
      ...(provider.options?.apiKey ? { apiKey: provider.options.apiKey } : {}),
    });
  }
  return providers;
}

function isLoopbackUrl(raw: string): boolean {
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

/** The provider's catalog with type tags; undefined when unreachable. */
async function fetchCatalog(
  provider: DecisionProviderView,
  fetchFn: typeof fetch,
): Promise<readonly { id: string; type?: string }[] | undefined> {
  try {
    const response = await fetchFn(`${provider.origin}/api/v0/models`, {
      headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {},
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as { data?: unknown };
    return (Array.isArray(payload.data) ? payload.data : [])
      .filter(
        (entry): entry is { id: string; type?: string } =>
          !!entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string',
      )
      .map((entry) => ({
        id: entry.id,
        ...(typeof entry.type === 'string' ? { type: entry.type } : {}),
      }));
  } catch {
    return undefined;
  }
}

function modelKey(providerName: string, modelId: string): string {
  return `custom_provider:${providerName}/${modelId}`;
}

async function decisionModelLine(
  config: Config,
  fetchFn: typeof fetch,
): Promise<string> {
  const model = config.decisionLayer?.model;
  if (!model) return 'Decision model: auto (the first decision model in the catalog serves)';
  const slash = model.indexOf('/');
  const providerId = slash > 0 ? model.slice(0, slash) : '';
  const providerName = providerId.startsWith('custom_provider:')
    ? providerId.slice('custom_provider:'.length)
    : providerId;
  const modelId = slash > 0 ? model.slice(slash + 1) : model;
  const provider = decisionProviders(config).find((candidate) => candidate.name === providerName);
  if (!provider) return `Decision model: ${model} (provider not configured or not loopback)`;
  const catalog = await fetchCatalog(provider, fetchFn);
  if (!catalog) return `Decision model: ${model} (catalog unreachable — type not verified)`;
  const entry = catalog.find((candidate) => candidate.id === modelId);
  if (!entry) return `Decision model: ${model} (not in the provider's catalog)`;
  if (entry.type !== 'decision') {
    return `Decision model: ${model} (WARNING: the catalog tags it "${entry.type ?? 'unknown'}", not a decision model — the layer will not call it)`;
  }
  return `Decision model: ${model} (decision model)`;
}

export async function runMcodeDecisionCommand(
  request: McodeDecisionCliRequest,
  dependencies: RunMcodeDecisionCommandDependencies = {},
): Promise<string> {
  const readConfig = dependencies.readConfig ?? getConfig;
  const writeDecisionLayer = dependencies.writeDecisionLayer ?? updateLocalDecisionLayer;
  const fetchFn = dependencies.fetchFn ?? fetch;
  const config = readConfig();

  if (request.action === 'on' || request.action === 'off') {
    const enabled = request.action === 'on';
    await writeDecisionLayer({ enabled });
    return enabled
      ? `Decision layer on. ${await decisionModelLine(readConfig(), fetchFn)}`
      : 'Decision layer off. No decision-model calls will be made.';
  }

  if (request.action === 'status') {
    const lines = [
      `Decision layer: ${resolveDecisionLayerEnabled(config) ? 'on' : 'off'}`,
      await decisionModelLine(config, fetchFn),
      `Decision timeout: ${resolveDecisionTimeoutMs(config)} ms`,
      `Config: ${(dependencies.readConfigPath ?? getConfigPath)()}`,
    ];
    return lines.join('\n');
  }

  if (request.action === 'models') {
    const providers = decisionProviders(config);
    if (providers.length === 0) {
      return 'No loopback custom providers are configured, so no decision models are available.';
    }
    const lines: string[] = [];
    for (const provider of providers) {
      const catalog = await fetchCatalog(provider, fetchFn);
      if (!catalog) {
        lines.push(`${provider.name}: catalog unreachable`);
        continue;
      }
      for (const entry of catalog) {
        if (entry.type === 'decision') lines.push(modelKey(provider.name, entry.id));
      }
    }
    return lines.length > 0
      ? lines.join('\n')
      : 'No decision models found in the configured providers’ catalogs.';
  }

  // action === 'model'
  if (request.model === undefined) return decisionModelLine(config, fetchFn);
  if (request.model === 'auto') {
    await writeDecisionLayer({ model: '' });
    return 'Decision model: auto (the first decision model in the catalog serves)';
  }
  const key = request.model.trim();
  if (!isModelKey(key)) {
    throw new Error(
      `Invalid model key "${request.model}". Use "provider/model", e.g. custom_provider:lmstudio/d1-2b, or "auto".`,
    );
  }
  const slash = key.indexOf('/');
  const providerId = key.slice(0, slash);
  const providerName = providerId.startsWith('custom_provider:')
    ? providerId.slice('custom_provider:'.length)
    : providerId;
  const modelId = key.slice(slash + 1);
  const provider = decisionProviders(config).find((candidate) => candidate.name === providerName);
  if (!provider) {
    throw new Error(
      `Provider "${providerName}" is not a configured loopback provider; the decision layer only calls local providers.`,
    );
  }
  const catalog = await fetchCatalog(provider, fetchFn);
  if (catalog) {
    const entry = catalog.find((candidate) => candidate.id === modelId);
    if (!entry) throw new Error(`"${modelId}" is not in ${providerName}'s catalog.`);
    if (entry.type !== 'decision') {
      throw new Error(
        `"${modelId}" is a ${entry.type ?? 'unknown'} model, not a decision model. Run \`mcode decision models\` to list the decision models in the catalog.`,
      );
    }
    await writeDecisionLayer({ model: key });
    return `Decision model set to ${key} (verified decision model in ${providerName}'s catalog).`;
  }
  await writeDecisionLayer({ model: key });
  return `Decision model set to ${key} (catalog unreachable — not verified; the layer verifies the decision tag before calling).`;
}
