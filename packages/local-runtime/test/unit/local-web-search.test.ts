import { describe, expect, it, vi } from 'vitest';

import { LocalSearchClient } from '../../src/web-search/local-search-client.js';

const ctx = { sessionId: 's', turnId: 't' } as never;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

describe('LocalSearchClient (offline-first fork web search)', () => {
  it('reports itself unconfigured when no provider is set, with no fetch at all', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new LocalSearchClient({ config: {}, fetchImpl });
    const result = await client.search(ctx, { query: 'anything' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('not configured');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('searches the user-configured SearXNG instance and maps hits to the shared payload shape', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        results: [
          { title: 'One', url: 'https://a.test', content: 'first' },
          { title: 'Two', url: 'https://b.test', content: 'second' },
        ],
      }),
    );
    const client = new LocalSearchClient({
      config: { provider: 'searxng', searxngUrl: 'https://search.example.test/' },
      fetchImpl,
    });
    const result = await client.search(ctx, { query: 'hello world', count: 5 });
    expect(result.isError).toBeFalsy();
    const payload = JSON.parse(result.text);
    expect(payload).toEqual({
      code: 0,
      total: 2,
      results: [
        { title: 'One', link: 'https://a.test', snippet: 'first' },
        { title: 'Two', link: 'https://b.test', snippet: 'second' },
      ],
    });
    const [url] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/search\.example\.test\/search\?/);
    expect(new URL(String(url)).searchParams.get('q')).toBe('hello world');
    expect(new URL(String(url)).searchParams.get('format')).toBe('json');
  });

  it('fails plainly when searxng is selected but no URL is configured', async () => {
    const client = new LocalSearchClient({
      config: { provider: 'searxng' },
      fetchImpl: vi.fn<typeof fetch>(),
    });
    const result = await client.search(ctx, { query: 'x' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('searxngUrl is not set');
  });

  it('sends the Brave key as a subscription token header, never to a managed host', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ web: { results: [{ title: 'B', url: 'https://c.test', description: 'd' }] } }),
    );
    const client = new LocalSearchClient({
      config: { provider: 'brave', braveApiKey: 'test-key' },
      fetchImpl,
    });
    const result = await client.search(ctx, { query: 'q' });
    expect(result.isError).toBeFalsy();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/api\.search\.brave\.com\//);
    expect(new Headers(init?.headers).get('x-subscription-token')).toBe('test-key');
  });
});
