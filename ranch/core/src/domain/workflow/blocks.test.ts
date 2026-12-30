import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod/v3';
import { type BlockField, type BlockType, SAID } from './blocks/base';
import { blockType, blockTypes, registerBlock } from './blocks';
import { type WorkflowDefinition, workflowProblems } from './definition';
import { taskWorkflow, workflowView } from './position';
import { A, Sim } from './sim';
import { checkDraft, draftOf } from './drafts';
import {
  developmentV3,
  developmentV4,
  reviewedTextV3,
  WORKFLOWS,
} from './workflows';

const copy = (w: WorkflowDefinition): WorkflowDefinition =>
  JSON.parse(JSON.stringify(w));

/** A block nothing in the code knows about. */
const coin: BlockType<{ side: 'heads' | 'tails' }> = {
  type: 'test_coin',
  version: 1,
  title: 'Coin',
  description: 'Always falls on the same side.',
  takes: () => 'result',
  look: { group: 'Luck', icon: 'M0 0h24v24H0z', color: 'grey' },
  fields: [],
  config: z.object({ side: z.enum(['heads', 'tails']) }).strict(),
  outputs: () =>
    ['heads', 'tails'].map(id => ({
      id,
      label: id,
      gives: 'result' as const,
      required: true,
    })),
  choose: ({ side }) => side,
};
registerBlock(coin);

const withCoin = (side: string) => {
  const w = copy(reviewedTextV3);
  w.blocks.rounds = {
    type: 'test_coin',
    version: 1,
    title: 'Coin',
    config: { side },
    next: { heads: 'rework', tails: 'failed' },
  };
  return w;
};

describe('blocks are on their own', () => {
  it('runs, checks and draws a block that only registers itself', () => {
    expect(workflowProblems(withCoin('heads'))).toEqual([]);
    expect(workflowProblems(withCoin('edge'))[0]).toMatch('rounds.side');
    for (const [side, next] of [
      ['heads', 'rework'],
      ['tails', undefined],
    ]) {
      const s = new Sim({ t: [] }, withCoin(side!), 'reviewed_text');
      s.issue();
      s.report('succeeded', { answer: JSON.stringify({ result: 'x' }) });
      s.issue();
      s.report('succeeded', {
        answer: JSON.stringify({ result: 'change', reason: 'No.' }),
      });
      expect(s.step?.definition).toBe(next);
      expect(taskWorkflow(s.board, s.task)!.visits.rounds).toBe(1);
    }
    expect(
      workflowView(withCoin('heads')).blocks.find(b => b.id === 'rounds'),
    ).toMatchObject({ type: 'test_coin', typeTitle: 'Coin' });
  });

  it('keeps a type and version for one block', () => {
    expect(() => registerBlock(coin)).toThrow('already there');
  });

  it('keeps every version that a published workflow may have', () => {
    // Add to this list. Taking one off breaks runs and earlier versions, so
    // first make sure that no installation has stored a workflow with it.
    const ours = blockTypes()
      .filter(b => !b.type.startsWith('test_'))
      .map(b => `${b.type}@${b.version}`);
    expect(ours.sort()).toEqual([
      'approve_tasks@1',
      'capy@1',
      'capy@2',
      'checks@1',
      'condition@1',
      'end@1',
      'end@2',
      'http_request@1',
      'human@1',
      'limit@1',
      'prompt@1',
      'prompt@2',
      'prompt@3',
      'pull_request@1',
      'signal@1',
    ]);
  });

  it('carries the settings of a block over to its newer version', () => {
    const { blocks } = checkDraft('development', draftOf(developmentV3)!, {
      current: developmentV4,
      next: 5,
    });
    for (const id of ['implement', 'review', 'fix']) {
      const { version, config } = blocks[id].newer!;
      expect({ version, config }).toEqual({
        version: developmentV4.blocks[id].version,
        config: developmentV4.blocks[id].config,
      });
    }
    expect(blocks.developer.newer).toBeNull();
    for (const type of blockTypes()) {
      for (const offer of type.offers ?? [])
        expect(type.newer?.(offer.config)).toBeUndefined();
    }
  });

  it('leaves blocks out of the code of the engine', () => {
    const names = new Set(blockTypes().map(b => b.type));
    const known: string[] = [];
    for (const file of readdirSync(__dirname)) {
      if (!file.endsWith('.ts') || /test|sim|workflows/.test(file)) continue;
      const code = readFileSync(join(__dirname, file), 'utf8');
      for (const name of names) {
        // Only definitions of blocks have such a type.
        const found = new RegExp(`type\\s*[!=]==\\s*'${name}'`).exec(code);
        if (found) known.push(`${file}: ${found[0]}`);
      }
    }
    expect(known).toEqual([]);
  });

  it('leaves blocks out of each other, except inside a set', () => {
    const dir = join(__dirname, 'blocks');
    const own = readdirSync(dir).filter(
      f =>
        f.endsWith('.ts') &&
        !['index.ts', 'base.ts', 'registry.ts'].includes(f),
    );
    for (const file of own) {
      const code = readFileSync(join(dir, file), 'utf8');
      const others = own
        .filter(f => f !== file && f !== 'actions.ts')
        .map(f => f.replace('.ts', ''));
      expect(
        [...others, 'capy'].filter(o => code.includes(`from './${o}`)),
      ).toEqual([]);
    }
  });

  it('needs only what is true on every way', () => {
    const w = copy(developmentV3);
    // The approval says nothing DEV could respond to.
    w.blocks.reviewer.next.approved = 'fix';
    expect(workflowProblems(w)).toContain(
      `fix: a run may come here without ${SAID}`,
    );
  });

  it('may end the task wherever a result leads', () => {
    const w = copy(developmentV3);
    w.blocks.reviewer.next.approved = 'done';
    expect(workflowProblems(w)).toEqual([]);
    const s = new Sim({ t: [] }, w);
    s.develop(A);
    s.review(A, 'approved');
    expect(s.task.status).toBe('done');
  });

  it('are all there for the workflows people can pick', () => {
    for (const w of WORKFLOWS) {
      expect(workflowProblems(w)).toEqual([]);
      for (const b of Object.values(w.blocks))
        expect(blockType(b.type, b.version)).toBeDefined();
    }
  });
});

