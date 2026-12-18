import { describe, expect, it, vi } from 'vitest';

import { AuthRequiredError, requiresInteractiveLogin } from '@mavis/oauth-core';

import { createLocalDormantAuthCore } from '../../src/runtime/local-auth-core.js';

describe('createLocalDormantAuthCore', () => {
  it('reports the local no-account status', async () => {
    const core = createLocalDormantAuthCore();
    await expect(core.getStatus()).resolves.toEqual({
      status: 'anonymous',
      generation: 0,
      scopes: [],
    });
  });

  it('refuses access tokens with the error the real core uses for a missing session', async () => {
    const core = createLocalDormantAuthCore();
    const error = await core
      .getAccessToken({ requiredScopes: ['profile'], minValidityMs: 30_000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthRequiredError);
    expect(requiresInteractiveLogin(error)).toBe(true);
  });

  it('answers unauthorized with logout and never fires the watcher', async () => {
    const core = createLocalDormantAuthCore();
    await expect(core.handleUnauthorized({ generation: 3 })).resolves.toBe('logout');
    const listener = vi.fn();
    const unsubscribe = core.watch(listener);
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });

  it('logs out as already anonymous and refuses to start a login flow', async () => {
    const core = createLocalDormantAuthCore();
    await expect(core.logout({ revoke: true })).resolves.toEqual({
      status: 'anonymous',
      generation: 0,
    });
    await expect(core.login()).rejects.toThrow('removed in this local fork');
  });
});
