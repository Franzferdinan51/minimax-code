import type { LocalWebSearchAdapter, WebSearchInput } from '@mavis/agent-tools/desktop';
import type { ToolResult } from '@mavis/agent-core/tools';
import type { WebSearchConfig } from '@mavis/config';

/**
 * Local web search for the offline-first fork.
 *
 * Upstream's web_search delegates to MiniMax's managed "Matrix" service with
 * the account token — dead offline and a phone-home surface. This adapter
 * talks only to search providers the user configures themselves:
 *
 *   webSearch:
 *     provider: searxng        # searxng | tavily | brave | minimax
 *     searxngUrl: http://localhost:8888   # the user's own SearXNG instance
 *     tavilyApiKey: ...        # only for provider: tavily
 *     braveApiKey: ...         # only for provider: brave
 *
 * SearXNG (the grok-local default shape) needs no key and can be fully
 * self-hosted. Tavily/Brave are optional key-based providers. MiniMax's
 * managed search stays available as an explicit opt-in (provider: minimax,
 * wired to the managed client in local-native-tools) for users with a
 * MiniMax account — never a default, never a fallback. When nothing is
 * configured, search fails with a plain explanation instead of falling
 * back to any managed service.
 */

export const LOCAL_WEB_SEARCH_TIMEOUT_MS = 30_000;

export interface LocalSearchClientOptions {
  config?: WebSearchConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface SearchHit {
  title: string;
  link: string;
  snippet: string;
}

const FRESHNESS_TO_SEARXNG_TIME_RANGE: Record<string, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
  year: 'year',
};

const FRESHNESS_TO_TAVILY_TOPIC_DAYS: Record<string, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

const FRESHNESS_TO_BRAVE: Record<string, string> = {
  day: 'pd',
  week: 'pw',
  month: 'pm',
  year: 'py',
};

export class LocalSearchClient implements LocalWebSearchAdapter {
  private readonly config: WebSearchConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: LocalSearchClientOptions = {}) {
    this.config = options.config ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? LOCAL_WEB_SEARCH_TIMEOUT_MS;
  }

  async search(
    _ctx: unknown,
    input: WebSearchInput,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const query = (input.query ?? '').trim();
    if (!query) return failureResult('web_search requires a non-empty query.');
    const provider = this.config.provider;
    try {
      if (provider === 'searxng') {
        return successResult(await this.searchSearxng(query, input, signal));
      }
      if (provider === 'tavily') {
        return successResult(await this.searchTavily(query, input, signal));
      }
      if (provider === 'brave') {
        return successResult(await this.searchBrave(query, input, signal));
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      return failureResult(
        `Local web search (${provider}) failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return failureResult(
      'web_search is not configured in this local fork. Set webSearch.provider ' +
        'in config.yaml (searxng with your own searxngUrl, tavily / brave with an API key, ' +
        'or minimax for MiniMax\'s managed search with a MiniMax account). ' +
        'Nothing is used until you select one — there is no silent fallback.',
    );
  }

  private async searchSearxng(
    query: string,
    input: WebSearchInput,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const base = (this.config.searxngUrl ?? '').trim().replace(/\/+$/, '');
    if (!base) {
      throw new Error('webSearch.searxngUrl is not set.');
    }
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    const count = clampCount(input.count);
    url.searchParams.set('pageno', '1');
    const timeRange = input.freshness
      ? FRESHNESS_TO_SEARXNG_TIME_RANGE[input.freshness]
      : undefined;
    if (timeRange) url.searchParams.set('time_range', timeRange);
    const res = await this.fetchJson(url.href, { method: 'GET' }, signal);
    const results = Array.isArray(res?.results) ? res.results : [];
    return results
      .slice(0, count)
      .map((entry: Record<string, unknown>) => ({
        title: stringOr(entry.title, ''),
        link: stringOr(entry.url, ''),
        snippet: stringOr(entry.content, ''),
      }))
      .filter((hit: SearchHit) => hit.link !== '');
  }

  private async searchTavily(
    query: string,
    input: WebSearchInput,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const apiKey = (this.config.tavilyApiKey ?? '').trim();
    if (!apiKey) {
      throw new Error('webSearch.tavilyApiKey is not set.');
    }
    const days = input.freshness ? FRESHNESS_TO_TAVILY_TOPIC_DAYS[input.freshness] : undefined;
    const res = await this.fetchJson(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: clampCount(input.count),
          ...(days ? { days, topic: 'news' } : {}),
        }),
      },
      signal,
    );
    const results = Array.isArray(res?.results) ? res.results : [];
    return results.map((entry: Record<string, unknown>) => ({
      title: stringOr(entry.title, ''),
      link: stringOr(entry.url, ''),
      snippet: stringOr(entry.content, ''),
    }));
  }

  private async searchBrave(
    query: string,
    input: WebSearchInput,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const apiKey = (this.config.braveApiKey ?? '').trim();
    if (!apiKey) {
      throw new Error('webSearch.braveApiKey is not set.');
    }
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(clampCount(input.count)));
    const freshness = input.freshness ? FRESHNESS_TO_BRAVE[input.freshness] : undefined;
    if (freshness) url.searchParams.set('freshness', freshness);
    const res = await this.fetchJson(
      url.href,
      {
        method: 'GET',
        headers: { 'X-Subscription-Token': apiKey, Accept: 'application/json' },
      },
      signal,
    );
    const results = Array.isArray(res?.web?.results) ? res.web.results : [];
    return results.map((entry: Record<string, unknown>) => ({
      title: stringOr(entry.title, ''),
      link: stringOr(entry.url, ''),
      snippet: stringOr(entry.description, ''),
    }));
  }

  private async fetchJson(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<Record<string, any>> {
    const scoped = scopedSignal(signal, this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: scoped.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
      }
      return (await res.json()) as Record<string, any>;
    } finally {
      scoped.cleanup();
    }
  }
}

export function createLocalWebSearchClient(
  options: LocalSearchClientOptions = {},
): LocalSearchClient {
  return new LocalSearchClient(options);
}

function clampCount(count: number | undefined): number {
  if (typeof count !== 'number' || !Number.isFinite(count)) return 10;
  return Math.min(20, Math.max(1, Math.trunc(count)));
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function successResult(results: SearchHit[]): ToolResult {
  // Same payload shape the managed service returned ({code, results, total}
  // with title/link/snippet hits) so downstream handling is unchanged.
  const payload = { code: 0, results, total: results.length };
  const text = JSON.stringify(payload, null, 2);
  return {
    tool_name: 'web_search',
    text,
    content: [{ type: 'text', text }],
    details: { ok: true, path: 'local-web-search' },
    programmatic: { data: payload },
  };
}

function failureResult(message: string): ToolResult {
  return {
    tool_name: 'web_search',
    text: message,
    content: [{ type: 'text', text: message }],
    isError: true,
    details: { ok: false, path: 'local-web-search' },
  };
}

function scopedSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('web_search timed out')), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}
