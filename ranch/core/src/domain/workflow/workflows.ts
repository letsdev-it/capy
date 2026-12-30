import type { Board } from '../board/types';
import { DEFAULT_TEXTS } from './orders';
import { parseWorkflow, WorkflowBlock, WorkflowDefinition } from './definition';

/** The same prompt block with other variables in its text. */
function withText(
  block: WorkflowBlock,
  ...changes: [from: string, to: string][]
): WorkflowBlock {
  let text = String(block.config.text);
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`No ${from} in the prompt`);
    text = text.replace(from, to);
  }
  return { ...block, config: { ...block.config, text } };
}

/**
 * The workflow of the first version as data: DEV implements, REV
 * reviews, a human accepts and merges at the Git provider. Change it
 * by adding a new version next to it: runs keep the one they started with, and
 * runs from before versions were stored all follow this one.
 */
export const developmentV1: WorkflowDefinition = parseWorkflow({
  id: 'development',
  version: 1,
  title: 'Development',
  start: 'implement',
  blocks: {
    implement: {
      type: 'prompt',
      version: 1,
      title: 'Write the code',
      config: { order: 'implement', session: 'fresh' },
      next: { next: 'developer' },
    },
    developer: {
      type: 'capy',
      version: 1,
      title: 'DEV',
      config: { role: 'developer', result: 'change' },
      next: {
        changed: 'review',
        declined: 'pull_request',
        no_change: 'done',
      },
    },
    review: {
      type: 'prompt',
      version: 1,
      title: 'Review the change',
      config: { order: 'review', session: 'continue' },
      next: { next: 'reviewer' },
    },
    reviewer: {
      type: 'capy',
      version: 1,
      title: 'REV',
      config: { role: 'reviewer', result: 'review' },
      next: { approved: 'pull_request', changes_requested: 'fix' },
    },
    fix: {
      type: 'prompt',
      version: 1,
      title: 'Respond to feedback',
      config: { order: 'fix', session: 'continue' },
      next: { next: 'developer' },
    },
    pull_request: {
      type: 'pull_request',
      version: 1,
      title: 'Human review',
      config: {},
      next: {
        changes_requested: 'fix',
        conflict: 'fix',
        updated: 'review',
      },
    },
    done: {
      type: 'end',
      version: 1,
      title: 'Done',
      config: { status: 'done' },
      next: {},
    },
    canceled: {
      type: 'end',
      version: 1,
      title: 'Canceled',
      config: { status: 'canceled' },
      next: {},
    },
  },
  triggers: [
    {
      id: 'merged',
      on: 'pull_request.merged',
      effect: 'interrupt',
      to: 'done',
    },
    {
      id: 'closed',
      on: 'pull_request.closed',
      effect: 'interrupt',
      to: 'canceled',
    },
  ],
});

/**
 * As the first version, but DEV and REV can go round only three times. Then an
 * arbiter decides, and its decision binds both. A dispute that goes on after
 * it is left to people.
 */
export const developmentV2: WorkflowDefinition = parseWorkflow({
  ...developmentV1,
  version: 2,
  blocks: {
    ...developmentV1.blocks,
    reviewer: {
      ...developmentV1.blocks.reviewer,
      next: { approved: 'pull_request', changes_requested: 'rounds' },
    },
    rounds: {
      type: 'limit',
      version: 1,
      title: 'Rounds of review',
      config: { rounds: 3 },
      next: { below: 'fix', reached: 'arbitrate', exceeded: 'pull_request' },
    },
    arbitrate: {
      type: 'prompt',
      version: 2,
      title: 'Settle the dispute',
      config: {
        text: `DEV and REV could not agree on a pull request. You are the arbiter: decide who is right about what is still disputed. Your decision is binding.

The task: {{task.title}}

{{task.description}}

What REV asked for in each round:

{{review.feedback}}

Read the change in pull request #{{pull_request.number}} with its comments, and the instructions of the repository. Side with REV only if the last request points to a real defect or an unmet requirement of the task. Taste, and work outside of the task, are no reason to hold a change back.`,
        session: 'continue',
      },
      next: { next: 'arbiter' },
    },
    arbiter: {
      type: 'capy',
      version: 2,
      title: 'Arbiter',
      config: {
        role: 'arbiter',
        result: {
          type: 'choice',
          options: [
            { id: 'dev', label: 'DEV is right' },
            { id: 'rev', label: 'REV is right' },
          ],
          reason: true,
        },
      },
      next: { dev: 'pull_request', rev: 'fix' },
    },
  },
});

