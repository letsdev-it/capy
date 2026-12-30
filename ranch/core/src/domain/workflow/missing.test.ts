import { z } from 'zod/v3';
import { acceptPlan, refreshReadiness } from '../board/commands';
import { registerBlock } from './blocks';
import { checkDraft, draftOf } from './drafts';
import { readWorkflow, type WorkflowDefinition } from './definition';
import { taskWorkflow, waitsAt, workflowView } from './position';
import { Sim } from './sim';
import { developmentV4, reviewedTextV3 } from './workflows';

/** The condition of the workflow comes from a plugin nobody has installed. */
const withPlugin = (type: string): WorkflowDefinition => {
  const w = JSON.parse(JSON.stringify(reviewedTextV3));
  w.blocks.rounds = {
    type,
    version: 3,
    title: 'Ask the oracle',
    config: { mood: 'good' },
    next: { heads: 'rework', tails: 'failed' },
  };
  return readWorkflow(w);
};
const install = (type: string) =>
  registerBlock({
    type,
    version: 3,
    title: 'Oracle',
    description: '',
    takes: () => 'result',
    look: { group: 'Test', icon: 'M0 0h1v1z', color: 'grey' },
    fields: [],
    config: z.object({ mood: z.string() }),
    outputs: () =>
      ['heads', 'tails'].map(id => ({
        id,
        label: id,
        gives: 'result' as const,
        required: true,
      })),
    choose: () => 'heads',
  });

describe('a block whose plugin is not installed', () => {
  it('stays on the drawing with its ways', () => {
    const view = workflowView(withPlugin('test_gone'));
    expect(view.blocks.find(b => b.id === 'rounds')).toMatchObject({
      title: 'Ask the oracle',
      typeTitle: 'Missing block',
      look: { color: 'grey' },
      missing: true,
      settings: [{ label: 'Block', value: 'test_gone, version 3' }],
    });
    expect(view.ways.filter(w => w.from === 'rounds')).toEqual([
      { from: 'rounds', output: 'heads', label: 'heads', to: 'rework' },
      { from: 'rounds', output: 'tails', label: 'tails', to: 'failed' },
    ]);
  });

  it('is the only problem of a draft', () => {
    const { problems, blocks } = checkDraft(
      'reviewed_text',
      draftOf(withPlugin('test_gone'))!,
      { current: reviewedTextV3, next: 4 },
    );
    expect(problems).toEqual([
      {
        block: 'rounds',
        message:
          'this block is missing (test_gone, version 3). Install its plugin again or put another block here',
      },
    ]);
    expect(blocks.rounds.outputs.map(o => o.id)).toEqual(['heads', 'tails']);

    // Nor is a trigger to blame for an event only the block knew.
    const code = JSON.parse(JSON.stringify(draftOf(developmentV4)));
    code.blocks.pull_request.type = 'test_gone';
    expect(
      checkDraft('x', code, { current: undefined, next: 1 }).problems.map(
        p => p.block,
      ),
    ).toEqual(['pull_request']);
  });

  it('takes no new tasks and starts none', () => {
    const w = withPlugin('test_gone');
    const s = new Sim({ t: [] }, reviewedTextV3, 'reviewed_text');
    const plan = acceptPlan(
      { ...s.board, workflows: [w] },
      {
        goal: { id: 'm', title: 'M', description: '' },
        tasks: [
          {
            id: 'u',
            title: 'U',
            description: '',
            repo: null,
            baseBranch: null,
            workflowId: 'reviewed_text',
          },
        ],
        dependencies: [],
      },
      { repoProblems: () => [] },
      { kind: 'human' },
    );
    expect(plan).toMatchObject({
      ok: false,
      rejections: [
        {
          code: 'missing_block',
          message: expect.stringContaining('“Ask the oracle”'),
        },
      ],
    });
  });

  it('lets a task that has not begun wait for a workflow without it', () => {
    const s = new Sim({ t: [] }, undefined, 'reviewed_text', {
      reviewed_text: 0,
    });
    expect(s.task.status).toBe('ready');
    s.board.limits = undefined;
    s.board.workflows = [withPlugin('test_gone')];
    s.command(refreshReadiness);
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'block',
      waitingOn: 'human:operator',
    });
    expect(s.board.runs ?? []).toEqual([]);
    const settled = refreshReadiness(s.board);
    expect(settled.ok && settled.changes.tasks).toEqual([]);

    // Somebody has put another block there.
    s.board.workflows = [reviewedTextV3];
    s.command(refreshReadiness);
    expect(s.step?.definition).toBe('write');
    expect(s.task.status).toBe('waiting');
  });

  it('stops a run in front of it until the plugin is back', () => {
    // It went while the run was going on.
    const w = withPlugin('test_back');
    const s = new Sim({ t: [] }, w, 'reviewed_text');
    const answer = (result: string, reason?: string) => {
      s.issue();
      s.report('succeeded', { answer: JSON.stringify({ result, reason }) });
    };
    answer('A text');
    answer('change', 'No.');
    expect(s.step).toBeUndefined();
    expect(s.task).toMatchObject({
      status: 'needs_human',
      statusReason: 'block',
    });
    expect(taskWorkflow(s.board, s.task)!.current).toBe('rounds');
    expect(waitsAt(s.board, 't')).toBe('Ask the oracle');
    const settled = refreshReadiness(s.board);
    expect(settled.ok && settled.changes.tasks).toEqual([]);

    install('test_back');
    s.command(refreshReadiness);
    expect(s.step?.definition).toBe('rework');
    expect(s.task.status).toBe('waiting');
  });
});
