import type { TaskWork } from './boardTypes';
import { humanize } from '@letsdev-it/capy-react';

const STEP_NAMES: Record<string, string> = {
  implement: 'Implementation',
  review: 'Review',
  fix: 'Fixes',
};

/** `Review`, or `Review 2` from the second round on. */
export function stepTitle(step: string, iteration?: number) {
  const name = STEP_NAMES[step] ?? humanize(step);
  return iteration && iteration > 1 ? `${name} ${iteration}` : name;
}

const PROBLEMS = {
  failed: 'the attempt failed',
  interrupted: 'the attempt was interrupted',
  no_evidence: 'no result appeared',
  contract: 'the result does not fit the step',
  loop: 'the run seems to go round',
  unknown: 'nobody knows whether it was done',
  repeated: 'an earlier run did it already',
  stuck: 'the Capy got stuck twice',
  time: 'the Capy worked for too long',
  budget: 'the budget is used up',
  late: 'no signal came in time',
};

/** Why nobody works on the step, in a few words; null while somebody does. */
export function waitingText({ order, waiting, problem }: TaskWork) {
  if (!waiting) return null;
  switch (waiting.kind) {
    case 'no_herd':
      return 'Waiting: no herd has this role';
    case 'herds_disabled':
      return 'Waiting: no enabled herd';
    case 'hosts_offline':
      return 'Waiting: the hosts of the herds are offline';
    case 'free_place':
      return 'Waiting for a free place';
    case 'herd_place':
      return `Waiting for a free place in ${waiting.herd}`;
    case 'host_offline':
      return `Waiting: host ${waiting.host} is offline`;
    case 'lost_capy':
      return 'Waiting: the host lost the Capy';
    case 'starting':
      return 'Waiting for the Capy to start';
    case 'answer':
      return 'Waiting for an answer to a question';
    case 'quota':
      return 'Waiting for the model quota';
    case 'retry':
      return 'Waiting for a provider retry';
    case 'dependency':
      return 'Waiting for a task that was started again';
    case 'repository':
      return waiting.problem
        ? `Waiting: the repository cannot be read (${waiting.problem})`
        : 'Waiting for the commit to read';
    case 'result':
      if (order === 'checks') return 'Waiting for the checks of CI';
      if (order === 'signal') return 'Waiting for a signal from outside';
      if (order === 'answer') return 'Waiting for the answer';
      if (order === 'review') return 'Waiting for the verdict to appear';
      return order === 'fix'
        ? 'Waiting for the new commit to appear'
        : 'Waiting for the pull request to appear';
    case 'decision':
      return problem
        ? `Needs your decision: ${PROBLEMS[problem]}`
        : 'Needs your decision';
    default:
      return 'Waiting';
  }
}

/** What happened to a step that waits for a human decision. */
export function decisionText({ order, problem, waiting, actions }: TaskWork) {
  const missing: Record<string, string> = {
    review: 'no verdict appeared',
    fix: 'no new commit appeared on the pull request',
  };
  let happened = 'This step needs your decision.';
  if (problem === 'failed') happened = 'The attempt failed.';
  else if (problem === 'interrupted')
    happened = 'The attempt was interrupted before it finished.';
  else if (problem === 'no_evidence')
    happened = `The Capy finished, but ${
      missing[order] ?? 'no pull request appeared'
    }.`;
  else if (problem === 'loop')
    happened = 'The run came to the same block too many times.';
  else if (problem === 'unknown')
    happened = 'It may have been done, but there was no clear answer.';
  else if (problem === 'repeated')
    happened = 'An earlier run of this task has done this already.';
  else if (problem === 'stuck')
    happened = 'The Capy showed no sign of life, for the second time.';
  else if (problem === 'time')
    happened = 'The Capy worked for as long as it may.';
  else if (problem === 'budget')
    happened = 'The Capy has used up the budget of its block in this run.';
  else if (problem === 'late')
    happened = 'Nothing came from outside for as long as the block may wait.';
  else if (problem === 'contract')
    happened = 'The input or the result does not fit what the step expects.';
  else if (waiting?.kind === 'lost_capy') happened = 'The host lost the Capy.';
  const choices = [
    actions.includes('retry') &&
      (actions.includes('accept') ? 'do it again' : 'retry the step'),
    actions.includes('accept') && 'take it as done',
    actions.includes('continue') &&
      (problem === 'late'
        ? 'wait as long again; a signal still counts in the meantime'
        : 'let it go on, and its blocks are counted from the beginning'),
    actions.includes('raise') && 'give it the same budget again',
    actions.includes('no_change') && 'confirm that nothing has to change',
  ].filter(Boolean);
  return choices.length
    ? `${happened} You can ${choices.join(' or ')}.`
    : happened;
}
