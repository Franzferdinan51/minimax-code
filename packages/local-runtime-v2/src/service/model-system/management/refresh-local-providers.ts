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
 * every enabled LOCAL custom provider (loopback, private-LAN, or
 * tailnet base URL — remote/public BYOK providers keep upstream
 * behavior) and heals the stored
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

export function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
      return true;
    }
    // Private-LAN and tailnet addresses are the user's own machines: a
    // custom provider pointing at one is a local endpoint (an LM Studio
    // on another box on the LAN or the tailnet), so its catalog refreshes
    // like a loopback one. The refresh only ever calls the provider's own
    // configured base URL — the same place its chat traffic already goes.
    // Public/remote endpoints keep upstream behavior and never refresh.
    // Ranges: RFC1918 (10/8, 172.16/12, 192.168/16) and the
    // Tailscale/CGNAT block (100.64/10).
    const parts = host.split('.');
    if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
      const [first, second] = parts.map(Number);
      if (first === 10) return true;
      if (first === 172 && second >= 16 && second <= 31) return true;
      if (first === 192 && second === 168) return true;
      if (first === 100 && second >= 64 && second <= 127) return true;
    }
    return false;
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
