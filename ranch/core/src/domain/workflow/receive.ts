import { Draft, reject } from '../board/draft';
import { findTask } from '../board/graph';
import type { Board, CommandResult } from '../board/types';
import { typeOf } from './blocks/registry';
import { advanceTask, definitionOf } from './engine';
import { awaitReading } from './runAction';
import { isTokenOf, roundOf, signalFor, signalUrl } from './signals';
import { isOpenStep, openStepOf, runsOf } from './state';

/** Taking signals from other systems, and noticing that none has come. */

export type SignalRequest = {
  runId: string;
  block: string;
  round: number;
  token: string;
  /** What the other system sent, as JSON. */
  body: unknown;
};

const MAX_VALUE = 64 * 1024;

/**
 * Keeps the signal and lets the run go on when it waits for it. One that came
 * before the run is there waits in the board. The same one may be sent again.
 */
export function receiveSignal(
  board: Board,
  { runId, block, round, token, body }: SignalRequest,
  now: Date = new Date(),
): CommandResult<{ repeated: boolean }> {
  const run = board.runs?.find(r => r.id === runId);
  // Nothing says whether the run, the block or only the token is wrong.
  if (!run || !isTokenOf(run, { block, round }, token))
    return reject({ code: 'unknown_signal', message: 'no such address' });
  const definition = run.workflow.blocks[block];
  const read =
    definition && typeOf(definition).accepts?.(definition.config, body);
  if (!read)
    return reject({ code: 'unknown_signal', message: 'no such address' });
  if (!read.ok)
    return reject({ code: 'invalid_signal', message: read.problem });

  const value = JSON.stringify(read.value);
  if (value.length > MAX_VALUE)
    return reject({
      code: 'invalid_signal',
      message: 'the signal is too long',
    });
  const draft = new Draft(board, now);
  const before = board.signals?.find(
    s => s.runId === runId && s.block === block && s.round === round,
  );
  if (before) {
    return JSON.stringify(before.value) === value
      ? { ok: true, changes: draft.changes(), repeated: true }
      : reject({
          code: 'signal_taken',
          message: 'another signal has come to this address already',
        });
  }
  const steps = (board.steps ?? []).filter(s => s.runId === runId);
  if (run.state !== 'running' || round !== roundOf(steps, block))
    return reject({ code: 'signal_late', message: 'nobody waits for it now' });

  draft.setSignal({ runId, block, round, value: read.value, receivedAt: now });
  advanceTask(draft, run.taskId);
  const task = findTask(draft.board, run.taskId);
  if (task && steps.some(s => isOpenStep(s) && s.definition === block))
    awaitReading(draft, task);
  return { ok: true, changes: draft.changes(), repeated: false };
}

/**
 * Tasks whose open step can end without anybody doing anything: it waited for
 * as long as it may. Others hear of their results when those come.
 */
export function endWaiting(
  board: Board,
  now: Date = new Date(),
): CommandResult {
  const draft = new Draft(board, now);
  for (const step of (board.steps ?? []).filter(isOpenStep)) {
    if (step.state !== 'settling') continue;
    const found = definitionOf(board, step).watch?.(step, {
      now,
      signal: signalFor(board, step),
    });
    if (found) advanceTask(draft, step.taskId);
  }
  const changes = draft.changes();
  return changes.steps?.length
    ? { ok: true, changes }
    : { ok: false, rejections: [] };
}

/** Where to send the signal a task waits for now; undefined when for none. */
export function awaitedSignal(
  board: Board,
  taskId: string,
): string | undefined {
  const step = openStepOf(board, taskId);
  const run = step && runsOf(board, taskId).find(r => r.id === step.runId);
  if (!run || !typeOf(run.workflow.blocks[step.definition]).accepts)
    return undefined;
  const steps = (board.steps ?? []).filter(s => s.runId === run.id);
  return signalUrl(run, {
    block: step.definition,
    round: roundOf(steps, step.definition),
  });
}