/**
 * The first workflow without code: one Capy decides, and a yes is checked by
 * another one that knows only the answer.
 */
export const secondOpinionV1: WorkflowDefinition = parseWorkflow({
  id: 'second_opinion',
  version: 1,
  title: 'Second opinion',
  start: 'ask',
  blocks: {
    ask: {
      type: 'prompt',
      version: 2,
      title: 'Answer the question',
      config: {
        text: 'Answer this question with yes or no. Think it through first.\n\n{{task.title}}\n\n{{task.description}}',
        session: 'fresh',
      },
      next: { next: 'decide' },
    },
    decide: {
      type: 'capy',
      version: 2,
      title: 'Decide',
      config: { role: 'developer', result: { type: 'boolean' } },
      next: { yes: 'challenge', no: 'done' },
    },
    challenge: {
      type: 'prompt',
      version: 2,
      title: 'Look for objections',
      config: {
        text: 'Somebody was asked a question and answered yes ({{results.decide}}). Give the strongest objections to that answer in at most five sentences, in the language of the question.\n\nThe question: {{task.title}}\n\n{{task.description}}',
        session: 'continue',
      },
      next: { next: 'object' },
    },
    object: {
      type: 'capy',
      version: 2,
      title: 'Object',
      config: { role: 'reviewer', result: { type: 'text' } },
      next: { done: 'done' },
    },
    done: {
      type: 'end',
      version: 1,
      title: 'Done',
      config: { status: 'done' },
      next: {},
    },
  },
  triggers: [],
});

/** The first loop without code: a text goes back until REV accepts it. */
export const reviewedTextV1: WorkflowDefinition = parseWorkflow({
  id: 'reviewed_text',
  version: 1,
  title: 'Reviewed text',
  start: 'write',
  blocks: {
    write: {
      type: 'prompt',
      version: 2,
      title: 'Write the text',
      config: {
        text: 'Write the text described below, in the language of the description. The result is only the text.\n\n{{task.title}}\n\n{{task.description}}',
        session: 'fresh',
      },
      next: { next: 'writer' },
    },
    writer: {
      type: 'capy',
      version: 2,
      title: 'Writer',
      config: { role: 'developer', result: { type: 'text' } },
      next: { done: 'check' },
    },
    check: {
      type: 'prompt',
      version: 2,
      title: 'Check the text',
      config: {
        text: 'Check whether the text does what was asked for. Accept it if it does, even if you would have written it differently. Otherwise say exactly what has to change.\n\nWhat was asked for: {{task.title}}\n\n{{task.description}}\n\nThe text:\n\n{{results.writer}}',
        session: 'continue',
      },
      next: { next: 'critic' },
    },
    critic: {
      type: 'capy',
      version: 2,
      title: 'Critic',
      config: {
        role: 'reviewer',
        result: {
          type: 'choice',
          options: [
            { id: 'accept', label: 'Accepted' },
            { id: 'change', label: 'Has to change' },
          ],
          reason: true,
        },
      },
      next: { accept: 'done', change: 'rounds' },
    },
    rounds: {
      type: 'limit',
      version: 1,
      title: 'Rounds',
      config: { rounds: 3 },
      next: { below: 'rework', reached: 'canceled', exceeded: 'canceled' },
    },
    rework: {
      type: 'prompt',
      version: 2,
      title: 'Rework the text',
      config: {
        text: 'Your text has to change:\n\n{{reasons.critic}}\n\nWrite it again as a whole. The result is only the text.',
        session: 'continue',
      },
      next: { next: 'writer' },
    },
    done: {
      type: 'end',
      version: 1,
      title: 'Done',
      config: { status: 'done' },
      next: {},
    },
    canceled: {
      type: 'end',
      version: 1,
      title: 'Not accepted',
      config: { status: 'canceled' },
      next: {},
    },
  },
  triggers: [],
});

