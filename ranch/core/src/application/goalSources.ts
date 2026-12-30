import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  acceptPlan,
  type Board,
  findWorkflow,
  type PlanEnvironment,
  sourceReports,
  usesRepository,
} from '../domain';
import type { SourceItem, SourceRuntime } from '@letsdev-it/capy-core';
import {
  addLink,
  changeLink,
  markSent,
  type GoalLink,
  readLinks,
  sentReports,
} from '../store/goalSources';
import { addNotice } from '../store/notices';
import { readBoard } from '../store/read';
import type { ForemanInbox } from './foremanInbox';

/** Another board is asked at most this often. */
export const SOURCE_POLL_MS = 60_000;
/** So that a label put on a whole list does not start everything at once. */
const MAX_AT_ONCE = 5;

const digest = ({ title, description }: SourceItem) =>
  createHash('sha256')
    .update(`${title.trim()}\n${description.replace(/\r\n/g, '\n').trim()}`)
    .digest('hex');
const isOpen = (board: Board, goalId: string) =>
  ['planned', 'in_progress'].includes(
    board.goals.find(n => n.id === goalId)?.status ?? '',
  );
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Goals from other boards. An item that is handed to Capy there
 * becomes a goal here, once, and a Planning workflow divides it. What comes of
 * it is told there. The text of an item is never changed, and a change of it
 * never changes the goal by itself: a person is told and decides.
 */
export class GoalSources {
  private readonly failing = new Map<string, string>();
  private last = 0;

  constructor(
    private readonly options: {
      knex: Knex;
      inbox: ForemanInbox;
      sources: () => readonly SourceRuntime[];
      environment: () => Promise<PlanEnvironment>;
      linkTo: (kind: 'goal' | 'task', id: string) => string | undefined;
      /** Sends on what has begun. */
      moved: () => Promise<void>;
      warn: (message: string) => void;
    },
  ) {}

  async poll(now: Date = new Date()): Promise<void> {
    if (now.getTime() - this.last < SOURCE_POLL_MS) return;
    this.last = now.getTime();
    for (const runtime of this.options.sources()) {
      try {
        await this.take(runtime, now);
        await this.follow(runtime, now);
        this.failing.delete(runtime.id);
      } catch (error) {
        this.fail(runtime.id, `${runtime.name}: ${messageOf(error)}`);
      }
    }
  }

  /** Says a problem once, until it is another one. */
  private fail(id: string, message: string) {
    if (this.failing.get(id) !== message)
      this.options.warn(`Source of goals ${message}`);
    this.failing.set(id, message);
  }

  private async take(runtime: SourceRuntime, now: Date) {
    const { knex, inbox, environment, moved } = this.options;
    const known = new Set(
      (await readLinks(knex))
        .filter(l => l.provider === runtime.provider)
        .map(l => l.ref),
    );
    const items = (await runtime.source.wanted()).filter(
      i => !known.has(i.ref),
    );
    if (!items.length) return;
    const env = await environment();
    for (const item of items.slice(0, MAX_AT_ONCE)) {
      const [goalId, taskId] = [randomUUID(), randomUUID()];
      const repo = item.repo ?? runtime.repo;
      // The branch of the settings says nothing about another repository.
      const branch = repo && repo === runtime.repo ? runtime.baseBranch : null;
      const result = await inbox.submit(
        board => {
          const workflow = findWorkflow(board, runtime.workflow);
          const reads = !!workflow && usesRepository(workflow);
          return acceptPlan(
            board,
            {
              goal: {
                id: goalId,
                title: item.title,
                description: item.description,
              },
              divide: true,
              tasks: [
                {
                  id: taskId,
                  title: `Plan: ${item.title}`,
                  description: [
                    item.description,
                    `(From ${item.key}: ${item.url}${
                      repo ? `; repository ${repo}` : ''
                    }${branch ? `, branch ${branch}` : ''})`,
                  ]
                    .filter(Boolean)
                    .join('\n\n'),
                  repo: reads ? repo : null,
                  baseBranch: branch,
                  workflowId: runtime.workflow,
                },
              ],
              dependencies: [],
            },
            env,
            { kind: 'system', id: runtime.provider },
          );
        },
        trx =>
          addLink(
            trx,
            {
              goalId,
              sourceId: runtime.id,
              provider: runtime.provider,
              ref: item.ref,
              key: item.key,
              url: item.url,
              taskId,
              content: digest(item),
              gone: false,
              moved: null,
            },
            now,
          ),
      );
      if (!result.ok) {
        // Said where the person is who can change it, and once per reason.
        const why = result.rejections.map(r => r.message).join('; ');
        if (this.failing.get(item.ref) === why) continue;
        await runtime.source.comment(
          item.ref,
          `Capy cannot take this: ${why}.`,
          `refused:${item.ref}:${why}`,
        );
        this.failing.set(item.ref, why);
      }
    }
    await moved();
  }

