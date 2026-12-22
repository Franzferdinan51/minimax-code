import { describe, expect, it, vi } from 'vitest';

import type { TuiFeatureScreen } from '../../src/tui/shell/surface-host.js';

import type { TuiRewindScope, TuiSessionInputSummary } from '../../src/runtime/port.js';
import { TuiSessionMutationFlow } from '../../src/tui/controller/product/session-mutation-flow.js';

const SESSION_ID = 'session-rewind-files';
const SUMMARY: TuiSessionInputSummary = {
  userMessageId: 'user-rewind-1',
  assistantMessageId: 'assistant-rewind-1',
  contentHead: 'Change a file for the rewind proof',
  timestamp: 1_700_000_000_000,
  fileChangeCount: 1,
};

type PushedScreen = TuiFeatureScreen & {
  id: string;
  handleInput(data: string): void;
  render(width: number): string[];
};

function createHarness(
  pinnedScope?: TuiRewindScope,
  revertedTurnIds: string[] = ['turn-rewind-1'],
) {
  const listSessionInputSummaries = vi.fn(async () => [SUMMARY]);
  const getSessionRewindPreview = vi.fn(async () => ({
    turns: [
      {
        turnId: 'turn-rewind-1',
        files: [{ filePath: 'src/proof.ts', action: 'modified' as const, skipped: false }],
      },
    ],
  }));
  const rewindSession = vi.fn(async () => ({
    rewound: false,
    turnDiffRewind: { status: 'rewound', revertedTurnIds },
  }));
  const append = vi.fn();
  const pushedScreens: PushedScreen[] = [];
  const surfaceHost = {
    pushFeature: vi.fn(({ screen }: { screen: PushedScreen }) => {
      pushedScreens.push(screen);
      return { id: screen.id, close: vi.fn(() => true), isActive: () => true };
    }),
    setChatFocus: vi.fn(),
  };
  const scopeWrites: TuiRewindScope[] = [];
  const flow = new TuiSessionMutationFlow({
    runtime: {
      listSessionInputSummaries,
      getSessionRewindPreview,
      rewindSession,
      listMessagePage: vi.fn(async () => ({ messages: [], hasMore: false })),
      editSessionMessage: vi.fn(),
    } as never,
    controller: {
      snapshot: () => ({
        session: { sessionId: SESSION_ID, title: 'Rewind files test' },
        sessions: [],
      }),
    } as never,
    sessionFlow: { activateSessionById: vi.fn() } as never,
    refreshProjection: vi.fn(async () => undefined),
    reloadSessionProjection: vi.fn(async () => undefined),
    surfaceHost: surfaceHost as never,
    editor: { setText: vi.fn() } as never,
    setHint: vi.fn(),
    append,
    setEditTranscriptBoundary: vi.fn(),
    onChanged: vi.fn(),
    hasLiveRun: () => false,
    rewindDefaultScope: {
      read: () => pinnedScope,
      write: async (scope: TuiRewindScope) => {
        scopeWrites.push(scope);
      },
    },
  });
  return { flow, getSessionRewindPreview, rewindSession, pushedScreens, scopeWrites, append };
}

/** Drives startRewind through the history picker and the file preview. */
async function driveToScopePicker(harness: ReturnType<typeof createHarness>) {
  harness.flow.startRewind();
  await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(1));
  harness.pushedScreens[0]?.handleInput('\r');
  await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(2));
  expect(harness.pushedScreens[1]?.id).toBe('session-mutation:rewind-preview');
  harness.pushedScreens[1]?.handleInput('\r');
}

describe('TuiSessionMutationFlow files-only rewind', () => {
  it('sends keepConversation for the Files only scope', async () => {
    const harness = createHarness();
    await driveToScopePicker(harness);
    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(3));
    expect(harness.pushedScreens[2]?.id).toBe('session-mutation:scope');

    const scopePicker = harness.pushedScreens[2];
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\r');

    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(4));
    expect(harness.pushedScreens[3]?.id).toBe('session-mutation:rewind-confirm');
    harness.pushedScreens[3]?.handleInput('\r');

    await vi.waitFor(() =>
      expect(harness.rewindSession).toHaveBeenCalledWith({
        sessionId: SESSION_ID,
        userMessageId: SUMMARY.userMessageId,
        clientRequestId: expect.stringMatching(/^tui-rewind_/u),
        rewindTurnDiff: true,
        keepConversation: true,
      }),
    );
    expect(harness.scopeWrites).toEqual([]);
  });

  it('writes the pin when the picker pin row was switched on', async () => {
    const harness = createHarness();
    await driveToScopePicker(harness);
    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(3));

    const scopePicker = harness.pushedScreens[2];
    // Down to the pin row, toggle it on, back up to Files only, confirm.
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\r');
    expect(harness.rewindSession).not.toHaveBeenCalled();
    scopePicker?.handleInput('\u001b[A');
    scopePicker?.handleInput('\r');

    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(4));
    harness.pushedScreens[3]?.handleInput('\r');

    await vi.waitFor(() =>
      expect(harness.rewindSession).toHaveBeenCalledWith(
        expect.objectContaining({ keepConversation: true }),
      ),
    );
    await vi.waitFor(() => expect(harness.scopeWrites).toEqual(['files']));
  });

  it('reports a partial restore plainly when no turn was fully reverted', async () => {
    // The diff receipt lists only fully reverted turns: a file skipped at
    // apply time (changed since the preview) leaves the list empty even
    // though other files were restored. That is the disclosed skip case,
    // not the generic did-not-complete-safely alarm.
    const harness = createHarness(undefined, []);
    await driveToScopePicker(harness);
    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(3));
    const scopePicker = harness.pushedScreens[2];
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\u001b[B');
    scopePicker?.handleInput('\r');
    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(4));
    harness.pushedScreens[3]?.handleInput('\r');

    await vi.waitFor(() =>
      expect(harness.rewindSession).toHaveBeenCalledWith(
        expect.objectContaining({ keepConversation: true }),
      ),
    );
    await vi.waitFor(() =>
      expect(harness.append).toHaveBeenCalledWith(
        expect.stringContaining('Some file changes could not be restored'),
        'warning',
      ),
    );
    expect(harness.append).not.toHaveBeenCalledWith(
      expect.stringContaining('did not complete safely'),
      expect.anything(),
    );
  });

  it('skips the scope picker entirely when a scope is pinned', async () => {
    const harness = createHarness('files');
    await driveToScopePicker(harness);
    await vi.waitFor(() => expect(harness.pushedScreens).toHaveLength(3));
    expect(harness.pushedScreens[2]?.id).toBe('session-mutation:rewind-confirm');

    harness.pushedScreens[2]?.handleInput('\r');
    await vi.waitFor(() =>
      expect(harness.rewindSession).toHaveBeenCalledWith(
        expect.objectContaining({ rewindTurnDiff: true, keepConversation: true }),
      ),
    );
    expect(harness.scopeWrites).toEqual([]);
  });
});
