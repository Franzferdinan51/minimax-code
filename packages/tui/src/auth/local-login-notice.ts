/**
 * Local fork: MiniMax sign-in is removed. Every login surface (the CLI
 * `login` command and the TUI `/login` flow) shows this notice instead
 * of starting an OAuth device flow.
 */
export const MCODE_LOCAL_LOGIN_NOTICE =
  'MiniMax sign-in is removed in this local fork. No account is needed: ' +
  'add a local provider with `mcode provider add --use` and run against ' +
  'your own endpoint (for example LM Studio).';
