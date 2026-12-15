// Local fork (offline-first, phase 4): the API host's content-safety
// checker is a local pass-through - it must resolve pass for every scene
// and never fetch, even when the host is given a fetch implementation
// that would fail (or phone MiniMax's gateway).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalRuntimeApiHost } from '../../src/api/host.js';
import { SAFETY_SCENE } from '../../src/content-safety/api.js';
import { closeLocalRuntimeDb } from '../../src/persistence/db.js';

const hosts: Array<{ host: LocalRuntimeApiHost; dataDir: string }> = [];

function createHost(fetchImpl: typeof fetch) {
  const dataDir = mkdtempSync(join(tmpdir(), 'content-safety-offline-'));
  const config = {
    dataDir,
    provider: {},
    permissionMode: 'off' as const,
    permission: { nativeDelete: true },
  };
  const host = new LocalRuntimeApiHost({
    runtimeOwnerKind: 'tui',
    configGetter: () => config,
    fetchImpl,
  });
  hosts.push({ host, dataDir });
  return host;
}

afterEach(async () => {
  for (const { host, dataDir } of hosts.splice(0)) {
    await host.close();
    closeLocalRuntimeDb(dataDir);
    rmSync(dataDir, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

describe('offline content-safety checker (local fork)', () => {
  it('passes every scene locally and never fetches', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('gateway must not be called in the local fork');
    }) as unknown as typeof fetch;
    const host = createHost(fetchImpl);

    for (const scene of [
      SAFETY_SCENE.UserInput,
      SAFETY_SCENE.MessageOutput,
      SAFETY_SCENE.ConfigField,
    ]) {
      const result = await host.contentSafetyChecker('any local text', scene);
      expect(result.pass).toBe(true);
      expect(result.errorKind).toBeUndefined();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
