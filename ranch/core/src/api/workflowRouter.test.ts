import express from 'express';
import type { Knex } from 'knex';
import request from 'supertest';
import { ForemanInbox } from '../application/foremanInbox';
import { Workflows } from '../application/workflows';
import {
  acceptPlan,
  currentWorkflow,
  developmentV1,
  developmentV3,
  developmentV5,
  draftOf,
  secondOpinionV2,
  type WorkflowDefinition,
  type WorkflowDraft,
} from '../domain';
import { readBoard } from '../store/read';
import { closeServers, memoryDatabase, serve } from '../testUtils';
import { createWorkflowRouter } from './workflowRouter';

const end = (title: string, status: string) => ({
  type: 'end',
  version: 2,
  title,
  config: { status },
  next: {},
});
/** A person says whether a text is fine. */
const approval: WorkflowDraft = {
  title: 'Approval',
  constants: {},
  start: 'ask',
  blocks: {
    ask: {
      type: 'human',
      version: 1,
      title: 'Is it fine?',
      config: {
        question: '{{task.description}}',
        answer: { type: 'boolean' },
        comment: 'none',
      },
      next: { yes: 'done', no: 'canceled' },
    },
    done: end('Done', 'done'),
    canceled: end('Canceled', 'canceled'),
  },
  triggers: [],
};

