import {
  type Board,
  boardBranches,
  capyOf,
  changesRepository,
  currentStepsOf,
  definitionOf,
  type FixOutput,
  isOpenStep,
  isTerminal,
  lastAttempt,
  type PullRequestObservation,
  type Task,
  type Verdict,
  workflowOf,
} from '../domain';
import type { GitPullRequest } from '@letsdev-it/capy-core';
import type { Steps } from '../telemetry/steps';
import type { GitPort } from './gitPort';

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 1000);

type Context = {
  port: GitPort;
  board: Board;
  task: Task;
  pr: GitPullRequest;
  steps: Steps;
};

/** Whether the provider can have anything to say about the task. */
export function isObservable(board: Board, task: Task): boolean {
  if (!task.repo || isTerminal(task.status)) return false;
  // A task that only reads the repository has no pull request.
  if (!changesRepository(workflowOf(board, task.id))) return false;
  return (
    !!task.pr ||
    currentStepsOf(board, task.id).some(s => lastAttempt(board, s.id)?.endedAt)
  );
}

/**
 * Reads what the Git provider shows about a task. It only reports
 * facts, each with the commit it belongs to; what they mean is decided by the
 * policy. It never throws: a failed reading is a fact as well, and a
 * different one than a pull request that does not exist.
 */
export async function observePullRequest(
  git: (repo: string) => GitPort,
  board: Board,
  task: Task,
  steps: Steps,
): Promise<PullRequestObservation> {
  // Whatever happens after this moment may be missing from the answers.
  const at = new Date();
  const unclear = (reason: string): PullRequestObservation => ({
    kind: 'undetermined',
    at,
    reason,
  });
  const repo = task.repo!;
  let port: GitPort;
  let check: Awaited<ReturnType<GitPort['reader']['check']>>;
  try {
    port = git(repo);
    const branches = boardBranches(board, task);
    check = await steps.run(
      'git.check_pull_request',
      { repo, ...branches },
      () => port.reader.check(repo, branches),
    );
  } catch (error) {
    return { kind: 'unavailable', at, reason: messageOf(error) };
  }
  if (check.state === 'unavailable') {
    return {
      kind: 'unavailable',
      at,
      reason: check.error ?? 'The Git provider does not answer',
    };
  }
  if (check.state === 'missing') return { kind: 'missing', at };
  if (!check.pr) return unclear('The Git provider did not name the change');
  const { merged, ...pr } = check.pr;
  if (task.pr && task.pr.number !== pr.number) {
    return unclear(`Unexpected pull request #${pr.number}`);
  }
  if (check.state === 'closed') {
    return merged === undefined
      ? unclear('It is not known whether the change was merged')
      : {
          kind: 'confirmed',
          at,
          pr: { ...pr, state: merged ? 'merged' : 'closed' },
        };
  }
  const state = check.state === 'draft' ? 'draft' : 'open';
  const context: Context = { port, board, task, pr, steps };
  try {
    // The provider refuses to answer about reviews when the head has moved
    // since the check, so nothing here mixes two commits.
    const review =
      state === 'open' && port.reader.reviewSnapshot
        ? await steps.run('git.read_reviews', { repo, pr }, () =>
            port.reader.reviewSnapshot!(repo, pr),
          )
        : undefined;
    const verdict = await readVerdict(context);
    const refusal = await readRefusal(context);
    return {
      kind: 'confirmed',
      at,
      pr: { ...pr, state },
      ...(review ? { review } : {}),
      ...(verdict !== undefined ? { verdict } : {}),
      ...(refusal ? { refusal } : {}),
    };
  } catch (error) {
    return unclear(messageOf(error));
  }
}

/** What REV said about the commit it was given, whatever the head is now. */
async function readVerdict({
  port,
  board,
  task,
  pr,
  steps,
}: Context): Promise<Verdict | null | undefined> {
  const step = currentStepsOf(board, task.id).find(
    s => isOpenStep(s) && definitionOf(board, s).order === 'review',
  );
  const attempt = step && lastAttempt(board, step.id);
  const capy = attempt && capyOf(board, attempt.assignmentId);
  if (!capy || attempt.state !== 'succeeded' || !attempt.revision) {
    return undefined;
  }
  const { reader, apps } = port;
  const repo = task.repo!;
  const login = await apps.reviewerBotLogin();
  if (!login) return undefined;
  const reviewed = { ...pr, sha: attempt.revision };
  const input = { repo, pr: reviewed, login, reviewer: capy.name };
  const common = { executionId: attempt.id, revision: attempt.revision };
  const approval = await steps.run('git.read_approval', input, () =>
    reader.approvedReview(repo, reviewed, login, capy.name, attempt.startedAt),
  );
  if (approval) {
    return { ...common, decision: 'approved', reviewId: String(approval) };
  }
  if (!reader.reviewerRequest) return null;
  const request = await steps.run('git.read_review_request', input, () =>
    reader.reviewerRequest!(
      repo,
      reviewed,
      login,
      capy.name,
      attempt.startedAt,
    ),
  );
  return request
    ? {
        ...common,
        decision: 'changes_requested',
        reviewId: request.id,
        feedback: request.feedback,
      }
    : null;
}

/** Why DEV left the commit as it was, until it is known. */
async function readRefusal({ port, board, task, pr, steps }: Context) {
  const step = currentStepsOf(board, task.id)
    .filter(s => definitionOf(board, s).order !== 'review')
    .at(-1);
  const attempt = step && lastAttempt(board, step.id);
  const capy = attempt && capyOf(board, attempt.assignmentId);
  const explained =
    attempt?.refusalReason ||
    (step?.output as FixOutput & { reason?: string })?.reason;
  const { reader } = port;
  if (
    !capy ||
    definitionOf(board, step).order !== 'fix' ||
    step.input.revision !== pr.sha ||
    attempt.state !== 'succeeded' ||
    explained ||
    !reader.developerResponse
  ) {
    return undefined;
  }
  const developer = capy.name;
  const since = attempt.startedAt;
  const reason = await steps.run(
    'git.read_developer_response',
    { repo: task.repo, pr, developer, since },
    () =>
      reader.developerResponse!(
        task.repo!,
        pr,
        since,
        attempt.endedAt ?? undefined,
        developer,
      ),
  );
  return reason ? { executionId: attempt.id, reason } : undefined;
}
