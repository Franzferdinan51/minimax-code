import { logger } from '@mavis/shared/local-runtime-logging';

import type { ModelProviderServiceContext } from './service-context.js';
import { mergeModelsFromInputs } from './service-input.js';

/**
 * minimax-local (offline-first fork): grok-local-style catalog refresh.
 *
 * Upstream mcode freezes a custom provider's model list at provider-add
 * time; a local endpoint's catalog (LM Studio above all) changes
 * whenever models are added, renamed, or removed, and the app never
 * noticed. On model-system startup this re-discovers the models of
 * every enabled LOCAL custom provider (loopback base URL only —
 * remote BYOK providers keep upstream behavior) and heals the stored
 * list: ids the endpoint now serves are added with the same defaults
 * provider-add writes, ids it no longer serves are removed (except
 * the currently selected default, which is never yanked out from
 * under the user), and surviving ids keep their stored per-model
 * settings untouched.
 *
 * Fail-open by design: any error leaves the stored list exactly as
 * it was, and nothing here blocks startup.
 */
const NON_CHAT_MODEL_ID = /embed|rerank/i;

function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export async function refreshLocalCustomProviderModels(
  context: ModelProviderServiceContext,
): Promise<void> {
  const discoverer = context.deps.discoverer;
  if (!discoverer) return;
  const config = context.deps.configGetter();
  for (const [providerKey, provider] of Object.entries(config.custom_provider ?? {})) {
    try {
      if (provider.enabled === false) continue;
      if (!isLocalBaseUrl(provider.options?.baseURL)) continue;
      const result = await discoverer.discover(context.discoveryTargetForProvider(provider));
      if (!result.ok) continue;
      const discoveredIds = result.models
        .map((model) => model.modelId?.trim())
        .filter((id): id is string => Boolean(id) && !NON_CHAT_MODEL_ID.test(id as string));
      if (discoveredIds.length === 0) continue;
      const existing = provider.models ?? {};
      const merged = mergeModelsFromInputs(
        existing,
        discoveredIds.map((modelId) => ({ modelId })),
        context.deps.implicitCustomProviderThinking === true,
      );
      const prefix = `custom_provider:${providerKey}/`;
      const selected = config.defaultModel?.startsWith(prefix)
        ? config.defaultModel.slice(prefix.length)
        : undefined;
      if (selected && !(selected in merged) && existing[selected]) {
        merged[selected] = existing[selected];
      }
      const before = Object.keys(existing).sort().join('\n');
      const after = Object.keys(merged).sort().join('\n');
      if (before === after) continue;
      await context.deps.updateByokConfig((draft) => {
        const draftProvider = draft.custom_provider?.[providerKey];
        if (draftProvider) draftProvider.models = merged;
      });
      logger.info(
        {
          event: 'local_provider_models_refreshed',
          provider: providerKey,
          modelCount: discoveredIds.length,
        },
        'Refreshed local provider model list from its endpoint',
      );
    } catch {
      // Fail-open: a failed refresh never modifies the stored list.
    }
  }
}