const { rounds: _limit, ...developmentBlocks } = developmentV2.blocks;

/**
 * As the second version, on variables and a condition instead of a limit
 *.
 */
export const developmentV3: WorkflowDefinition = parseWorkflow({
  ...developmentV2,
  version: 3,
  format: 2,
  constants: { max_rounds: 3 },
  blocks: {
    ...developmentBlocks,
    rounds: {
      type: 'condition',
      version: 1,
      title: 'Rounds of review',
      config: {
        mode: 'switch',
        cases: [
          {
            id: 'below',
            label: 'Below the limit',
            test: {
              left: 'reviewer.rejections',
              op: 'lt',
              right: { variable: 'const.max_rounds' },
            },
          },
          {
            id: 'reached',
            label: 'Limit reached',
            test: {
              left: 'reviewer.rejections',
              op: 'eq',
              right: { variable: 'const.max_rounds' },
            },
          },
        ],
      },
      next: { below: 'fix', reached: 'arbitrate', else: 'pull_request' },
    },
    arbitrate: withText(
      developmentBlocks.arbitrate,
      ['{{review.feedback}}', '{{reviewer.feedback.last(5)}}'],
      ['{{pull_request.number}}', '{{developer.pull_request}}'],
    ),
  },
});

/**
 * As the third version, with the orders of DEV and REV written in the workflow
 *. They say the same as before.
 */
export const developmentV4: WorkflowDefinition = parseWorkflow({
  ...developmentV3,
  version: 4,
  blocks: {
    ...developmentV3.blocks,
    implement: {
      ...developmentV3.blocks.implement,
      version: 3,
      config: {
        order: 'implement',
        text: DEFAULT_TEXTS.implement,
        session: 'fresh',
      },
    },
    review: {
      ...developmentV3.blocks.review,
      version: 3,
      config: {
        order: 'review',
        text: DEFAULT_TEXTS.review,
        session: 'continue',
      },
    },
    fix: {
      ...developmentV3.blocks.fix,
      version: 3,
      config: {
        order: 'fix',
        text: DEFAULT_TEXTS.fix,
        conflict: DEFAULT_TEXTS.conflict,
        session: 'continue',
      },
    },
  },
});

/**
 * As the fourth version, but REV gets a change only when CI has nothing against
 * it. DEV may try to fix the checks twice in a row; after that, and when
 * it gives up earlier, a person is asked.
 */
