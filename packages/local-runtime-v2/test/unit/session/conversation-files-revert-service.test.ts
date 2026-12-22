import { describe, expect, it, vi } from 'vitest';

import { LocalTurnDiffRewindPreflightError } from '@mavis/local-runtime';

import {
  FilesRevertService,
  type FilesRevertDiffOutcome,
  type FilesRevertDiffPort,
} from '../../../src/application/session/conversation-files-revert-service.js';
import { RewindEditServiceError } from '../../../src/application/session/conversation-rewind-edit-service.js';
import {
  CONVERSATION_MUTATION_REQUEST_CONFLICT,
  MESSAGE_BOUNDARY_INVALID,
} from '../../../src/application/session/conversation-mutation-errors.js';
import type {
  RewindPlanInclusiveResult,
  SessionRewindCapability,
} from '../../../src/service/session-system/index.js';

const SESSION_ID = 'session-files-1';
const USER_MESSAGE_ID = 'msg-user-v1-42';

function planResult(
  overrides: Partial<RewindPlanInclusiveResult> = {},
): RewindPlanInclusiveResult {
  return {
    deletedMessageIds: ['msg-user-v1-42', 'msg-assistant-v1-43'],
    affectedTurnIds: ['turn-1', 'turn-2', 'turn-3'],
    targetTurnId: 'turn-1',
    subsequentUserMessageIds: [],
    partiallyRetainedTurnIds: [],
    targetIsQuestionnaireResponse: false,
    targetQuestionnaireResponseRewindEligible: false,
    ...overrides,
  } as RewindPlanInclusiveResult;
}

function fakePlan(result: RewindPlanInclusiveResult) {
  const planInclusive = vi.fn(async () => result);
  return { plan: { planInclusive } as unknown as SessionRewindCapability, planInclusive };
}

function fakeDiff(outcome: FilesRevertDiffOutcome) {
  const preflight = vi.fn(async () => undefined);
  const apply = vi.fn(async () => outcome);
  const port: FilesRevertDiffPort = { preflight, apply };
  return { port, preflight, apply };
}

const REQUEST = {
  sessionId: SESSION_ID,
  userMessageId: USER_MESSAGE_ID,
  clientRequestId: 'tui-rewind_test-1',
};

describe('FilesRevertService', () => {
  it('reverts the fully deleted turns and never the partially retained ones', async () => {
    const { plan } = fakePlan(planResult({ partiallyRetainedTurnIds: ['turn-2'] }));
    const { port, preflight, apply } = fakeDiff({
      status: 'rewound',
      revertedTurnIds: ['turn-3', 'turn-1'],
    });
    const service = new FilesRevertService({ plan, diffRewind: port });

    const result = await service.revertFiles(REQUEST);

    expect(preflight).toHaveBeenCalledWith({
      operationId: REQUEST.clientRequestId,
      sessionId: SESSION_ID,
      fullyDeletedTurnIds: ['turn-1', 'turn-3'],
      partiallyRetainedTurnIds: ['turn-2'],
    });
    expect(apply).toHaveBeenCalledWith({
      operationId: REQUEST.clientRequestId,
      sessionId: SESSION_ID,
    });
    expect(result.turnDiffRewind).toEqual({
      status: 'rewound',
      revertedTurnIds: ['turn-3', 'turn-1'],
    });
  });

  it('passes a no-diff outcome through untouched', async () => {
    const { plan } = fakePlan(planResult({ affectedTurnIds: [], partiallyRetainedTurnIds: [] }));
    const { port } = fakeDiff({ status: 'no-diff' });
    const service = new FilesRevertService({ plan, diffRewind: port });

    const result = await service.revertFiles(REQUEST);
    expect(result.turnDiffRewind).toEqual({ status: 'no-diff' });
  });

  it('passes a failed-after-rewind outcome through with its error code', async () => {
    const { plan } = fakePlan(planResult());
    const { port } = fakeDiff({
      status: 'failed-after-rewind',
      revertedTurnIds: ['turn-1'],
      errorCode: 'conflict',
    });
    const service = new FilesRevertService({ plan, diffRewind: port });

    const result = await service.revertFiles(REQUEST);
    expect(result.turnDiffRewind).toEqual({
      status: 'failed-after-rewind',
      revertedTurnIds: ['turn-1'],
      errorCode: 'conflict',
    });
  });

  it('rejects an ineligible questionnaire target before touching the diff store', async () => {
    const { plan } = fakePlan(
      planResult({
        targetIsQuestionnaireResponse: true,
        targetQuestionnaireResponseRewindEligible: false,
      }),
    );
    const { port, preflight } = fakeDiff({ status: 'no-diff' });
    const service = new FilesRevertService({ plan, diffRewind: port });

    await expect(service.revertFiles(REQUEST)).rejects.toMatchObject({
      name: 'RewindEditServiceError',
      code: MESSAGE_BOUNDARY_INVALID,
    });
    expect(preflight).not.toHaveBeenCalled();
  });

  it('maps a preflight request conflict onto the mutation conflict code', async () => {
    const { plan } = fakePlan(planResult());
    const port: FilesRevertDiffPort = {
      preflight: vi.fn(async () => {
        throw new LocalTurnDiffRewindPreflightError(
          'request-conflict',
          'plan already exists for another request',
        );
      }),
      apply: vi.fn(async () => ({ status: 'no-diff' }) as FilesRevertDiffOutcome),
    };
    const service = new FilesRevertService({ plan, diffRewind: port });

    const error = await service.revertFiles(REQUEST).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RewindEditServiceError);
    expect((error as RewindEditServiceError).code).toBe(CONVERSATION_MUTATION_REQUEST_CONFLICT);
  });

  it('rethrows other preflight failures unchanged', async () => {
    const { plan } = fakePlan(planResult());
    const failure = new LocalTurnDiffRewindPreflightError('invalid-request', 'bad plan');
    const port: FilesRevertDiffPort = {
      preflight: vi.fn(async () => {
        throw failure;
      }),
      apply: vi.fn(async () => ({ status: 'no-diff' }) as FilesRevertDiffOutcome),
    };
    const service = new FilesRevertService({ plan, diffRewind: port });

    await expect(service.revertFiles(REQUEST)).rejects.toBe(failure);
  });

  it('rejects malformed ids before planning', async () => {
    const { plan, planInclusive } = fakePlan(planResult());
    const { port } = fakeDiff({ status: 'no-diff' });
    const service = new FilesRevertService({ plan, diffRewind: port });

    await expect(
      service.revertFiles({ ...REQUEST, sessionId: '  ' }),
    ).rejects.toMatchObject({ code: MESSAGE_BOUNDARY_INVALID });
    await expect(
      service.revertFiles({ ...REQUEST, userMessageId: 'not-a-user-message' }),
    ).rejects.toMatchObject({ code: MESSAGE_BOUNDARY_INVALID });
    await expect(
      service.revertFiles({ ...REQUEST, clientRequestId: '' }),
    ).rejects.toMatchObject({ code: MESSAGE_BOUNDARY_INVALID });
    expect(planInclusive).not.toHaveBeenCalled();
  });
});
