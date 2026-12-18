import {
  AuthRequiredError,
  type AccessTokenLease,
  type AuthStatusSnapshot,
  type LoginOptions,
  type LoginResult,
  type LogoutResult,
  type UnauthorizedContext,
} from '@mavis/oauth-core';

/**
 * Local fork: there is no MiniMax account, so the shared OAuth core is
 * dormant. This stand-in answers every consumer of the shared core --
 * the runtime lease projection, the auth application, account status,
 * the incident reporter's auth resolver -- with the local no-account
 * state, without constructing the real core: no credential store, no
 * auth namespace on disk, no OAuth client, no network. The real core
 * (createMcodeSharedAuthSession in ./auth-session.ts) stays in the tree
 * for upstream sync, unused by the fork's normal path.
 */
export interface LocalDormantAuthCore {
  getStatus(): Promise<AuthStatusSnapshot>;
  getAccessToken(options: {
    requiredScopes: string[];
    minValidityMs: number;
  }): Promise<AccessTokenLease>;
  handleUnauthorized(context: UnauthorizedContext): Promise<'retry' | 'logout'>;
  watch(listener: (status: AuthStatusSnapshot) => void): () => void;
  login(options?: LoginOptions): Promise<LoginResult>;
  logout(options?: { revoke: boolean }): Promise<LogoutResult>;
}

export function createLocalDormantAuthCore(): LocalDormantAuthCore {
  return {
    // The exact snapshot the real core returns when no credential state
    // exists: anonymous, generation 0, no scopes.
    getStatus: async () => ({ status: 'anonymous', generation: 0, scopes: [] }),
    // The real core reports a missing session with AuthRequiredError,
    // which lease projection treats as "no lease" (requiresInteractiveLogin).
    getAccessToken: async () => {
      throw new AuthRequiredError();
    },
    // With no session to refresh, a rejected token can only mean the
    // (nonexistent) session is over -- the same answer the real core
    // gives when it decides interactive login would be required.
    handleUnauthorized: async () => 'logout',
    // The status never changes, so the watcher never fires.
    watch: () => () => undefined,
    // Unreachable on the fork's surfaces (login shows the local notice);
    // fail plainly rather than start any flow.
    login: async () => {
      throw new Error('MiniMax sign-in is removed in this local fork.');
    },
    logout: async () => ({ status: 'anonymous', generation: 0 }),
  };
}
