import fs from 'node:fs';

import yaml from 'js-yaml';

import { getConfigPath } from './config.js';

/**
 * The `rewind` section of config.yaml: the user's pinned default rewind
 * scope, chosen in the TUI rewind scope picker via its "Don't ask again"
 * row (or via `mcode rewind-scope`).
 *
 * ```yaml
 * rewind:
 *   defaultScope: files    # conversation | conversation_and_files | files
 * ```
 *
 * Absent means never pinned: the picker asks on every rewind. A pinned
 * scope makes the picker step be skipped — the rewind goes straight to
 * its confirmation with the pinned scope — until the pin is cleared
 * (`mcode rewind-scope clear`, or deleting the key by hand).
 *
 * The scope is a presentation choice for the rewind flow, never a
 * permission: every scope keeps the rewind's own confirmation and the
 * diff engine's per-file safety checks.
 */
export type RewindScope = 'conversation' | 'conversation_and_files' | 'files';

export interface RewindConfig {
  /** The pinned default rewind scope; absent means ask every time. */
  defaultScope?: RewindScope;
}

/** The `Config` fields this file owns, so `config.ts` does not grow for them. */
export interface RewindConfigFields {
  /** Rewind preferences; set only through the rewind scope settings API. */
  rewind?: RewindConfig;
}

export function isRewindScope(value: unknown): value is RewindScope {
  return value === 'conversation' || value === 'conversation_and_files' || value === 'files';
}

export function parseRewindConfigFields(raw: Record<string, unknown>): RewindConfigFields {
  return { rewind: parseRewindConfig(raw.rewind) };
}

/**
 * Lenient, like the decision-layer parse: the scope is kept only when it
 * is one of the three known scopes, so a typo in a hand-edited config
 * falls back to "ask every time" instead of breaking rewinds.
 */
function parseRewindConfig(raw: unknown): RewindConfig | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const scope = (raw as Record<string, unknown>).defaultScope;
  return isRewindScope(scope) ? { defaultScope: scope } : undefined;
}

/**
 * Reads the pinned rewind scope from config.yaml, afresh on every call.
 * Never throws and never writes: unlike `getConfig()` it does not cache,
 * so a pin written by another process (the `mcode rewind-scope` CLI, a
 * hand edit) is seen by a running TUI. Any failure — no file, bad YAML,
 * unknown scope — reads as "no pin".
 *
 * Synchronous on purpose: writers replace the file atomically (write,
 * then rename), so a read sees either the old or the new file, and the
 * TUI flow reads it on the rewind path without reworking its sync
 * picker-open step.
 *
 * `configPath` defaults to `getConfigPath()`: the data directory of this
 * process, which the local runtime host pins to its own data directory
 * when it starts.
 */
export function readRewindScopePreference(configPath?: string): RewindScope | undefined {
  let path: string;
  try {
    path = configPath ?? getConfigPath();
  } catch {
    return undefined;
  }
  let text: string;
  try {
    text = fs.readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(text);
  } catch {
    return undefined;
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parseRewindConfig((parsed as Record<string, unknown>).rewind)?.defaultScope;
}
