import type { WorkflowBlock, WorkflowDefinition } from '../base';
import { outputsOfBlock, typeOf, changesRepository } from '../registry';

/** What only this set can tell to be wrong about a workflow. */

const is =
  (
    type: string,
    versions: number | number[],
    config: Record<string, string> = {},
  ) =>
  (block: WorkflowBlock) =>
    block.type === type &&
    [versions].flat().includes(block.version) &&
    Object.entries(config).every(([k, v]) => block.config[k] === v);

const KINDS = {
  'prompt.implement': is('prompt', [1, 3], { order: 'implement' }),
  'capy.change': is('capy', 1, { result: 'change' }),
  'capy.review': is('capy', 1, { result: 'review' }),
  'capy.answer': is('capy', 2),
  pull_request: is('pull_request', 1),
};
type Kind = keyof typeof KINDS;
const NAMES: Record<Kind, string> = {
  'prompt.implement': '“Write the code”',
  'capy.change': 'DEV',
  'capy.review': 'REV',
  'capy.answer': 'Capy with a “Prompt” of its own',
  pull_request: '“Pull request”',
};

export const blocksOf = (
  { blocks }: Pick<WorkflowDefinition, 'blocks'>,
  kind: Kind,
): [id: string, block: WorkflowBlock][] =>
  Object.entries(blocks).filter(([, b]) => KINDS[kind](b));

/** One of each is what the engine can follow for now. */
export function codeProblems(workflow: WorkflowDefinition): string[] {
  if (!changesRepository(workflow)) return [];
  const problems: string[] = [];
  for (const [kind, least] of [
    ['prompt.implement', 1],
    ['capy.change', 1],
    ['pull_request', 1],
    ['capy.review', 0],
    ['capy.answer', 0],
  ] as const) {
    const found = blocksOf(workflow, kind).length;
    const name = NAMES[kind];
    if (found < least)
      problems.push(`workflow: work on a repository needs ${name}`);
    if (found > 1)
      problems.push(
        `workflow: work on a repository can have only one ${name} for now`,
      );
  }
  return problems;
}

/** The runner keeps one session per Capy; it cannot start another yet. */
export function sessionProblems(
  name: string,
  { blocks, start }: WorkflowDefinition,
): string[] {
  if (name === start || blocks[name].config.session !== 'fresh') return [];
  const seen = new Set<string>();
  const follow = (id: string) => {
    if (!blocks[id] || seen.has(id)) return;
    seen.add(id);
    Object.values(blocks[id].next).forEach(follow);
  };
  for (const block of Object.values(blocks)) {
    if (typeOf(block).type === 'capy' && outputsOfBlock(block).length)
      Object.values(block.next).forEach(follow);
  }
  return seen.has(name)
    ? [`${name}: a fresh session is possible only at the start`]
    : [];
}

/**
 * A Capy keeps its working directory for the whole task, and all blocks of a
 * role are done by the same one. So it has the repository in all of them
 * or in none.
 */
export function placeProblems(
  name: string,
  workflow: WorkflowDefinition,
): string[] {
  const { role, reads_repository } = workflow.blocks[name].config;
  if (changesRepository(workflow)) {
    // It would leave the branch it works on, with what is not committed there.
    return role === 'developer'
      ? [
          `${name}.role: DEV stays on its branch here and cannot look at a commit; REV or ARB can`,
        ]
      : [];
  }
  if (reads_repository) return [];
  const other = blocksOf(workflow, 'capy.answer').find(
    ([, b]) => b.config.role === role && b.config.reads_repository,
  );
  return other
    ? [
        `${name}.reads_repository: “${other[1].title}” has the same role and reads the repository; one Capy does both, so set it here as well`,
      ]
    : [];
}