export const developmentV5: WorkflowDefinition = parseWorkflow({
  ...developmentV4,
  version: 5,
  constants: { ...developmentV4.constants, max_check_fixes: 2 },
  blocks: {
    ...developmentV4.blocks,
    developer: {
      ...developmentV4.blocks.developer,
      next: {
        ...developmentV4.blocks.developer.next,
        changed: 'checks',
        declined: 'gave_up',
      },
    },
    checks: {
      type: 'checks',
      version: 1,
      title: 'Checks',
      config: { limit: '60' },
      next: {
        passed: 'review',
        none: 'review',
        failed: 'check_fixes',
        late: 'checks_help',
      },
    },
    check_fixes: {
      type: 'condition',
      version: 1,
      title: 'Another try to fix CI?',
      config: {
        mode: 'if',
        test: {
          left: 'checks.failures',
          op: 'lte',
          right: { variable: 'const.max_check_fixes' },
        },
      },
      next: { yes: 'fix', no: 'checks_help' },
    },
    gave_up: {
      type: 'condition',
      version: 1,
      title: 'Did CI fail?',
      config: {
        mode: 'if',
        test: { left: 'checks.result', op: 'eq', right: { value: 'failed' } },
      },
      next: { yes: 'checks_help', no: 'pull_request' },
    },
    checks_help: {
      type: 'human',
      version: 1,
      title: 'Help with CI',
      config: {
        question: `CI holds back pull request #{{developer.pull_request}}: {{checks.result}}.

{{checks.failed}}

The last explanation of DEV, if it gave any: {{developer.reason}}

What now?`,
        answer: {
          type: 'choice',
          options: [
            { id: 'fix', label: 'Tell DEV what to do' },
            { id: 'again', label: 'Check again' },
            { id: 'review', label: 'Review it as it is' },
          ],
        },
        comment: 'optional',
        comment_required: ['fix'],
      },
      next: { fix: 'fix', again: 'checks', review: 'review' },
    },
    pull_request: {
      ...developmentV4.blocks.pull_request,
      next: {
        ...developmentV4.blocks.pull_request.next,
        updated: 'checks',
        checks_failed: 'checks',
      },
    },
  },
});

const { canceled: _, ...reviewedTextBlocks } = reviewedTextV1.blocks;

/** As the first version, but a text REV never accepted has failed. */
export const reviewedTextV2: WorkflowDefinition = parseWorkflow({
  ...reviewedTextV1,
  version: 2,
  blocks: {
    ...reviewedTextBlocks,
    rounds: {
      ...reviewedTextBlocks.rounds,
      next: { below: 'rework', reached: 'failed', exceeded: 'failed' },
    },
    failed: {
      type: 'end',
      version: 2,
      title: 'Not accepted',
      config: { status: 'failed' },
      next: {},
    },
  },
});

const { rounds: _rounds, ...reviewedTextV2Blocks } = reviewedTextV2.blocks;

/** As the second version, on variables and a condition. */
export const reviewedTextV3: WorkflowDefinition = parseWorkflow({
  ...reviewedTextV2,
  version: 3,
  format: 2,
  constants: { max_rounds: 3 },
  blocks: {
    ...reviewedTextV2Blocks,
    check: withText(reviewedTextV2Blocks.check, [
      '{{results.writer}}',
      '{{writer.result}}',
    ]),
    rounds: {
      type: 'condition',
      version: 1,
      title: 'Another round?',
      config: {
        mode: 'if',
        test: {
          left: 'critic.results.count',
          op: 'lt',
          right: { variable: 'const.max_rounds' },
        },
      },
      next: { yes: 'rework', no: 'failed' },
    },
    rework: withText(reviewedTextV2Blocks.rework, [
      '{{reasons.critic}}',
      '{{critic.reason}}',
    ]),
  },
});

/** Use the first version of the workflow variables. */
export const secondOpinionV2: WorkflowDefinition = parseWorkflow({
  ...secondOpinionV1,
  version: 2,
  format: 2,
  blocks: {
    ...secondOpinionV1.blocks,
    challenge: withText(secondOpinionV1.blocks.challenge, [
      '{{results.decide}}',
      '{{decide.result}}',
    ]),
  },
});

