import type { McodeAuthApplication } from '../auth/application.js';
import { type TuiExternalTargetOpener } from '../host/open-external.js';
import { prepareTuiDataDir } from '../runtime/data-dir.js';
import type { MavisRegion } from '@mavis/config';

interface TuiAuthCommandApplication {
  login: McodeAuthApplication['login'];
  logout: McodeAuthApplication['logout'];
}

export interface RunTuiAuthCommandOptions {
  readonly region?: MavisRegion;
  readonly lane?: string;
  readonly createApplication?: (region?: MavisRegion) => TuiAuthCommandApplication;
  readonly writeError?: (value: string) => void;
  readonly prepareDataDir?: typeof prepareTuiDataDir;
  readonly openBrowser?: boolean;
  readonly openExternalTarget?: TuiExternalTargetOpener;
}

import {
  MCODE_LOCAL_LOGIN_NOTICE,
  MCODE_LOCAL_LOGOUT_NOTICE,
} from '../auth/local-login-notice.js';

export { MCODE_LOCAL_LOGIN_NOTICE, MCODE_LOCAL_LOGOUT_NOTICE };

export async function runTuiLogin(_options: RunTuiAuthCommandOptions = {}): Promise<string> {
  // Local fork: there is no MiniMax account login. Never create the OAuth
  // application, never start a device flow, never open a browser, and never
  // touch the network -- just tell the user how local providers work.
  return MCODE_LOCAL_LOGIN_NOTICE;
}

export async function runTuiLogout(_options: RunTuiAuthCommandOptions = {}): Promise<string> {
  // Local fork: there is no MiniMax account session to end. Never create
  // the OAuth application, never open a browser, and never touch the
  // network -- just show the local sign-out notice.
  return MCODE_LOCAL_LOGOUT_NOTICE;
}
