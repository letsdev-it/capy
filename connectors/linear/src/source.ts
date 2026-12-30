import { createHash } from 'node:crypto';
import { z } from 'zod/v3';
import {
  githubRepo,
  type GoalSource,
  type SourceItem,
} from '@letsdev-it/capy-node';
import { type LinearConnection, LinearError } from './linear';

/*
 * Issues of Linear as goals of Capy. Facts it relies on, all used with
 * the live API by the first adapter:
 * - A workflow state has a `type` (triage, backlog, unstarted, started,
 *   completed, canceled, duplicate). Reading goes by types only, so renamed
 *   statuses keep working. A team may have several of a type, e.g. “Blocked”
 *   before “In Progress”, so the one to move to goes by its name.
 * - Linear takes an id for a new comment, but only a v4 UUID. An id made of a
 *   key lets a lost answer be repeated without a second comment.
 * - There is no conditional update, so what a person does between a reading
 *   and a write cannot be seen. Stages therefore only go forward.
 */

const PAGE_SIZE = 50;
const MAX_PAGES = 20;

const FIELDS = `
  id identifier title description url
  team { key }
  state { type }
  labels(first: 50) { nodes { name } }
`;
const ISSUES = `
  query CapyIssues($after: String, $filter: IssueFilter) {
    issues(first: ${PAGE_SIZE}, after: $after, filter: $filter) {
      nodes { ${FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
`;
const STATES = `
  query CapyStates($key: String!) {
    workflowStates(first: 250, filter: { team: { key: { eq: $key } } }) {
      nodes { id name type position }
    }
  }
`;
const UPDATE = `
  mutation CapyStage($id: String!, $stateId: String!) {
    issueUpdate(id: $id, input: { stateId: $stateId }) { success }
  }
`;
const COMMENT = `
  mutation CapyComment($input: CommentCreateInput!) {
    commentCreate(input: $input) { success }
  }
`;
const COMMENT_EXISTS = `
  query CapyCommentExists($id: String!) { comment(id: $id) { id } }
`;

const issueSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string(),
  description: z.string().nullable().optional(),
  url: z.string(),
  team: z.object({ key: z.string() }),
  state: z.object({ type: z.string() }),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
});
type Issue = z.infer<typeof issueSchema>;
const issuesSchema = z.object({
  issues: z.object({
    nodes: z.array(issueSchema),
    pageInfo: z.object({
      hasNextPage: z.boolean(),
      endCursor: z.string().nullable().optional(),
    }),
  }),
});
const statesSchema = z.object({
  workflowStates: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.string(),
        position: z.number(),
      }),
    ),
  }),
});
const success = z.object({ success: z.boolean() });

const NAMESPACE = '6f0c2d1e-8b3a-4c57-9e41-2a7d5b9c0f13';