/** Divides a goal into tasks; a person accepts them. */
const planning = (
  id: string,
  title: string,
  reads: boolean,
  {
    version,
    planner,
    item,
  }: { version: number; planner: string; item: string },
) =>
  parseWorkflow({
    id,
    version,
    format: 2,
    kind: 'planning',
    title,
    start: 'plan',
    blocks: {
      plan: {
        type: 'prompt',
        version: 2,
        title: `Divide the ${item}`,
        config: {
          text: `You are ${planner}: you understand what is needed and divide it into tasks for others. You do none of them yourself.

{{task.title}}

{{task.description}}

${
  reads
    ? `Read the code first, as far as it matters for the ${item}: how it is built, what is there already and what has to change. Then propose the tasks.`
    : 'Think about what has to come out of it, then propose the tasks.'
}`,
          session: 'fresh',
        },
        next: { next: 'planner' },
      },
      planner: {
        type: 'capy',
        version: 2,
        title: planner,
        config: {
          role: 'arbiter',
          result: { type: 'tasks' },
          ...(reads ? { reads_repository: true } : {}),
        },
        next: { done: 'approve' },
      },
      approve: {
        type: 'approve_tasks',
        version: 1,
        title: 'Approve tasks',
        config: { proposal: 'planner.result' },
        next: { accepted: 'done', changes: 'again' },
      },
      again: {
        type: 'prompt',
        version: 2,
        title: 'Divide it again',
        config: {
          text: `Your proposal was sent back with this comment:

{{approve.comment}}

Propose the tasks again, all of them and not only what changes.`,
          session: 'continue',
        },
        next: { next: 'planner' },
      },
      done: {
        type: 'end',
        version: 2,
        title: 'Divided',
        config: { status: 'done' },
        next: {},
      },
    },
    triggers: [],
  });
const FIRST = { version: 1, planner: 'CPM', item: 'need' };
export const planWithCodeV1 = planning(
  'plan_with_code',
  'Plan with code',
  true,
  FIRST,
);
export const planWithoutCodeV1 = planning(
  'plan_without_code',
  'Plan without code',
  false,
  FIRST,
);

/** As the first versions, with the new name of the role. */
const RENAMED = { version: 2, planner: 'Ranch Planner', item: 'need' };
export const planWithCodeV2 = planning(
  'plan_with_code',
  'Plan with code',
  true,
  RENAMED,
);
export const planWithoutCodeV2 = planning(
  'plan_without_code',
  'Plan without code',
  false,
  RENAMED,
);

/** New plans use the Goal terminology. */
const GOAL = { version: 3, planner: 'Ranch Planner', item: 'goal' };
export const planWithCode = planning(
  'plan_with_code',
  'Plan with code',
  true,
  GOAL,
);
export const planWithoutCode = planning(
  'plan_without_code',
  'Plan without code',
  false,
  GOAL,
);

/** The workflows that come with Capy, in their newest versions. */
export const WORKFLOWS: readonly WorkflowDefinition[] = [
  developmentV5,
  secondOpinionV2,
  reviewedTextV3,
  planWithCode,
  planWithoutCode,
];

type Published = Pick<Board, 'workflows'>;

/**
 * The current version of every workflow people can pick. Once somebody has
 * published a version of a workflow that comes with Capy, it is theirs: newer
 * versions from the code do not replace it.
 */
export function currentWorkflows({
  workflows: published = [],
}: Published): readonly WorkflowDefinition[] {
  const ours = new Set(WORKFLOWS.map(w => w.id));
  return [
    ...WORKFLOWS.map(w => published.find(p => p.id === w.id) ?? w),
    ...published.filter(p => !ours.has(p.id)),
  ];
}

/** The newest version of a workflow that comes with Capy. */
export const ourWorkflow = (id: string) => WORKFLOWS.find(w => w.id === id);

/**
 * A deleted workflow stays known, so tasks that were made with it can still
 * begin and be started again. Only new tasks cannot have it.
 */
export const isDeleted = (
  { deletedWorkflows = [] }: Pick<Board, 'deletedWorkflows'>,
  id: string,
) => deletedWorkflows.includes(id);

export const findWorkflow = (board: Published, id: string) =>
  currentWorkflows(board).find(w => w.id === id);

/** Tasks that name no workflow follow this one, so it cannot be deleted. */
export const DEFAULT_WORKFLOW = developmentV5.id;

/** What a new run starts with; development unless the task says otherwise. */
export const currentWorkflow = (
  board: Published,
  id?: string | null,
): WorkflowDefinition =>
  (id ? findWorkflow(board, id) : undefined) ??
  findWorkflow(board, DEFAULT_WORKFLOW)!;
