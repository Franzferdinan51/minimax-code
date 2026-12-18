import { describe, expect, it, vi } from 'vitest';

import {
  MCODE_LOCAL_LOGIN_NOTICE,
  MCODE_LOCAL_LOGOUT_NOTICE,
  runTuiLogin,
  runTuiLogout,
} from '../../src/cli/auth-command.js';

describe('Minimax Code auth commands', () => {
  it('logout is a local notice: no OAuth application, no browser, no network', async () => {
    const createApplication = vi.fn(() => {
      throw new Error('logout must not create an auth application in the local fork');
    });
    const writeError = vi.fn();
    const openExternalTarget = vi.fn(async () => {});

    await expect(
      runTuiLogout({ createApplication, writeError, openExternalTarget }),
    ).resolves.toBe(MCODE_LOCAL_LOGOUT_NOTICE);

    expect(createApplication).not.toHaveBeenCalled();
    expect(writeError).not.toHaveBeenCalled();
    expect(openExternalTarget).not.toHaveBeenCalled();
    expect(MCODE_LOCAL_LOGOUT_NOTICE).toContain('removed in this local fork');
    expect(MCODE_LOCAL_LOGOUT_NOTICE).toContain('No account is signed in');
  });

  it('logout notice is the same with a region and the browser disabled', async () => {
    await expect(runTuiLogout({ region: 'en', openBrowser: false })).resolves.toBe(
      MCODE_LOCAL_LOGOUT_NOTICE,
    );
  });

  it('login is a local notice: no OAuth application, no browser, no network', async () => {
    const createApplication = vi.fn(() => {
      throw new Error('login must not create an auth application in the local fork');
    });
    const writeError = vi.fn();
    const openExternalTarget = vi.fn(async () => {});

    await expect(
      runTuiLogin({ createApplication, writeError, openExternalTarget }),
    ).resolves.toBe(MCODE_LOCAL_LOGIN_NOTICE);

    expect(createApplication).not.toHaveBeenCalled();
    expect(writeError).not.toHaveBeenCalled();
    expect(openExternalTarget).not.toHaveBeenCalled();
    expect(MCODE_LOCAL_LOGIN_NOTICE).toContain('removed in this local fork');
    expect(MCODE_LOCAL_LOGIN_NOTICE).toContain('provider add');
  });

  it('login notice is the same with a region and the browser disabled', async () => {
    await expect(runTuiLogin({ region: 'en', openBrowser: false })).resolves.toBe(
      MCODE_LOCAL_LOGIN_NOTICE,
    );
  });
});