/** The same key gives the same id, in the form of a v4 UUID. */
export function commentId(key: string) {
  const b = Buffer.from(
    createHash('sha1')
      .update(Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex'))
      .update(key)
      .digest()
      .subarray(0, 16),
  );
  b[6] = (b[6] % 16) + 0x40;
  b[8] = (b[8] % 64) + 0x80;
  return b
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const lower = (text: string) => text.toLowerCase();

const STAGES: Record<string, SourceItem['stage']> = {
  started: 'started',
  completed: 'done',
  canceled: 'canceled',
  duplicate: 'canceled',
};
const TYPE_OF = { started: 'started', done: 'completed' } as const;
/** The names Linear gives them in a new team. */
const USUAL = { started: 'In Progress', done: 'Done' } as const;

export class LinearSource implements GoalSource {
  constructor(
    private readonly connection: Pick<LinearConnection, 'graphql'>,
    private readonly options: {
      teams: string[];
      label: string;
      /** Names of the statuses to set; the usual ones when not given. */
      statuses?: { started?: string; done?: string };
    },
  ) {}

  async wanted() {
    const found: SourceItem[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { nodes, pageInfo } = await this.issues(
        {
          team: { key: { in: this.options.teams } },
          labels: { some: { name: { eqIgnoreCase: this.options.label } } },
          state: { type: { nin: ['completed', 'canceled', 'duplicate'] } },
        },
        after,
      );
      found.push(...nodes.map(n => this.toItem(n)));
      if (!pageInfo.hasNextPage) return found.filter(i => i.wanted);
      if (!pageInfo.endCursor)
        throw new LinearError('Linear paginated without a cursor', 'response');
      after = pageInfo.endCursor;
    }
    throw new LinearError(
      `More than ${MAX_PAGES * PAGE_SIZE} issues have the label ${
        this.options.label
      }`,
      'response',
    );
  }

  async read(refs: string[]) {
    const items = new Map<string, SourceItem | null>(refs.map(r => [r, null]));
    for (let i = 0; i < refs.length; i += PAGE_SIZE) {
      const { nodes } = await this.issues({
        id: { in: refs.slice(i, i + PAGE_SIZE) },
      });
      for (const node of nodes)
        if (items.has(node.id)) items.set(node.id, this.toItem(node));
    }
    return items;
  }

  async comment(ref: string, text: string, key: string) {
    const id = commentId(key);
    try {
      const { commentCreate } = await this.connection.graphql(
        COMMENT,
        {
          input: { id, issueId: ref, body: text, doNotSubscribeToIssue: true },
        },
        z.object({ commentCreate: success }),
      );
      if (!commentCreate.success)
        throw new LinearError('Linear did not take the comment', 'request');
    } catch (error) {
      // An error of GraphQL may mean that the comment is there already.
      if (!(error instanceof LinearError) || error.category !== 'response')
        throw error;
      try {
        await this.connection.graphql(
          COMMENT_EXISTS,
          { id },
          z.object({ comment: z.object({ id: z.string() }) }),
        );
      } catch {
        throw error;
      }
    }
  }

  async move(ref: string, to: 'started' | 'done') {
    const { nodes } = await this.issues({ id: { in: [ref] } });
    const issue = nodes.find(n => n.id === ref);
    if (!issue)
      throw new LinearError(`Linear issue ${ref} is not visible`, 'response');
    const { workflowStates } = await this.connection.graphql(
      STATES,
      { key: issue.team.key },
      statesSchema,
    );
    const states = workflowStates.nodes
      .filter(s => s.type === TYPE_OF[to])
      .sort((a, b) => a.position - b.position);
    const wanted = this.options.statuses?.[to];
    const state =
      states.find(s => lower(s.name) === lower(wanted ?? USUAL[to])) ??
      // One status leaves no choice; of several none is picked by guess.
      (!wanted && states.length === 1 ? states[0] : undefined);
    if (!state)
      throw new LinearError(
        `Team ${issue.team.key} has no ${TYPE_OF[to]} status “${
          wanted ?? USUAL[to]
        }”; name the right one in the settings of the source`,
        'response',
      );
    const { issueUpdate } = await this.connection.graphql(
      UPDATE,
      { id: ref, stateId: state.id },
      z.object({ issueUpdate: success }),
    );
    if (!issueUpdate.success)
      throw new LinearError('Linear did not change the status', 'response');
  }

  private async issues(filter: object, after: string | null = null) {
    const data = await this.connection.graphql(
      ISSUES,
      { filter, after },
      issuesSchema,
    );
    return data.issues;
  }

  private toItem(issue: Issue): SourceItem {
    const labels = issue.labels.nodes.map(l => l.name);
    // A label may name the repository, e.g. of the group `Repository`.
    const repos = labels.flatMap(l => (l.includes('/') && githubRepo(l)) || []);
    return {
      ref: issue.id,
      key: issue.identifier,
      url: issue.url,
      title: issue.title,
      description: issue.description ?? '',
      repo: repos.length === 1 ? repos[0] : null,
      stage: STAGES[issue.state.type] ?? 'open',
      wanted:
        labels.some(l => lower(l) === lower(this.options.label)) &&
        this.options.teams.some(t => lower(t) === lower(issue.team.key)),
    };
  }
}
