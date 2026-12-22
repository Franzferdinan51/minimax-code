import { describe, expect, it, vi } from 'vitest';

import type { RewindScope } from '@mavis/config';

import {
  runMcodeRewindScopeCommand,
  type RunMcodeRewindScopeCommandDependencies,
} from '../../src/cli/rewind-scope-command.js';

function deps(pinned?: RewindScope): RunMcodeRewindScopeCommandDependencies & {
  writes: Array<RewindScope | undefined>;
} {
  const writes: Array<RewindScope | undefined> = [];
  return {
    writes,
    readScope: () => pinned,
    readConfigPath: () => '/tmp/mcode-test/config.yaml',
    writeScope: vi.fn(async (scope: RewindScope | undefined) => {
      writes.push(scope);
    }),
  };
}

describe('mcode rewind-scope command', () => {
  it('reports that no scope is pinned by default', async () => {
    const output = await runMcodeRewindScopeCommand({ action: 'status' }, deps());
    expect(output).toContain('Rewind scope: not pinned');
    expect(output).toContain('/tmp/mcode-test/config.yaml');
  });

  it('reports the pinned scope', async () => {
    const output = await runMcodeRewindScopeCommand({ action: 'status' }, deps('files'));
    expect(output).toContain('Rewind scope: pinned to files');
  });

  it('pins a scope through the writer', async () => {
    const fake = deps();
    const output = await runMcodeRewindScopeCommand(
      { action: 'set', scope: 'conversation_and_files' },
      fake,
    );
    expect(fake.writes).toEqual(['conversation_and_files']);
    expect(output).toContain('pinned to conversation_and_files');
    expect(output).toContain('rewind-scope clear');
  });

  it('refuses an unknown scope without writing', async () => {
    const fake = deps();
    await expect(
      runMcodeRewindScopeCommand({ action: 'set', scope: 'everything' }, fake),
    ).rejects.toThrow(/Invalid rewind scope/);
    expect(fake.writes).toEqual([]);
  });

  it('clears an existing pin', async () => {
    const fake = deps('conversation');
    const output = await runMcodeRewindScopeCommand({ action: 'clear' }, fake);
    expect(fake.writes).toEqual([undefined]);
    expect(output).toContain('cleared');
  });

  it('clearing without a pin writes nothing', async () => {
    const fake = deps();
    const output = await runMcodeRewindScopeCommand({ action: 'clear' }, fake);
    expect(fake.writes).toEqual([]);
    expect(output).toContain('nothing to clear');
  });
});
