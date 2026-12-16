import { describe, expect, it, vi } from 'vitest';

import {
  MCODE_LOCAL_LOGIN_NOTICE,
  runTuiLogin,
  runTuiLogout,
} from '../../src/cli/auth-command.js';

describe('Minimax Code auth commands', () => {
  it.each([true, false])('returns after dispatching browser logout (%s)', async (openBrowser) => {
    const writeError = vi.fn();
    const logoutUrl =
      'https://agent.minimax.cn/auth/logout?logout_redirect_uri=https%3A%2F%2Fagent.minimax.cn';
    const logout = vi.fn(async () => ({
      state: 'signed-out' as const,
      message: 'Signed out of MiniMax.',
      logoutUrl,
    }));
    const openExternalTarget = vi.fn(() => {
      expect(logout).toHaveBeenCalledOnce();
      expect(writeError).toHaveBeenCalledWith(expect.stringContaining(logoutUrl));
      return new Promise<void>(() => {});
    });

    await expect(
      runTuiLogout({
        createApplication: () => ({ login: vi.fn(), logout }),
        writeError,
        openBrowser,
        openExternalTarget,
      }),
    ).resolves.toBe('Signed out of MiniMax.');

    expect(logout).toHaveBeenCalledOnce();
    expect(writeError).toHaveBeenCalledWith(`Finish signing out in your browser:\n${logoutUrl}\n`);
    if (openBrowser) expect(openExternalTarget).toHaveBeenCalledWith(logoutUrl);
    else expect(openExternalTarget).not.toHaveBeenCalled();
  });

  it.each(['reject', 'throw'] as const)(
    'keeps logout successful when browser startup fails by %s',
    async (failure) => {
      const writeError = vi.fn();
      const logoutUrl =
        'https://agent.minimax.cn/auth/logout?logout_redirect_uri=https%3A%2F%2Fagent.minimax.cn';
      const logout = vi.fn(async () => ({
        state: 'signed-out' as const,
        message: 'Signed out of MiniMax.',
        logoutUrl,
      }));

      await expect(
        runTuiLogout({
          createApplication: () => ({ login: vi.fn(), logout }),
          writeError,
          openExternalTarget: () => {
            const error = new Error('no desktop session');
            if (failure === 'throw') throw error;
            return Promise.reject(error);
          },
        }),
      ).resolves.toBe('Signed out of MiniMax.');

      expect(writeError).toHaveBeenCalledWith(expect.stringContaining(logoutUrl));
      expect(writeError).toHaveBeenLastCalledWith(
        "Couldn't open the default browser. Open the sign-out URL above manually.\n",
      );
    },
  );

  it('creates the logout application for the explicitly selected region', async () => {
    const logout = vi.fn(async () => ({
      state: 'signed-out' as const,
      message: 'Signed out of MiniMax Global.',
    }));
    const createApplication = vi.fn(() => ({ login: vi.fn(), logout }));

    await runTuiLogout({ region: 'en', createApplication });

    expect(createApplication).toHaveBeenCalledWith('en');
    expect(logout).toHaveBeenCalledOnce();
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
