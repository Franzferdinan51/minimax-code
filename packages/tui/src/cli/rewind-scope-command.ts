import {
  getConfigPath,
  isRewindScope,
  readRewindScopePreference,
  updateLocalRewindScope,
  type RewindScope,
} from '@mavis/config';

/**
 * `mcode rewind-scope` — the settings surface for the rewind scope pin.
 * The TUI rewind scope picker's "Don't ask again" row writes the same
 * `rewind.defaultScope` config key; this command shows it, sets it, and —
 * the picker's one-way door — clears it, after which the picker asks
 * again on every rewind.
 *
 * The scope is a presentation default for the rewind flow, never a
 * permission: a pinned scope still goes through the rewind confirmation
 * and the diff engine's per-file safety checks.
 */
export type McodeRewindScopeCliRequest =
  | { readonly action: 'status' }
  | { readonly action: 'set'; readonly scope?: string }
  | { readonly action: 'clear' };

export interface RunMcodeRewindScopeCommandDependencies {
  readonly readScope?: () => RewindScope | undefined;
  readonly readConfigPath?: () => string;
  readonly writeScope?: typeof updateLocalRewindScope;
}

const SCOPE_LINES: Record<RewindScope, string> = {
  conversation: 'conversation (drop messages after the target; files stay as they are)',
  conversation_and_files:
    'conversation_and_files (drop messages after the target and revert its file changes)',
  files: 'files (restore file changes from the target onward; the conversation stays)',
};

export async function runMcodeRewindScopeCommand(
  request: McodeRewindScopeCliRequest,
  dependencies: RunMcodeRewindScopeCommandDependencies = {},
): Promise<string> {
  const readScope = dependencies.readScope ?? (() => readRewindScopePreference());
  const writeScope = dependencies.writeScope ?? updateLocalRewindScope;

  if (request.action === 'set') {
    if (!isRewindScope(request.scope)) {
      throw new Error(
        `Invalid rewind scope "${request.scope ?? ''}". Use one of: conversation, conversation_and_files, files.`,
      );
    }
    await writeScope(request.scope);
    return `Rewind scope pinned to ${SCOPE_LINES[request.scope]}. The rewind picker will be skipped; run \`mcode rewind-scope clear\` to ask again.`;
  }

  if (request.action === 'clear') {
    const current = readScope();
    if (!current) return 'No rewind scope was pinned; nothing to clear.';
    await writeScope(undefined);
    return 'Rewind scope pin cleared. The rewind picker will ask on every rewind.';
  }

  const current = readScope();
  const lines = [
    current
      ? `Rewind scope: pinned to ${SCOPE_LINES[current]}`
      : 'Rewind scope: not pinned (the rewind picker asks on every rewind)',
    `Config: ${(dependencies.readConfigPath ?? getConfigPath)()}`,
  ];
  return lines.join('\n');
}
