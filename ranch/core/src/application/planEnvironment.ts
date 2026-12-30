import { assignableRole, type PlanEnvironment } from '../domain';
import type { Herds } from './herds';

/** Read before a command runs, since what it checks is not asynchronous. */
export async function planEnvironment(
  herds: Pick<Herds, 'allHerds'>,
  /** Problems that keep a repository from being executed. */
  repoProblems: (repo: string) => string[],
): Promise<PlanEnvironment> {
  const hasDeveloperHerd = (await herds.allHerds()).some(
    h => assignableRole(h) === 'developer',
  );
  return {
    repoProblems: repo => [
      ...repoProblems(repo),
      ...(hasDeveloperHerd ? [] : ['no herd with the developer role']),
    ],
  };
}
