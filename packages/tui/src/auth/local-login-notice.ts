/**
 * Local fork: MiniMax sign-in is removed. Every login surface (the CLI
 * `login` command and the TUI `/login` flow) shows this notice instead
 * of starting an OAuth device flow. The matching logout notice below
 * covers the `logout` command and the TUI `/logout` flow: there is no
 * account session to end.
 */
export const MCODE_LOCAL_LOGIN_NOTICE =
  'MiniMax sign-in is removed in this local fork. No account is needed: ' +
  'add a local provider with `mcode provider add --use` and run against ' +
  'your own endpoint (for example LM Studio).';

/**
 * Local fork: there is no MiniMax account session to end, so every
 * logout surface shows this notice instead of running the auth
 * application or opening a browser sign-out page.
 */
export const MCODE_LOCAL_LOGOUT_NOTICE =
  'MiniMax sign-out is removed in this local fork. No account is signed in: ' +
  'local providers run against your own endpoint (for example LM Studio) ' +
  'and never need a sign-out.';