  /** Tells the board what came of its items, and people what changed there. */
  private async follow(runtime: SourceRuntime, now: Date) {
    const { knex, linkTo } = this.options;
    const [board, links, sent] = await Promise.all([
      readBoard(knex),
      readLinks(knex),
      sentReports(knex),
    ]);
    const mine = links
      .filter(l => l.sourceId === runtime.id)
      .map(link => {
        const { reports, stage } = sourceReports(board, link, linkTo);
        return {
          link,
          stage,
          reports: reports.filter(r => !sent.has(`${link.goalId}/${r.key}`)),
        };
      })
      .filter(
        ({ link, stage, reports }) =>
          reports.length ||
          isOpen(board, link.goalId) ||
          (stage && stage !== link.moved),
      );
    if (!mine.length) return;
    const items = await runtime.source.read(mine.map(m => m.link.ref));
    let failed: unknown;
    for (const { link, stage, reports } of mine) {
      const item = items.get(link.ref) ?? null;
      try {
        if (isOpen(board, link.goalId)) await this.compare(link, item, now);
        if (!item) continue;
        for (const { key, text } of reports) {
          await runtime.source.comment(link.ref, text, `${link.goalId}:${key}`);
          await markSent(knex, link.goalId, key, now);
        }
        if (stage && stage !== link.moved) {
          // Only forward: what a person has set there stays.
          const behind =
            item.stage === 'open' ||
            (stage === 'done' && item.stage === 'started');
          if (behind) await runtime.source.move(link.ref, stage);
          await changeLink(knex, link.goalId, { moved: stage });
        }
      } catch (error) {
        // The others go on; this one is tried again the next time.
        failed ??= error;
      }
    }
    if (failed) throw failed;
  }

  private async compare(link: GoalLink, item: SourceItem | null, now: Date) {
    const { knex } = this.options;
    const gone =
      !item ||
      !item.wanted ||
      item.stage === 'done' ||
      item.stage === 'canceled';
    const content = item ? digest(item) : link.content;
    if (gone === link.gone && content === link.content) return;
    const say = (reason: string, detail: string) =>
      knex.transaction(async trx => {
        await changeLink(trx, link.goalId, { gone, content });
        await addNotice(
          trx,
          { taskId: link.taskId, category: 'problem', reason, detail },
          now,
        );
      });
    if (gone && !link.gone) {
      await say(
        'source_gone',
        `${link.key} was closed or taken back, and Capy still works on it. Cancel the goal if it is not wanted any more.`,
      );
    } else if (content !== link.content) {
      await say(
        'source_changed',
        `${
          link.key
        } was changed after Capy had taken it. The tasks here stay as they are. It says now:\n${
          item!.title
        }\n\n${item!.description}`.trim(),
      );
    } else await changeLink(knex, link.goalId, { gone, content });
  }
}

export { readLinks as readGoalLinks } from '../store/goalSources';