describe('forms of blocks', () => {
  const offered = blockTypes().flatMap(type =>
    (type.offers ?? []).map(offer => ({ type, offer })),
  );

  /** Settings no field of the form is for, and picked ones it does not have. */
  const strange = (
    fields: BlockField[],
    value: Record<string, any>,
    kept: string[] = [],
  ): string[] => {
    const known = new Set(kept);
    const found: string[] = [];
    for (const field of fields) {
      const { key } = field;
      const inner = value[key];
      known.add(key);
      if (field.kind === 'group') found.push(...strange(field.fields, inner));
      if (field.kind === 'list') {
        const names = field.identity ? [field.identity] : [];
        for (const item of inner)
          found.push(...strange(field.item, item, names));
      }
      if (
        field.kind === 'choice' &&
        !(field.none && inner === undefined) &&
        !field.options.some(o => o.value === inner)
      )
        found.push(`${key}=${inner}`);
      if (field.kind === 'variants') {
        const option = field.options.find(o => o.value === inner);
        const others = Object.keys(option?.initial ?? {});
        const keys = option?.fields.map(f => f.key) ?? [];
        [...others, ...keys].forEach(k => known.add(k));
        const own = keys.map(k => [k, value[k]]);
        found.push(
          ...(option
            ? strange(option.fields, Object.fromEntries(own))
            : [`${key}=${inner}`]),
        );
      }
    }
    return [...found, ...Object.keys(value).filter(k => !known.has(k))];
  };

  it.each(offered.map(o => [o.offer.title, o] as const))(
    '%s begins with settings its form can show',
    (_title, { type, offer }) => {
      expect(strange(type.fields, offer.config)).toEqual([]);
      expect(() => type.outputs(offer.config)).not.toThrow();
    },
  );

  it.each(
    offered.flatMap(({ type, offer }) =>
      offer.then ? [[offer.title, type, offer, offer.then] as const] : [],
    ),
  )('%s brings a block that can follow', (_title, type, offer, then) => {
    const next = blockType(then.type, then.version)!;
    expect(next.config.safeParse(then.config).success).toBe(true);
    const way = type.outputs(offer.config).find(o => o.id === then.output)!;
    expect(next.takes(then.config)).toBe(way.gives);
  });
});
