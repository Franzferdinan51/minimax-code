import { LocalTurnDiffRewindPreflightError } from '@mavis/local-runtime';

import type { SessionRewindCapability } from '../../service/session-system/index.js';
import type { TurnDiffRewindOutcome } from '../../service/turn-system/index.js';
import {
  CONVERSATION_MUTATION_REQUEST_CONFLICT,
  MESSAGE_BOUNDARY_INVALID,
} from './conversation-mutation-errors.js';
import { RewindEditServiceError } from './conversation-rewind-edit-service.js';

/** The diff engine's apply receipt: a rewind outcome minus 'not-requested'. */
export type FilesRevertDiffOutcome = Exclude<TurnDiffRewindOutcome, { status: 'not-requested' }>;

/**
 * The slice of the turn-diff rewind capability this service drives. It is
 * the same capability the history rewind's projections use (preflight
 * builds the operation's file plan, apply executes it), minus the history
 * rewrite that normally surrounds it.
 */
export interface FilesRevertDiffPort {
  preflight(input: {
    readonly operationId: string;
    readonly sessionId: string;
    readonly fullyDeletedTurnIds: readonly string[];
    readonly partiallyRetainedTurnIds: readonly string[];
  }): Promise<void>;
  apply(input: {
    readonly operationId: string;
    readonly sessionId: string;
  }): Promise<FilesRevertDiffOutcome>;
}

export interface FilesRevertRequest {
  readonly sessionId: string;
  readonly userMessageId: string;
  readonly clientRequestId: string;
}

export interface FilesRevertResult {
  readonly turnDiffRewind: TurnDiffRewindOutcome;
}

export interface FilesRevertServiceDependencies {
  readonly plan: Pick<SessionRewindCapability, 'planInclusive'>;
  readonly diffRewind: FilesRevertDiffPort;
}

/**
 * Files-only rewind: restore the file changes made from a picked user
 * message onward WITHOUT touching the conversation. This is grok-local's
 * third rewind mode ("Files only"), which the conversation rewind/edit
 * service cannot express — its operation always truncates history.
 *
 * The turn set and safety rules are exactly the conversation-and-files
 * rewind's: the display plan for the target names the affected turns,
 * partially retained turns (their messages straddle the target) are
 * skipped by the diff engine, and every file is re-checked against its
 * recorded after-state immediately before its write, so a file changed
 * since is skipped, never overwritten. The preview the user confirmed
 * was computed from the same plan over the same turn set.
 *
 * Idempotency lives in the diff store, not the session operation store:
 * preflight asserts the stored plan's identity for the operation id and
 * apply returns the persisted receipt, so a retry with the same client
 * request id replays the outcome, and a retry with a new id simply finds
 * the already-reverted change sets no longer active. No history stage
 * exists to recover, so no session operation row is written.
 */
export class FilesRevertService {
  constructor(private readonly deps: FilesRevertServiceDependencies) {}

  async revertFiles(input: FilesRevertRequest): Promise<FilesRevertResult> {
    if (
      !input.sessionId.trim() ||
      !input.clientRequestId.trim() ||
      !/^msg-user-v1-\S+$/u.test(input.userMessageId)
    ) {
      throw new RewindEditServiceError(
        MESSAGE_BOUNDARY_INVALID,
        'Files-only rewind requires a committed msg-user-v1 user message',
      );
    }
    const plan = await this.deps.plan.planInclusive({
      sessionId: input.sessionId,
      fromMessageId: input.userMessageId,
    });
    if (plan.targetIsQuestionnaireResponse && !plan.targetQuestionnaireResponseRewindEligible) {
      throw new RewindEditServiceError(
        MESSAGE_BOUNDARY_INVALID,
        'Questionnaire responses cannot be rewound or edited',
      );
    }
    const partiallyRetained = new Set(plan.partiallyRetainedTurnIds ?? []);
    const fullyDeletedTurnIds = plan.affectedTurnIds.filter(
      (turnId) => !partiallyRetained.has(turnId),
    );
    try {
      await this.deps.diffRewind.preflight({
        operationId: input.clientRequestId,
        sessionId: input.sessionId,
        fullyDeletedTurnIds,
        partiallyRetainedTurnIds: [...partiallyRetained],
      });
    } catch (error) {
      if (
        error instanceof LocalTurnDiffRewindPreflightError &&
        error.code === 'request-conflict'
      ) {
        throw new RewindEditServiceError(
          CONVERSATION_MUTATION_REQUEST_CONFLICT,
          error.message,
          false,
          { cause: error },
        );
      }
      throw error;
    }
    const receipt = await this.deps.diffRewind.apply({
      operationId: input.clientRequestId,
      sessionId: input.sessionId,
    });
    return { turnDiffRewind: toTurnDiffRewindOutcome(receipt) };
  }
}

function toTurnDiffRewindOutcome(receipt: FilesRevertDiffOutcome): TurnDiffRewindOutcome {
  switch (receipt.status) {
    case 'rewound':
      return { status: 'rewound', revertedTurnIds: [...receipt.revertedTurnIds] };
    case 'failed-after-rewind':
      return {
        status: 'failed-after-rewind',
        revertedTurnIds: [...receipt.revertedTurnIds],
        errorCode: receipt.errorCode,
      };
    default:
      return { status: 'no-diff' };
  }
}
