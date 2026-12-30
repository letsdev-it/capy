import { Workflows } from '../application/workflows';
import {
  acceptPlan,
  draftOf,
  type WorkflowDraft,
  workflowView,
} from '../domain';
import { checkDraft } from '../domain/workflow/drafts';
import { secondOpinionV2 } from '../domain/workflow/workflows';
import { sha, World } from './world';

jest.setTimeout(30_000);

/** A workflow without a pull request whose Capies read the code. */
const reading = (...blocks: string[]): WorkflowDraft => {
  const draft: WorkflowDraft = JSON.parse(
    JSON.stringify(draftOf(secondOpinionV2)),
  );
  for (const id of blocks) draft.blocks[id].config.reads_repository = true;
  return { ...draft, title: 'Questions about code' };
};

describe('Capies that only read a repository', () => {
  let w: World;
  const create = async (...blocks: string[]) => {
    w = await World.create();
    const workflows = new Workflows({ knex: w.db, inbox: w.inbox });
    const id = 'questions';
    await workflows.create(id, reading(...blocks), null, 'anna');
    const { check } = await workflows.open(id);
    expect(check.problems).toEqual([]);
    await workflows.publish(id, 1, 'anna');
    return id;
  };
  afterEach(() => w?.close());

  const hosted = async (role: string) =>
    (await w.runner.desired('host')).herds
      .flatMap(h => h.capies)
      .find(c => c.task?.role === role)!;
  const token = ({
    assignmentId,
    capyId,
    executionId,
  }: Awaited<ReturnType<typeof hosted>>) =>
    w.runner.mayIssueToken('host', {
      assignmentId,
      capyId,
      executionId: executionId!,
    });
  const answer = async (result: unknown) => {
    w.end('one', 'succeeded', { summary: JSON.stringify({ result }) });
    await w.sync();
  };

  it('get a checkout of one commit and a token that can only read', async () => {
    const id = await create('decide', 'object');
    await w.plan({ one: [] }, id);
    await w.sync();

    const dev = await hosted('developer');
    expect(dev.task).toMatchObject({
      repo: expect.any(String),
      revision: sha('0'),
      access: 'read',
    });
    expect(dev.task!.dev).toBeUndefined();
    expect(dev.task!.prompt).toContain(
      `checkout of the repository at commit ${sha('0')} of main`,
    );
    // Whatever the role is, the token is a reader's.
    expect(await token(dev)).toMatchObject({
      ok: true,
      role: 'reviewer',
      readOnly: true,
    });

    // The branch goes on; the run does not.
    w.heads.set('main', sha('1'));
    await answer(true);
    const rev = await hosted('reviewer');
    expect(rev.task!.revision).toBe(sha('0'));
    expect(await token(rev)).toMatchObject({ readOnly: true });
    await answer('It is too slow.');
    expect(await w.task('one')).toMatchObject({ status: 'done' });
    expect((await w.task('one')).pr).toBeUndefined();

    // Another run looks at what there is then.
    await w.restartTask('one');
    await w.sync();
    expect(w.work('one').revision).toBe(sha('1'));
  });

  it('give the others neither a checkout nor a token', async () => {
    const id = await create('object');
    await w.plan({ one: [] }, id);
    await w.sync();
    const dev = await hosted('developer');
    expect(dev.task!.repo).toBeUndefined();
    expect(dev.task!.revision).toBeUndefined();
    expect(dev.task!.prompt).toContain('there is no repository');
    expect(await token(dev)).toEqual({
      ok: false,
      reason: 'The step may not use the repository',
    });
    await answer(true);
    expect(await token(await hosted('reviewer'))).toMatchObject({
      readOnly: true,
    });
  });

  it('wait, with the reason, until the commit is known', async () => {
    const id = await create('decide', 'object');
    w.heads.clear();
    await w.plan({ one: [] }, id);
    await w.sync();
    expect(w.now()).toEqual([]);
    expect(await w.task('one')).toMatchObject({
      status: 'waiting',
      statusReason: 'repository',
    });
    expect((await w.open('one'))!.waiting).toEqual({
      kind: 'repository',
      problem: expect.stringContaining('has no branch main'),
    });

    w.gitDown = true;
    await w.sync();
    expect((await w.open('one'))!.waiting).toMatchObject({
      problem: 'HTTP 503',
    });

    w.gitDown = false;
    w.heads.set('main', sha('2'));
    await w.sync();
    expect(w.work('one').revision).toBe(sha('2'));
    expect((await w.task('one')).status).toBe('in_progress');
  });

  it('cannot start without a repository', async () => {
    const id = await create('object');
    const without = w.inbox.submit(b =>
      acceptPlan(
        b,
        {
          goal: { id: 'n', title: 'N', description: '' },
          tasks: [
            {
              id: 't',
              title: 'T',
              description: '',
              repo: null,
              workflowId: id,
            },
          ],
          dependencies: [],
        } as any,
        { repoProblems: () => [] },
        { kind: 'human', id: 'anna' },
      ),
    );
    expect(await without).toMatchObject({
      ok: false,
      rejections: [{ code: 'missing_repo' }],
    });
    const { workflows } = await w.board();
    expect(workflowView(workflows!.at(-1)!).usesRepository).toBe(true);
  });

  it('of one role read it in all blocks or in none', () => {
    const draft = reading('decide');
    draft.blocks.object.config.role = 'developer';
    const { problems } = checkDraft('q', draft, {
      current: undefined,
      next: 1,
    });
    expect(problems).toEqual([
      {
        block: 'object',
        at: 'reads_repository',
        message: expect.stringContaining('“Decide” has the same role'),
      },
    ]);
  });
});
