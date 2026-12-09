import { getConfig, getConfigPath, type Config } from '@mavis/config';
import { resolveMcodeBusinessTelemetryPolicy } from '../analytics/business-telemetry.js';
import type { McodeAuthEnvironment } from '../auth/environment.js';

export type McodeTelemetryCliAction = 'status' | 'preview';

export interface RunMcodeTelemetryCommandDependencies {
  readonly environment?: NodeJS.ProcessEnv;
  readonly readConfig?: () => Pick<Config, 'telemetry'>;
  readonly readConfigPath?: () => string;
  readonly resolveEnvironment?: (environment: NodeJS.ProcessEnv) => McodeAuthEnvironment;
  readonly now?: () => number;
  readonly randomId?: () => string;
}

export function runMcodeTelemetryCommand(
  action: McodeTelemetryCliAction,
  version: string,
  dependencies: RunMcodeTelemetryCommandDependencies = {},
): string {
  const environment = dependencies.environment ?? process.env;
  const config = (dependencies.readConfig ?? getConfig)();
  const channel = (configEnabled: boolean | undefined) =>
    resolveMcodeBusinessTelemetryPolicy({ configEnabled, environment });
  const policy = channel(config.telemetry.enabled);
  const status = {
    enabled: policy.enabled,
    configured: policy.configured,
    blockedBy: policy.blockedBy ?? null,
    configFile: (dependencies.readConfigPath ?? getConfigPath)(),
    channels: {
      usage: policy,
      metrics: channel(config.telemetry.metrics),
      diagnostics: channel(config.telemetry.diagnostics),
    },
    optInSetting: { telemetry: { enabled: true, metrics: true, diagnostics: true } },
    optOutEnvironment: ['MCODE_DISABLE_TELEMETRY=1', 'DO_NOT_TRACK=1'],
  };
  if (action === 'status') return `${JSON.stringify(status, null, 2)}\n`;
  return `${JSON.stringify(
    {
      ...status,
      request: null,
      message:
        'Business telemetry was removed in minimax-local (the offline-first fork). No telemetry request is ever sent.',
    },
    null,
    2,
  )}\n`;
}
