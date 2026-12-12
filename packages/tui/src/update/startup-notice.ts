import type { McodeUpdatePlan } from './application.js';

export interface McodeStartupUpdateNotice {
  readonly latestVersion: string;
}

export function shouldCheckMcodeUpdateOnStartup(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  // Local fork (offline-first): automatic startup update checks are hard-off.
  // The fork never phones a package registry in the background; updating is
  // a manual, user-initiated action only (`mcode update` / /update).
  void environment;
  return false;
}

export function resolveMcodeStartupUpdateNotice(
  plan: McodeUpdatePlan,
): McodeStartupUpdateNotice | undefined {
  if (plan.kind !== 'package-manager') return undefined;
  const latestVersion = plan.latestVersion.trim();
  return latestVersion ? { latestVersion } : undefined;
}
