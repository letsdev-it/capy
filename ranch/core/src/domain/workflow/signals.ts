import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Board } from '../board/types';
import type { Signal, WorkflowRun, WorkflowStep } from './types';

/**
 * Addresses for signals from other systems. One address is for one
 * block of one run, and for one time the run waits there. So whoever has it can
 * move nothing else, and a signal that comes late or twice changes nothing.
 */

type Place = { block: string; round: number };

/**
 * Which time the run waits, or will wait, at the block. A step that was
 * canceled counts as well: a signal for it is about something that has changed.
 */
export const roundOf = (
  steps: readonly WorkflowStep[],
  block: string,
): number =>
  1 +
  steps.filter(
    s =>
      s.definition === block &&
      (s.state === 'completed' || s.state === 'canceled'),
  ).length;

const tokenOf = (secret: string, { block, round }: Place) =>
  createHmac('sha256', secret).update(`${block}/${round}`).digest('base64url');

/** Undefined for a run from before there were signals. */
export function signalUrl(
  run: { id?: string; signals?: WorkflowRun['signals'] },
  place: Place,
): string | undefined {
  if (!run.id || !run.signals) return undefined;
  const { address, secret } = run.signals;
  return [
    address,
    encodeURIComponent(run.id),
    place.block,
    place.round,
    tokenOf(secret, place),
  ].join('/');
}

export function isTokenOf(
  run: Pick<WorkflowRun, 'signals'>,
  place: Place,
  token: string,
): boolean {
  if (!run.signals) return false;
  const expected = Buffer.from(tokenOf(run.signals.secret, place));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The signal an open step waits for, if it is there already. */
export function signalFor(
  board: Pick<Board, 'signals' | 'steps'>,
  step: WorkflowStep,
): Signal | undefined {
  const earlier = (board.steps ?? []).filter(
    s => s.runId === step.runId && s.sequence < step.sequence,
  );
  const round = roundOf(earlier, step.definition);
  return board.signals?.find(
    s =>
      s.runId === step.runId &&
      s.block === step.definition &&
      s.round === round,
  );
}