describe('createWorkflowRouter', () => {
  let db: Knex;
  let inbox: ForemanInbox;
  let app: Awaited<ReturnType<typeof serve>>;
  beforeEach(async () => {
    db = await memoryDatabase();
    inbox = new ForemanInbox(db);
    const router = createWorkflowRouter({
      workflows: new Workflows({ knex: db, inbox }),
      requireReader: async () => {},
      requireOperator: async req => {
        if (!req.headers.authorization)
          throw Object.assign(new Error('users only'), { name: 'NotAllowed' });
        return 'user:default/ada';
      },
      httpConnections: () => ['deploys'],
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    const host = express();
    host.use(router);
    host.use(
      (
        error: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        const codes: Record<string, number> = {
          InputError: 400,
          NotAllowed: 403,
          NotFoundError: 404,
          ConflictError: 409,
        };
        res.status(codes[error.name] ?? 500).json({ error: error.message });
      },
    );
    app = await serve(host);
  });
  afterEach(async () => {
    await closeServers();
    await db.destroy();
  });

  const get = (path: string) => request(app).get(path);
  const post = (path: string, body: object) =>
    request(app).post(path).set('authorization', 'ada').send(body);
  const save = (
    id: string,
    draft: object,
    revision: number,
    layout: object = {},
  ) => post(`/workflows/${id}/draft`, { draft, layout, revision });
  const make = async (draft = approval) => {
    await post('/workflows', { id: 'approval', title: 'Approval' }).expect(201);
    const { body } = await save('approval', draft, 1).expect(200);
    return body;
  };
  const add = (id: string, workflowId: string, repo: string | null = null) =>
    inbox.submit(board =>
      acceptPlan(
        board,
        {
          goal: { id: `goal-${id}`, title: 'n', description: '' },
          tasks: [
            {
              id,
              title: id,
              description: 'A text',
              repo,
              baseBranch: null,
              workflowId,
            },
          ],
          dependencies: [],
        },
        { repoProblems: () => [] },
        { kind: 'human' },
      ),
    );

  it('makes, publishes and runs a new workflow', async () => {
    const { revision, check } = await make();
    expect(check).toMatchObject({ problems: [], next: 1, changed: true });
    expect((await add('early', 'approval')).ok).toBe(false);

    const list = (await get('/workflows')).body;
    expect(list.workflows).toHaveLength(5);
    expect(list.drafts).toEqual([
      expect.objectContaining({
        id: 'approval',
        title: 'Approval',
        base: null,
        updatedBy: 'user:default/ada',
      }),
    ]);

    await post('/workflows/approval/publish', { revision }).expect(200, {
      version: 1,
      created: true,
    });
    const after = (await get('/workflows')).body;
    expect(after.drafts).toEqual([]);
    expect(after.workflows.at(-1)).toMatchObject({
      id: 'approval',
      version: 1,
      usesRepository: false,
    });

    expect((await add('t', 'approval')).ok).toBe(true);
    const board = await readBoard(db);
    expect(board.tasks[0]).toMatchObject({ status: 'needs_human' });
    expect(board.steps![0]).toMatchObject({ question: 'A text' });
    expect(board.runs![0].workflow).toMatchObject({
      id: 'approval',
      version: 1,
      format: 2,
    });
  });

  it('keeps a draft with whatever is wrong with it, and says where', async () => {
    const draft = JSON.parse(JSON.stringify(approval));
    draft.blocks.ask.config.question = '';
    delete draft.blocks.done;
    draft.blocks.canceled.title = ' ';
    draft.blocks.lonely = {
      type: 'http_request',
      version: 1,
      title: 'Call',
      config: { connection: '', method: 'GET', path: '/{{ask.nothing}}' },
      next: {},
    };
    const { revision, check } = await make(draft);
    expect(check.problems).toEqual(
      expect.arrayContaining([
        { block: 'ask', at: 'question', message: 'has to be filled in' },
        { block: 'canceled', at: 'title', message: 'has to be filled in' },
        { block: 'lonely', message: 'nothing leads here' },
        { block: 'lonely', at: 'connection', message: 'has to be filled in' },
      ]),
    );
    expect(check.blocks.ask.outputs.map((o: any) => o.id)).toEqual([
      'yes',
      'no',
    ]);
    const opened = (await get('/workflows/approval/draft')).body;
    expect(opened).toMatchObject({ draft, revision, base: null, check });
    const refused = await post('/workflows/approval/publish', { revision });
    expect(refused.status).toBe(400);
    expect(refused.body.rejections).toContainEqual({
      code: 'ask',
      message: 'has to be filled in',
    });
    expect(await db('board_workflows')).toEqual([]);
  });

  it('accepts a draft with nothing in it and blocks nobody knows', async () => {
    await post('/workflows', { id: 'approval', title: 'Approval' });
    const empty = (await get('/workflows/approval/draft')).body;
    expect(empty.check.problems).toEqual([
      { message: 'there are no blocks yet' },
    ]);
    const { body } = await save(
      'approval',
      {
        ...approval,
        start: null,
        blocks: {
          x: { type: 'gone', version: 7, title: 'X', config: {}, next: {} },
        },
      },
      1,
    );
    expect(body.check.problems).toEqual(
      expect.arrayContaining([
        { message: 'Start leads nowhere' },
        {
          block: 'x',
          message: expect.stringMatching(
            /^this block is missing \(gone, version 7\)/,
          ),
        },
      ]),
    );
  });

  it('shows ways that lead nowhere next to settings that are missing', async () => {
    const draft = JSON.parse(JSON.stringify(approval));
    draft.blocks.ask.next = { yes: 'call' };
    draft.blocks.call = {
      type: 'http_request',
      version: 1,
      title: 'Call',
      config: { connection: '', method: 'GET', path: '/' },
      next: { done: 'done' },
    };
    const { check } = await make(draft);
    expect(check.problems).toEqual(
      expect.arrayContaining([
        { block: 'ask', at: 'no', message: 'leads nowhere' },
        { block: 'call', at: 'connection', message: 'has to be filled in' },
      ]),
    );
  });

  it('publishes a new version of a workflow that comes with Capy', async () => {
    // Started before, so it goes on with the version it has.
    await add('old', 'second_opinion');
    const opened = (await get('/workflows/second_opinion/draft')).body;
    expect(opened).toMatchObject({
      base: 2,
      revision: 0,
      draft: draftOf(secondOpinionV2),
      check: { problems: [], next: 3, changed: false },
    });
    const draft = { ...opened.draft, title: 'Another opinion' };
    const saved = (await save('second_opinion', draft, 0)).body;
    expect(saved).toMatchObject({ revision: 1, check: { changed: true } });
    await post('/workflows/second_opinion/publish', { revision: 1 }).expect({
      version: 3,
      created: true,
    });
    await add('new', 'second_opinion');
    const { runs } = await readBoard(db);
    expect(runs!.map(r => [r.taskId, r.workflow.version])).toEqual([
      ['new', 3],
      ['old', 2],
    ]);
    const again = (await get('/workflows/second_opinion/draft')).body;
    expect(again).toMatchObject({ base: 3, check: { next: 4 } });
  });

  it('moves blocks without a new version', async () => {
    const { draft } = (await get('/workflows/development/draft')).body;
    const layout = { developer: { x: 10, y: 20 }, gone: { x: 0, y: 0 } };
    await save('development', draft, 0, layout);
    await post('/workflows/development/publish', { revision: 1 }).expect({
      version: 5,
      created: false,
    });
    const { workflows } = (await get('/workflows')).body;
    expect(workflows[0]).toMatchObject({
      id: 'development',
      version: 5,
      layout: { developer: { x: 10, y: 20 } },
    });
    expect(workflows[0].layout.gone).toBeUndefined();
    // It is still the version that came with Capy, and runs can use it.
    expect((await readBoard(db)).workflows).toEqual([]);
    expect((await add('t', 'development', 'acme/api')).ok).toBe(true);
    expect((await readBoard(db)).runs![0].workflow).toEqual(developmentV5);
  });

  describe('earlier versions', () => {
    const versions = async (id: string) =>
      (await get(`/workflows/${id}/versions`).expect(200)).body.versions;
    const numbers = async (id: string) =>
      (await versions(id)).map(
        (v: any) => `${v.version}${v.current ? ' current' : ''}`,
      );
    /** As if tasks had used it before. */
    const used = ({ id, version, ...rest }: WorkflowDefinition) =>
      db('board_workflows').insert({
        id,
        version,
        definition: JSON.stringify({ id, version, ...rest }),
        created_at: new Date(),
      });

    it('can be looked at, also one nobody has used yet', async () => {
      await used(developmentV3);
      await used(developmentV1);
      const [four, three, one] = await versions('development');
      expect(four).toMatchObject({
        version: 5,
        current: true,
        createdAt: null,
        publishedBy: null,
        openRuns: 0,
        canClone: true,
        problems: [],
      });
      expect(three).toMatchObject({ version: 3, current: false });
      expect(three.view.blocks).toHaveLength(11);
      expect(one).toMatchObject({ version: 1, canClone: false, problems: [] });
      await get('/workflows/nothing/versions').expect(404);
    });

    it('can begin a new draft, which becomes the next version', async () => {
      await used(developmentV3);
      const { draft } = (await get('/workflows/development/draft')).body;
      await save('development', { ...draft, title: 'Mine' }, 0);
      const clone = (version: number, revision: number) =>
        post('/workflows/development/clone', { version, revision });
      await clone(3, 0).expect(409);
      await clone(9, 1).expect(404);
      await clone(3, 1).expect(200);
      const opened = (await get('/workflows/development/draft')).body;
      expect(opened).toMatchObject({
        base: 5,
        revision: 2,
        draft: { title: 'Development' },
        check: { problems: [], current: 5, next: 6, changed: true },
      });
      expect(opened.draft.blocks).toEqual(developmentV3.blocks);
      await post('/workflows/development/publish', { revision: 2 }).expect({
        version: 6,
        created: true,
      });
      expect(await numbers('development')).toEqual(['6 current', '5', '3']);
    });

    it('can be current again, until something new is published', async () => {
      await used(developmentV3);
      const current = (version: number) =>
        post('/workflows/development/current', { version });
      await current(3).expect(200);
      expect(await numbers('development')).toEqual(['5', '3 current']);
      expect((await add('t', 'development', 'acme/api')).ok).toBe(true);
      const { runs } = await readBoard(db);
      expect(runs![0].workflow).toEqual(developmentV3);
      expect((await versions('development'))[1].openRuns).toBe(1);

      // The number of the version nobody uses is not given away.
      const { draft, check } = (await get('/workflows/development/draft')).body;
      expect(check).toMatchObject({ current: 3, next: 6 });
      await save('development', { ...draft, title: 'Mine' }, 0);
      await post('/workflows/development/publish', { revision: 1 }).expect(200);
      expect(await numbers('development')).toEqual(['6 current', '5', '3']);
      await current(5).expect(200);
      expect(await numbers('development')).toEqual(['6', '5 current', '3']);
      await current(6).expect(200);
      const place = await db('board_workflow_places').first();
      expect(place.current_version).toBeNull();
    });

    it('cannot be current when its blocks are not supported, and breaks nothing', async () => {
      const old = JSON.parse(JSON.stringify(developmentV3));
      old.blocks.fix.config.order = 'dance';
      old.blocks.done.version = 99;
      await used({ ...old, version: 2 });
      const [, two] = await versions('development');
      expect(two.view.blocks.filter((b: any) => b.missing)).toHaveLength(1);
      expect(two.problems).toEqual([
        { block: 'fix', at: 'order', message: expect.any(String) },
        {
          block: 'done',
          message: expect.stringMatching(
            /^this block is missing \(end, version 99\)/,
          ),
        },
      ]);
      const { body } = await post('/workflows/development/current', {
        version: 2,
      }).expect(400);
      expect(body.rejections).toHaveLength(2);
      expect(await numbers('development')).toEqual(['5 current', '2']);

      // The editor shows the same to whoever wants to repair it.
      await post('/workflows/development/clone', {
        version: 2,
        revision: 0,
      }).expect(200);
      const { check } = (await get('/workflows/development/draft')).body;
      expect(check.problems).toEqual(expect.arrayContaining(two.problems));
      expect((await add('t', 'development', 'acme/api')).ok).toBe(true);
    });
  });

  it('refuses a version that would need a repository tasks do not have', async () => {
    const { draft } = (await get('/workflows/second_opinion/draft')).body;
    const { draft: code } = (await get('/workflows/development/draft')).body;
    const { body } = await save(
      'second_opinion',
      { ...code, title: draft.title },
      0,
    );
    expect(body.check.problems).toEqual([
      { message: expect.stringContaining('have no repository') },
    ]);
  });

  it('does not overwrite what somebody else did', async () => {
    await make();
    await save('approval', approval, 1).expect(409);
    await post('/workflows/approval/publish', { revision: 1 }).expect(409);
    await post('/workflows/approval/discard', { revision: 1 }).expect(409);
    await post('/workflows', { id: 'approval', title: 'x' }).expect(409);
    await post('/workflows', { id: 'development', title: 'x' }).expect(409);
    await post('/workflows/approval/discard', { revision: 2 }).expect(200);
    expect((await get('/workflows/approval/draft')).status).toBe(404);
  });

  it('sorts workflows into folders', async () => {
    const folder = async (name: string, parent: string | null) =>
      (await post('/workflow-folders', { name, parent })).body.id as string;
    const analyses = await folder('Analyses', null);
    const reports = await folder('Reports', analyses);
    await post('/workflows', {
      id: 'approval',
      title: 'Approval',
      folder: reports,
    }).expect(201);
    await post('/workflows/second_opinion/move', { folder: reports }).expect(
      200,
    );
    let list = (await get('/workflows')).body;
    expect(list.folders).toEqual([
      { id: analyses, name: 'Analyses', parent: null },
      { id: reports, name: 'Reports', parent: analyses },
    ]);
    expect(list.drafts[0].folder).toBe(reports);
    const folderOf = (id: string) =>
      list.workflows.find((w: any) => w.id === id).folder;
    expect(folderOf('second_opinion')).toBe(reports);
    expect(folderOf('development')).toBeNull();

    // Never into itself, however far down.
    await post(`/workflow-folders/${analyses}`, {
      name: 'Analyses',
      parent: reports,
    }).expect(400);
    await post(`/workflow-folders/${reports}`, {
      name: 'Raporty',
      parent: null,
    }).expect(200);
    await post('/workflows/development/move', { folder: 'gone' }).expect(404);

    // Nothing in a folder is lost with it.
    await post(`/workflow-folders/${reports}`, {
      name: 'Raporty',
      parent: analyses,
    });
    await post(`/workflow-folders/${reports}/delete`, {}).expect(200);
    list = (await get('/workflows')).body;
    expect(list.folders).toHaveLength(1);
    expect(folderOf('second_opinion')).toBe(analyses);
    expect(list.drafts[0].folder).toBe(analyses);
  });

  it('deletes a workflow without taking it from its tasks', async () => {
    await inbox.submit(board =>
      acceptPlan(
        board,
        {
          goal: { id: 'n', title: 'n', description: '' },
          tasks: ['now', 'later'].map(id => ({
            id,
            title: id,
            description: '',
            repo: null,
            baseBranch: null,
            workflowId: 'second_opinion',
          })),
          dependencies: [
            {
              dependent: { kind: 'task', id: 'later' },
              prerequisite: { kind: 'task', id: 'now' },
            },
          ],
        },
        { repoProblems: () => [] },
        { kind: 'human' },
      ),
    );
    const found = (await get('/workflows')).body.workflows.find(
      (w: any) => w.id === 'second_opinion',
    );
    expect(found).toMatchObject({ openTasks: 2, canDelete: true });
    await post('/workflows/second_opinion/delete', {}).expect(200);

    const list = (await get('/workflows')).body;
    expect(list.workflows.map((w: any) => w.id)).toEqual([
      'development',
      'reviewed_text',
      'plan_with_code',
      'plan_without_code',
    ]);
    expect(list.deleted).toEqual([
      { id: 'second_opinion', title: 'Second opinion', version: 2 },
    ]);
    expect((await add('new', 'second_opinion')).ok).toBe(false);
    const board = await readBoard(db);
    expect(board.runs![0].workflow.id).toBe('second_opinion');
    // One that has not begun will not become a task of another workflow.
    expect(currentWorkflow(board, 'second_opinion').id).toBe('second_opinion');

    await post('/workflows/second_opinion/restore', {}).expect(200);
    expect((await get('/workflows')).body.deleted).toEqual([]);
    expect((await add('new', 'second_opinion')).ok).toBe(true);
  });

  it('keeps the workflow others fall back to, and forgets mere drafts', async () => {
    await post('/workflows/development/delete', {}).expect(400);
    await post('/workflows/nobody/delete', {}).expect(404);
    await make();
    await post('/workflows/approval/delete', {}).expect(200);
    const { drafts, deleted } = (await get('/workflows')).body;
    expect([drafts, deleted]).toEqual([[], []]);
    // So its name is free again.
    await post('/workflows', { id: 'approval', title: 'x' }).expect(201);
  });

  it('lets only operators change anything', async () => {
    for (const path of [
      '/workflows',
      ...['draft', 'discard', 'publish', 'move', 'delete', 'restore'].map(
        p => `/workflows/a/${p}`,
      ),
      '/workflow-folders',
      '/workflow-folders/a',
      '/workflow-folders/a/delete',
    ]) {
      await request(app).post(path).send({}).expect(403);
    }
    await save('approval', { ...approval, more: 1 }, 0).expect(400);
    expect((await save('Not An Id', approval, 0)).status).toBe(400);
  });

  it('names events and blocks as people do', async () => {
    const { draft } = (await get('/workflows/development/draft')).body;
    const { body } = await save(
      'development',
      { ...draft, triggers: draft.triggers.slice(1) },
      0,
    );
    expect(body.check.problems).toEqual([
      { message: 'nothing responds to “Pull request merged”' },
    ]);
  });

  it('lists the blocks with their forms', async () => {
    const { blocks } = (await get('/workflows/blocks')).body;
    // Groups stand together, those that come with Capy first.
    const groups = blocks.map((b: any) => b.look.group);
    expect([...new Set(groups)]).toEqual([
      'Capies',
      'Repository',
      'People',
      'Flow',
      'Actions',
    ]);
    const http = blocks.find((b: any) => b.type === 'http_request');
    expect(http).toMatchObject({
      guarded: true,
      ends: false,
      offers: [{ title: 'HTTP request', takes: 'result' }],
    });
    expect(http.fields[0]).toMatchObject({
      kind: 'choice',
      key: 'connection',
      options: [{ value: 'deploys', label: 'deploys' }],
    });
  });
});
