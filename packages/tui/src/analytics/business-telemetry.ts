import type { MavisBuildEnv, MavisRegion } from '@mavis/config';

// minimax-local (offline-first fork): business telemetry is REMOVED, not
// disabled. There is no endpoint, no payload builder and no transport in
// this module anymore; the factory below returns an inert tracker so the
// existing call sites keep compiling while every event goes nowhere.

export type McodeChatType = 'chat' | 'agent_team' | 'claw' | 'hermes' | 'IM';
export type McodeLoginSource =
  | 'agent_web'
  | 'agent_desktop'
  | 'openplatform'
  | 'mcode_tui'
  | 'mcode_cli';
export type McodeLoginFailReason = '' | '1' | '2' | '3' | '4' | '5';
export type McodeSlashCommandType =
  | 'skill'
  | 'new_chat'
  | 'summarize'
  | 'plan_mode'
  | 'goal_mode'
  | 'other';
export type McodeAtCommandType = 'plugins' | 'goal_mode' | 'plan_mode' | 'file' | 'directory';
export type McodeDurationBucket =
  'not_applicable' | 'under_1m' | '1m_to_5m' | '5m_to_30m' | 'over_30m';

interface ChatContextProperties {
  readonly chat_type: McodeChatType;
}

export interface McodeBusinessEventMap {
  readonly plugin_install: {
    readonly install_entry: 'cli';
    readonly entry: 'cli';
    readonly source: 'official' | 'local' | 'custom';
    readonly plugin_id?: string;
  };
  readonly tui_launch: { readonly launch_type: 'cold' | 'hot' };
  readonly login_click: Record<string, never>;
  readonly logout_click: Record<string, never>;
  readonly login_result: {
    readonly source: McodeLoginSource;
    readonly result_type: '1' | '2';
    readonly fail_reason: McodeLoginFailReason;
    readonly login_type: 'google' | 'mobile' | 'wechat' | 'apple' | 'minimax_sso' | 'minimax_oauth';
  };
  readonly btw_session_lifecycle: {
    readonly phase: 'opened' | 'closed';
    readonly duration_bucket: McodeDurationBucket;
    readonly exit_reason: '' | 'ctrl_c' | 'ctrl_d' | 'navigation' | 'replaced';
  };
  /**
   * TUI-only metric, in the shape Desktop used before it moved to the
   * `prompt_suggestion_*` events. The text is never reported.
   */
  readonly prompt_suggestion: {
    readonly session_id: string;
    readonly turn_id: string;
    readonly prompt_version: string;
    readonly elapsed_ms: number;
    readonly action: 'shown' | 'accepted' | 'sent';
    readonly edited?: boolean;
  };
  readonly chat_send: ChatContextProperties & {
    readonly is_first_message: 0 | 1;
    readonly is_attachment: 'text' | 'attachment';
  };
  readonly slash_command_menu_view: ChatContextProperties;
  readonly slash_command_click: ChatContextProperties & {
    readonly command_type: McodeSlashCommandType;
  };
  readonly at_command_menu_view: ChatContextProperties;
  readonly at_command_click: ChatContextProperties & {
    readonly command_type: McodeAtCommandType;
  };
}

export type McodeBusinessEventName = keyof McodeBusinessEventMap;
export type McodeBusinessEvent = {
  [Event in McodeBusinessEventName]: {
    readonly event: Event;
    readonly properties: McodeBusinessEventMap[Event];
  };
}[McodeBusinessEventName];

export interface McodeBusinessTelemetry {
  track<Event extends McodeBusinessEventName>(
    event: Event,
    properties: McodeBusinessEventMap[Event],
  ): void;
  flush(): Promise<void>;
}

export interface CreateMcodeBusinessTelemetryOptions {
  readonly region: MavisRegion;
  readonly buildEnv: MavisBuildEnv;
  readonly version: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly randomId?: () => string;
  readonly queueLimit?: number;
  readonly timeoutMs?: number;
}

export interface McodeTelemetryPolicy {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly blockedBy?: 'MCODE_DISABLE_TELEMETRY' | 'DO_NOT_TRACK';
}

export interface McodeBusinessTelemetryPreview {
  readonly endpoint: string;
  readonly method: 'POST';
  readonly contentType: 'application/x-www-form-urlencoded';
  readonly payload: SensorsPayload;
}

export interface SensorsPayload {
  readonly identities: { readonly $identity_cookie_id: string };
  readonly distinct_id: string;
  readonly lib: {
    readonly $lib: 'js';
    readonly $lib_method: 'code';
    readonly $lib_version: string;
  };
  readonly properties: Record<string, unknown>;
  readonly type: 'track';
  readonly event: McodeBusinessEventName;
  readonly time: number;
}

export function resolveMcodeBusinessTelemetryPolicy(options: {
  readonly configEnabled?: boolean;
  readonly environment?: NodeJS.ProcessEnv;
}): McodeTelemetryPolicy {
  void options;
  return { enabled: false, configured: false };
}

export function createMcodeBusinessTelemetry(
  options: CreateMcodeBusinessTelemetryOptions,
): McodeBusinessTelemetry {
  void options;
  return {
    track() {},
    async flush() {},
  };
}

export function bucketMcodeDuration(durationMs: number): McodeDurationBucket {
  if (durationMs < 60_000) return 'under_1m';
  if (durationMs < 5 * 60_000) return '1m_to_5m';
  if (durationMs < 30 * 60_000) return '5m_to_30m';
  return 'over_30m';
}
