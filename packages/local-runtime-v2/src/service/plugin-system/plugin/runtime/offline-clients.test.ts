import { describe, expect, it, vi } from 'vitest';

import { ConnectorCloudClient } from '../../app/cloud-client.js';
import {
  PluginSystemCloudTransport,
  PluginSystemCloudTransportError,
} from '../../cloud-transport.js';
import { PluginRegistryClient } from './registry-client.js';

// Local fork (offline-first): the plugin Marketplace, the official plugin
// registry, and managed cloud ("connector") tools must never reach the
// MiniMax cloud. These tests pin that behavior at the client boundary with
// a transport whose fetch throws if it is ever invoked.
function spiedTransport() {
  const fetchImpl = vi.fn(async () => {
    throw new Error('fetch must not be called in the local fork');
  });
  const transport = new PluginSystemCloudTransport({
    baseUrl: 'https://example.invalid',
    fetchImpl: fetchImpl as unknown as typeof fetch,
    authContextGetter: () => undefined,
  });
  return {
    transport,
    fetchImpl,
    request: vi.spyOn(transport, 'request'),
    downloadToFile: vi.spyOn(transport, 'downloadToFile'),
  };
}

describe('PluginRegistryClient (offline-first hard-off)', () => {
  it('answers Marketplace browsing locally with an empty catalog', async () => {
    const { transport, request, fetchImpl } = spiedTransport();
    const client = new PluginRegistryClient(transport);

    await expect(client.listMarketplace({})).resolves.toEqual({
      plugins: [],
      hasMore: false,
      pluginTotal: 0,
    });
    await expect(client.getMarketplace({ pluginName: 'demo' })).resolves.toEqual({});
    expect(request).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails every other registry operation offline without transport use', async () => {
    const { transport, request, downloadToFile, fetchImpl } = spiedTransport();
    const client = new PluginRegistryClient(transport);
    const offline = (error: unknown) =>
      error instanceof PluginSystemCloudTransportError && error.code === 'OFFLINE';

    await expect(client.listInstalled({})).rejects.toSatisfy(offline);
    await expect(client.listEnabled()).rejects.toSatisfy(offline);
    await expect(client.getFullState()).rejects.toSatisfy(offline);
    await expect(client.mutate('demo', 'install')).rejects.toSatisfy(offline);
    await expect(client.authorizeDownload('demo', '1.0.0')).rejects.toSatisfy(offline);
    await expect(
      client.downloadToFile('https://example.invalid/pkg.zip', '/tmp/pkg.zip'),
    ).rejects.toSatisfy(offline);
    expect(request).not.toHaveBeenCalled();
    expect(downloadToFile).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('ConnectorCloudClient (offline-first hard-off)', () => {
  it('answers managed-tool discovery locally with an empty inventory', async () => {
    const { transport, request, fetchImpl } = spiedTransport();
    const client = new ConnectorCloudClient(transport);

    await expect(client.listConnectedTools()).resolves.toEqual({
      tools: [],
      providerFailures: [],
      partial: false,
    });
    expect(request).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails managed cloud tool calls offline without transport use', async () => {
    const { transport, request, fetchImpl } = spiedTransport();
    const client = new ConnectorCloudClient(transport);

    await expect(
      client.callTool({
        provider: 'demo',
        providerToolName: 'tool',
        runtimeToolName: 'tool',
        arguments: {},
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginSystemCloudTransportError && error.code === 'OFFLINE',
    );
    expect(request).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
